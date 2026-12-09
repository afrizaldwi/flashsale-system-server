'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Total virtual bucket untuk membagi data pembeli & order secara merata ke seluruh shard
const BUCKET_COUNT = 4096;

function shardLetterForSeq(seq) {
  // 1 -> 'a', 2 -> 'b', ..., 26 -> 'z', 27 -> 's27'
  if (seq >= 1 && seq <= 26) return String.fromCharCode(96 + seq);
  return 's' + seq;
}

function defaultPrimarySiteForSeq(seq) {
  // Shard ganjil (A, C, ...) primary di Site J; shard genap (B, D, ...) primary di Site S
  return seq % 2 === 1 ? 'site-j' : 'site-s';
}

function oppositeSite(site) {
  return site === 'site-j' ? 'site-s' : 'site-j';
}

function siteShort(site) {
  return site === 'site-j' ? 'j' : 's';
}

function buyerBucketOf(buyerId) {
  const n = Number(buyerId);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Invalid buyer_id for bucket calculation');
  // Rumus partisi O(1): menentukan bucket milik user_id agar data tersebar merata ke 4.096 bucket
  return (n * 37) % BUCKET_COUNT;
}

function keyBucketOf(rawUuid) {
  const norm = String(rawUuid || '').trim().toLowerCase();
  const digest = createHash('sha256').update(norm).digest();
  return digest.readUInt32BE(0) % BUCKET_COUNT;
}

function buildInitialManifest({
  project = process.env.COMPOSE_PROJECT_NAME || 'teduh-multisite',
  initialShards = Number(process.env.TEDUH_INITIAL_SHARDS || 3),
  minShards = Number(process.env.TEDUH_MIN_SHARDS || 2),
  maxShards = Number(process.env.TEDUH_MAX_SHARDS || 4),
} = {}) {
  if (!Number.isInteger(initialShards) || initialShards < minShards || initialShards > maxShards) {
    throw new Error(`Invalid initial shard count ${initialShards} (min=${minShards}, max=${maxShards})`);
  }
  const shards = {};
  const activeIds = [];
  for (let seq = 1; seq <= initialShards; seq++) {
    const id = shardLetterForSeq(seq);
    const primarySite = defaultPrimarySiteForSeq(seq);
    const standbySite = oppositeSite(primarySite);
    shards[id] = {
      id,
      seq,
      state: 'active',
      primarySite,
      standbySite,
      durabilityMode: 'PROTECTED',
      epoch: 1,
      incarnation: 1,
      systemId: null,
      orderIdMin: seq * 1000000000000 + 1,
      orderIdMax: (seq + 1) * 1000000000000 - 1,
    };
    activeIds.push(id);
  }
  const buyerBuckets = Array.from({ length: BUCKET_COUNT }, (_, b) => [activeIds[b % activeIds.length], 1, 1]);
  const keyBuckets = Array.from({ length: BUCKET_COUNT }, (_, b) => [activeIds[b % activeIds.length], 1, 1]);
  return {
    version: 1,
    generation: 1,
    project,
    bucketCount: BUCKET_COUNT,
    minShards,
    maxShards,
    defaultShards: initialShards,
    productMetadataVersion: 1,
    nextShardSeq: initialShards + 1,
    updatedAt: new Date().toISOString(),
    shards,
    retiredShards: {},
    buyerBuckets,
    keyBuckets,
  };
}

function renderShardsCompose(manifest) {
  const shardEntries = Object.values(manifest.shards).filter((s) => s.state !== 'removed');
  const lines = [
    '# Auto-generated from topology-manifest.json — do not edit manually.',
    'services:',
  ];
  const volumeNames = [];

  for (const shard of shardEntries) {
    const id = shard.id;
    const pSite = shard.primarySite;
    const sSite = shard.standbySite;
    const pShort = siteShort(pSite);
    const sShort = siteShort(sSite);
    const jIsPrimary = pSite === 'site-j';

    for (const site of ['site-j', 'site-s']) {
      const short = siteShort(site);
      const isPrimary = site === pSite;
      const role = isPrimary ? 'primary' : 'standby';
      const pgName = `pg-${id}-${short}`;
      const peerPgName = `pg-${id}-${siteShort(oppositeSite(site))}`;
      const volName = `pg-${id}-${short}-data`;
      volumeNames.push(volName);

      // Definisi kontainer PostgreSQL per shard (Primary & Standby lintas situs)
      lines.push(`  ${pgName}:`);
      lines.push(`    image: postgres:16-alpine`);
      lines.push(`    entrypoint: ["/bin/sh", "/pg-node-entrypoint.sh"]`);
      lines.push(`    stop_grace_period: 20s`);
      // Batas RAM tiap node PostgreSQL shard: default 1024m (1 GiB) atau sesuai TEDUH_PG_MEM_LIMIT
      lines.push(`    mem_limit: ${manifest.pgMemLimit || process.env.TEDUH_PG_MEM_LIMIT || '1024m'}`);
      // Batas CPU tiap node shard: default memakai shared CPU host; jika TEDUH_PG_CPUS diisi, CPU dikunci sesuai nilai tersebut
      if (manifest.pgCpus || process.env.TEDUH_PG_CPUS) {
        lines.push(`    cpus: ${Number(manifest.pgCpus || process.env.TEDUH_PG_CPUS)}`);
      }
      lines.push(`    restart: "no"`);
      lines.push(`    labels:`);
      lines.push(`      teduh.project: \${COMPOSE_PROJECT_NAME}`);
      lines.push(`      teduh.site: ${site}`);
      lines.push(`      teduh.role: pg-node`);
      lines.push(`      teduh.shard: ${id}`);
      lines.push(`    networks: [${short}-data, xsite-db, recovery-net]`);
      lines.push(`    environment:`);
      lines.push(`      POSTGRES_USER: postgres`);
      lines.push(`      POSTGRES_DB: flashsale_db`);
      lines.push(`      POSTGRES_PASSWORD: \${FLASH_PG_PASSWORD:?Set FLASH_PG_PASSWORD}`);
      lines.push(`      POSTGRES_INITDB_ARGS: "--data-checksums"`);
      lines.push(`      SHARD_ID: "${id}"`);
      lines.push(`      SITE_NAME: "${site}"`);
      lines.push(`      NODE_NAME: "${pgName}"`);
      lines.push(`      NODE_ROLE: "${role}"`);
      if (isPrimary) {
        lines.push(`      SYNC_STANDBY_NAME: "${peerPgName}"`);
      } else {
        lines.push(`      PRIMARY_HOST: "${peerPgName}"`);
      }
      lines.push(`    volumes:`);
      lines.push(`      - ${volName}:/var/lib/postgresql/data`);
      lines.push(`      - \${TEDUH_RECOVERY_ROOT:-./.multisite-recovery/teduh-multisite}/wal:/recovery-wal`);
      lines.push(`      - ./database/multisite/pg-node-entrypoint.sh:/pg-node-entrypoint.sh:ro`);
      lines.push(`      - ./database/init.sql:/docker-entrypoint-initdb.d/10-products.sql:ro`);
      lines.push(`      - ./database/schema.sql:/docker-entrypoint-initdb.d/20-schema.sql:ro`);
      lines.push(`      - ./database/replication-init.sh:/docker-entrypoint-initdb.d/30-replication.sh:ro`);
      lines.push(`      - ./database/multisite/shard-schema.sql:/docker-entrypoint-initdb.d/40-shard-schema.sql:ro`);
      if (!isPrimary) {
        lines.push(`    depends_on:`);
        lines.push(`      ${peerPgName}:`);
        lines.push(`        condition: service_healthy`);
      }
      lines.push(`    healthcheck:`);
      if (isPrimary) {
        lines.push(`      test: ["CMD-SHELL", "PGPASSWORD=$$POSTGRES_PASSWORD psql -h 127.0.0.1 -XAt -U postgres -d flashsale_db -c 'SELECT NOT pg_is_in_recovery()' | grep -qx t"]`);
      } else {
        lines.push(`      test: ["CMD-SHELL", "PGPASSWORD=$$POSTGRES_PASSWORD psql -h 127.0.0.1 -XAt -U postgres -d flashsale_db -c 'SELECT pg_is_in_recovery()' | grep -qx t"]`);
      }
      lines.push(`      interval: 3s`);
      lines.push(`      timeout: 2s`);
      lines.push(`      retries: 40`);

      // Pgpool-II endpoint for this shard in this site (slot 0/1 pinned to initial home placement so failovers never churn pool containers)
      const homePrimary = shard.homeSite || defaultPrimarySiteForSeq(shard.seq);
      const poolName = `pool-${id}-${short}`;
      const localPg = `pg-${id}-${short}`;
      const node0 = `pg-${id}-${siteShort(homePrimary)}`;
      const node1 = `pg-${id}-${siteShort(oppositeSite(homePrimary))}`;
      lines.push(`  ${poolName}:`);
      lines.push(`    image: teduh-pgpool:4.6-alpine`);
      lines.push(`    stop_grace_period: 10s`);
      // Batas RAM tiap kontainer router Pgpool-II per shard: 256m (dengan shared CPU host)
      lines.push(`    mem_limit: 256m`);
      lines.push(`    restart: "no"`);
      lines.push(`    labels:`);
      lines.push(`      teduh.project: \${COMPOSE_PROJECT_NAME}`);
      lines.push(`      teduh.site: ${site}`);
      lines.push(`      teduh.role: pgpool`);
      lines.push(`      teduh.shard: ${id}`);
      lines.push(`    networks: [${short}-app, ${short}-data, xsite-db, recovery-net]`);
      lines.push(`    environment:`);
      lines.push(`      SHARD_ID: "${id}"`);
      lines.push(`      SITE_NAME: "${site}"`);
      lines.push(`      PG_NODE_0_HOST: "${node0}"`);
      lines.push(`      PG_NODE_1_HOST: "${node1}"`);
      lines.push(`      PG_PASSWORD: \${FLASH_PG_PASSWORD:?Set FLASH_PG_PASSWORD}`);
      lines.push(`    depends_on:`);
      lines.push(`      ${localPg}:`);
      lines.push(`        condition: service_healthy`);
      lines.push(`    healthcheck:`);
      lines.push(`      test: ["CMD-SHELL", "PGPASSWORD=$$PG_PASSWORD psql -h 127.0.0.1 -p 5432 -XAt -U postgres -d flashsale_db -c 'SELECT 1' | grep -qx 1"]`);
      lines.push(`      interval: 3s`);
      lines.push(`      timeout: 2s`);
      lines.push(`      retries: 30`);
    }
  }

  lines.push('volumes:');
  for (const v of volumeNames) {
    lines.push(`  ${v}:`);
  }
  return lines.join('\n') + '\n';
}

function renameWithRetrySync(src, dest) {
  for (let i = 0; i < 8; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if ((err.code !== 'EPERM' && err.code !== 'EBUSY' && err.code !== 'EACCES') || i === 7) {
        if (err.code === 'EPERM' || err.code === 'EBUSY') {
          fs.copyFileSync(src, dest);
          try { fs.unlinkSync(src); } catch {}
          return;
        }
        throw err;
      }
      const until = Date.now() + 40 * (i + 1);
      while (Date.now() < until) {}
    }
  }
}

function writeTopologyFiles(manifest, runtimeDir, composeOutPath) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const manifestPath = path.join(runtimeDir, 'topology-manifest.json');
  const tmpManifest = `${manifestPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2) + '\n');
  renameWithRetrySync(tmpManifest, manifestPath);

  if (composeOutPath) {
    fs.mkdirSync(path.dirname(composeOutPath), { recursive: true });
    const yaml = renderShardsCompose(manifest);
    const tmpCompose = `${composeOutPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpCompose, yaml);
    renameWithRetrySync(tmpCompose, composeOutPath);
  }
  return { manifestPath, composeOutPath };
}

if (require.main === module) {
  const cmd = process.argv[2] || 'init';
  const project = process.env.COMPOSE_PROJECT_NAME || 'teduh-multisite';
  const runtimeDir = path.resolve(process.env.TEDUH_RUNTIME_ROOT || `./.multisite-runtime/${project}`);
  const composeOut = path.resolve(process.env.TEDUH_SHARDS_COMPOSE || `./.multisite-runtime/${project}/docker-compose.shards.generated.yml`);
  const manifestPath = path.join(runtimeDir, 'topology-manifest.json');

  if (cmd === 'init') {
    const manifest = fs.existsSync(manifestPath) && process.env.FORCE_REGENERATE !== 'yes'
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : buildInitialManifest({ project });
    writeTopologyFiles(manifest, runtimeDir, composeOut);
    console.log(JSON.stringify({ ok: true, project, shards: Object.keys(manifest.shards), manifestPath, composeOut }));
  } else if (cmd === 'render') {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    writeTopologyFiles(manifest, runtimeDir, composeOut);
    console.log(JSON.stringify({ ok: true, generation: manifest.generation, shards: Object.keys(manifest.shards), composeOut }));
  } else {
    throw new Error('Unknown command: ' + cmd);
  }
}

module.exports = {
  BUCKET_COUNT,
  shardLetterForSeq,
  defaultPrimarySiteForSeq,
  oppositeSite,
  siteShort,
  buyerBucketOf,
  keyBucketOf,
  buildInitialManifest,
  renderShardsCompose,
  writeTopologyFiles,
};

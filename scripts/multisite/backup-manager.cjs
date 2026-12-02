'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');
const { siteShort, oppositeSite, writeTopologyFiles } = require('./topology.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');
const { appendJournal, withTopologyLock, syncPgpoolAfterTopologyChange, reloadManifestInBackends } = require('./ha-coordinator.cjs');

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 150000,
    input: opts.input,
  }).trim();
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function runBackupContainerExec(ctx, shCmd, timeoutMs = 120000) {
  return execFileSync(
    'docker',
    composeArgs(ctx, ['exec', '-T', 'recovery-backup', 'sh', '-eu', '-c', shCmd]),
    { env: ctx.env, encoding: 'utf8', timeout: timeoutMs },
  ).trim();
}

function createGlobalBackupCut(ctx, label = 'manual') {
  const manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);
  const cutId = `cut-${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`;
  const hostCutDir = path.join(ctx.recoveryRoot, 'backups', cutId);
  fs.mkdirSync(hostCutDir, { recursive: true });

  const shardEntries = {};
  const cutStartedAt = new Date().toISOString();

  for (const s of activeShards) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const shardHostDir = path.join(hostCutDir, s.id);
    const shardContDir = `/recovery/backups/${cutId}/${s.id}`;
    fs.mkdirSync(path.join(shardHostDir, 'base'), { recursive: true });

    const preState = sqlSingle(
      ctx,
      pSvc,
      `SELECT system_identifier::text || '|' || pg_current_wal_lsn()::text || '|' || (SELECT count(*)::bigint FROM orders)
       FROM pg_control_system()`,
    );
    const [systemId, lsnBefore, ordersBefore] = preState.split('|');

    const snapshotStart = new Date().toISOString();
    runBackupContainerExec(
      ctx,
      `PGPASSWORD="$PGPASSWORD" pg_basebackup -h "${pSvc}" -U postgres -D "${shardContDir}/base" -Ft -z -X fetch -c fast -l "${cutId}-${s.id}" && ` +
      `PGPASSWORD="$PGPASSWORD" pg_dump -h "${pSvc}" -U postgres -d flashsale_db -Fc -f "${shardContDir}/logical.dump"`,
      180000,
    );
    const completedAt = new Date().toISOString();

    const baseTar = path.join(shardHostDir, 'base', 'base.tar.gz');
    const walTar = path.join(shardHostDir, 'base', 'pg_wal.tar.gz');
    const dumpFile = path.join(shardHostDir, 'logical.dump');

    const files = {
      baseTar: { rel: `${s.id}/base/base.tar.gz`, sizeBytes: fs.statSync(baseTar).size, sha256: sha256File(baseTar) },
      ...(fs.existsSync(walTar) && { walTar: { rel: `${s.id}/base/pg_wal.tar.gz`, sizeBytes: fs.statSync(walTar).size, sha256: sha256File(walTar) } }),
      logicalDump: { rel: `${s.id}/logical.dump`, sizeBytes: fs.statSync(dumpFile).size, sha256: sha256File(dumpFile) },
    };

    shardEntries[s.id] = {
      shard: s.id,
      seq: s.seq,
      primarySite: s.primarySite,
      standbySite: s.standbySite,
      systemId,
      lsnBefore,
      ordersAtCut: Number(ordersBefore),
      epoch: s.epoch || 1,
      snapshotStart,
      completedAt,
      files,
    };
  }

  const cutManifest = {
    cutId,
    project: ctx.project,
    label,
    generation: manifest.generation,
    activeShards: activeShards.map((s) => s.id),
    topologyManifestSnapshot: {
      generation: manifest.generation,
      buyerBuckets: manifest.buyerBuckets,
      keyBuckets: manifest.keyBuckets,
      catalogSupply: manifest.catalogSupply,
      shards: Object.fromEntries(activeShards.map((s) => [s.id, manifest.shards[s.id]])),
    },
    startedAt: cutStartedAt,
    completedAt: new Date().toISOString(),
    shards: shardEntries,
  };

  const manifestOut = path.join(ctx.recoveryRoot, 'manifests', `${cutId}.json`);
  fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
  fs.writeFileSync(manifestOut, JSON.stringify(cutManifest, null, 2));
  appendJournal(ctx, { opId: randomUUID(), action: 'backup_cut_created', cutId, shards: activeShards.map((s) => s.id) });
  return cutManifest;
}

function verifyBackupCut(ctx, cutId) {
  const mPath = path.join(ctx.recoveryRoot, 'manifests', `${cutId}.json`);
  if (!fs.existsSync(mPath)) throw new Error(`Missing backup cut manifest: ${mPath}`);
  const cut = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  const verifiedShards = {};

  for (const [shardId, entry] of Object.entries(cut.shards)) {
    const baseDir = path.join(ctx.recoveryRoot, 'backups', cutId);
    for (const [kind, info] of Object.entries(entry.files)) {
      const fullPath = path.join(baseDir, info.rel);
      if (!fs.existsSync(fullPath)) throw new Error(`Missing backup file ${fullPath}`);
      const actualSha = sha256File(fullPath);
      if (actualSha !== info.sha256) throw new Error(`Checksum mismatch for ${fullPath}`);
    }
    // Verify logical.dump TOC readability with pg_restore --list
    const listOut = runBackupContainerExec(
      ctx,
      `pg_restore --list "/recovery/backups/${cutId}/${entry.files.logicalDump.rel}" | wc -l`,
    );
    verifiedShards[shardId] = {
      ok: true,
      systemId: entry.systemId,
      ordersAtCut: entry.ordersAtCut,
      dumpEntries: Number(listOut),
    };
  }
  return { ok: true, cutId, shards: verifiedShards, completedAt: cut.completedAt };
}

async function switchWalOnActiveShards(ctx) {
  const manifest = ensureTopology(ctx);
  const res = {};
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    try {
      const walBefore = sqlSingle(ctx, pSvc, 'SELECT pg_walfile_name(pg_current_wal_lsn())::text');
      await sqlSingle(ctx, pSvc, 'SELECT pg_switch_wal()::text');
      sqlSingle(ctx, pSvc, 'CHECKPOINT');
      let archivedWal = '';
      for (let i = 0; i < 40; i++) {
        archivedWal = sqlSingle(ctx, pSvc, "SELECT COALESCE(last_archived_wal, '') FROM pg_stat_archiver");
        if (archivedWal && archivedWal >= walBefore) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      res[s.id] = `${walBefore}->${archivedWal}`;
    } catch (e) {
      res[s.id] = 'ERR:' + e.message;
    }
  }
  return res;
}

async function restoreShardsFromCut(ctx, cutId, targetShardIds, { walReplay = false } = {}) {
  return withTopologyLock(ctx, `restore-${cutId}`, async () => {
    const mPath = path.join(ctx.recoveryRoot, 'manifests', `${cutId}.json`);
    const cut = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    const manifest = ensureTopology(ctx);
    const idsToRestore = targetShardIds || cut.activeShards;
    const restored = [];

    for (const shardId of idsToRestore) {
      const cutEntry = cut.shards[shardId];
      const shardMeta = manifest.shards[shardId];
      if (!cutEntry || !shardMeta) throw new Error(`Unknown shard ${shardId} in cut ${cutId}`);

      const pSite = shardMeta.primarySite;
      const sSite = oppositeSite(pSite);
      const pShort = siteShort(pSite);
      const sShort = siteShort(sSite);
      const pSvc = `pg-${shardId}-${pShort}`;
      const sSvc = `pg-${shardId}-${sShort}`;
      const pVol = `${ctx.project}_pg-${shardId}-${pShort}-data`;
      const sVol = `${ctx.project}_pg-${shardId}-${sShort}-data`;

      try { execCompose(ctx, ['rm', '-sf', pSvc, sSvc]); } catch {}

      // Ensure fresh clean volumes exist if deleted during forced failure test
      execFileSync('docker', ['volume', 'rm', '-f', pVol, sVol], { env: ctx.env, stdio: 'ignore' });
      execFileSync('docker', ['volume', 'create', '--label', `com.docker.compose.project=${ctx.project}`, '--label', `com.docker.compose.volume=pg-${shardId}-${pShort}-data`, pVol], { env: ctx.env });
      execFileSync('docker', ['volume', 'create', '--label', `com.docker.compose.project=${ctx.project}`, '--label', `com.docker.compose.volume=pg-${shardId}-${sShort}-data`, sVol], { env: ctx.env });

      // Extract physical pg_basebackup directly into primary PGDATA volume
      const recoveryBind = `${ctx.recoveryRoot}:/recovery:ro`;
      const walSignalCmd = walReplay
        ? `echo "synchronous_standby_names = ''" >> /pgdata/postgresql.auto.conf && echo "restore_command = 'cp /recovery-wal/${shardId}/%f %p'" >> /pgdata/postgresql.auto.conf && echo "recovery_target_timeline = 'latest'" >> /pgdata/postgresql.auto.conf && echo "recovery_target_action = 'promote'" >> /pgdata/postgresql.auto.conf && touch /pgdata/recovery.signal`
        : `echo "synchronous_standby_names = ''" >> /pgdata/postgresql.auto.conf`;

      execFileSync(
        'docker',
        [
          'run', '--rm',
          '-v', `${pVol}:/pgdata`,
          '-v', recoveryBind,
          'postgres:16-alpine',
          'sh', '-eu', '-c',
          `rm -rf /pgdata/* && tar -xzf "/recovery/backups/${cutId}/${shardId}/base/base.tar.gz" -C /pgdata && ` +
          `mkdir -p /pgdata/pg_wal && ` +
          `if [ -f "/recovery/backups/${cutId}/${shardId}/base/pg_wal.tar.gz" ]; then tar -xzf "/recovery/backups/${cutId}/${shardId}/base/pg_wal.tar.gz" -C /pgdata/pg_wal; fi && ` +
          `rm -f /pgdata/.fenced /pgdata/standby.signal /pgdata/recovery.signal /pgdata/primary.pgpass && ` +
          `sed -i '/synchronous_standby_names/d;/primary_conninfo/d;/restore_command/d;/recovery_target_action/d' /pgdata/postgresql.auto.conf 2>/dev/null || true && ` +
          walSignalCmd + ` && chown -R postgres:postgres /pgdata && chmod 700 /pgdata`,
        ],
        { env: ctx.env, stdio: 'pipe', timeout: 120000 },
      );

      // Start restored primary first in clean DEGRADED single-node state
      execCompose(ctx, ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', pSvc]);
      sqlSingle(ctx, pSvc, "ALTER SYSTEM SET synchronous_standby_names = ''");
      sqlSingle(ctx, pSvc, 'SELECT pg_reload_conf()');
      sqlSingle(ctx, pSvc, "UPDATE shard_tx.local_identity SET writable = true, durability_mode = 'DEGRADED', updated_at = now() WHERE id = 1");

      // Re-stream standby via clean basebackup (empty standby volume triggers pg-node-entrypoint basebackup!)
      execCompose(ctx, ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', sSvc]);
      sqlSingle(ctx, pSvc, `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("${sSvc}")'`);
      sqlSingle(ctx, pSvc, 'SELECT pg_reload_conf()');

      let synced = false;
      for (let i = 0; i < 40; i++) {
        if (sqlSingle(ctx, pSvc, `SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sSvc}'`) === 'streaming|sync') {
          synced = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!synced) throw new Error(`Restored standby ${sSvc} failed to reach streaming|sync`);

      sqlSingle(ctx, pSvc, `UPDATE shard_tx.local_identity SET durability_mode = 'PROTECTED', sync_standby_name = '${sSvc}', updated_at = now() WHERE id = 1`);
      shardMeta.state = 'active';
      shardMeta.durabilityMode = 'PROTECTED';
      shardMeta.standbyFenced = false;
      restored.push({ shard: shardId, primary: pSvc, standby: sSvc, walReplay });
    }

    manifest.generation += 1;
    manifest.updatedAt = new Date().toISOString();
    writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
    for (const r of restored) {
      execCompose(ctx, ['up', '-d', '--force-recreate', '--no-deps', '--wait', '--wait-timeout', '90', `pool-${r.shard}-j`, `pool-${r.shard}-s`]);
      await syncPgpoolAfterTopologyChange(ctx, `pool-${r.shard}-j`, r.primary, r.standby, { allowStandbyDown: false });
      await syncPgpoolAfterTopologyChange(ctx, `pool-${r.shard}-s`, r.primary, r.standby, { allowStandbyDown: false });
    }
    if (typeof reloadManifestInBackends === 'function') {
      await reloadManifestInBackends(ctx, ['site-j', 'site-s']);
    }
    appendJournal(ctx, { opId: randomUUID(), action: 'restore_shards_done', cutId, restored });
    return { ok: true, cutId, restored };
  });
}

function pruneBackupCuts(ctx, retainCount = 4, labelPrefix = 'sched') {
  const manifestsDir = path.join(ctx.recoveryRoot, 'manifests');
  if (!fs.existsSync(manifestsDir)) return { kept: [], pruned: [] };
  const files = fs.readdirSync(manifestsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const mPath = path.join(manifestsDir, f);
      try {
        const data = JSON.parse(fs.readFileSync(mPath, 'utf8'));
        return { file: f, mPath, data };
      } catch {
        return null;
      }
    })
    .filter((x) => x && (labelPrefix === '*' || String(x.data.label || '').startsWith(labelPrefix)))
    .sort((a, b) => String(b.data.completedAt || '').localeCompare(String(a.data.completedAt || '')));

  const keepN = Math.max(1, Number(retainCount || 4));
  const kept = files.slice(0, keepN).map((x) => x.data.cutId);
  const toPrune = files.slice(keepN);
  const pruned = [];
  for (const item of toPrune) {
    const cutDir = path.join(ctx.recoveryRoot, 'backups', item.data.cutId);
    try { fs.rmSync(cutDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(item.mPath, { force: true }); } catch {}
    pruned.push(item.data.cutId);
  }
  if (pruned.length > 0) {
    appendJournal(ctx, { opId: randomUUID(), action: 'backup_cuts_pruned', labelPrefix, retainCount: keepN, pruned });
  }
  return { kept, pruned };
}

async function runScheduledBackups(ctx, { intervalSec = 30, retainCount = 4, maxRuns = 1, labelPrefix = 'sched' } = {}) {
  const schedDir = path.join(ctx.recoveryRoot, 'scheduled');
  fs.mkdirSync(schedDir, { recursive: true });
  const runs = [];
  const limit = Number(maxRuns || 0);
  let i = 0;

  while (limit <= 0 || i < limit) {
    i += 1;
    const tickLabel = `${labelPrefix}-${i}`;
    const cut = createGlobalBackupCut(ctx, tickLabel);
    const verified = verifyBackupCut(ctx, cut.cutId);
    const retention = pruneBackupCuts(ctx, retainCount, labelPrefix);
    const entry = {
      tick: i,
      cutId: cut.cutId,
      completedAt: cut.completedAt,
      activeShards: cut.activeShards,
      verifiedOk: Boolean(verified.ok),
      retainedCuts: retention.kept,
      prunedCuts: retention.pruned,
    };
    runs.push(entry);

    const statePath = path.join(schedDir, 'manager-schedule-state.json');
    fs.writeFileSync(statePath, JSON.stringify({
      project: ctx.project,
      intervalSec: Number(intervalSec),
      retainCount: Number(retainCount),
      labelPrefix,
      updatedAt: new Date().toISOString(),
      runs,
    }, null, 2));
    appendJournal(ctx, { opId: randomUUID(), action: 'backup_schedule_tick', tick: i, cutId: cut.cutId, verifiedOk: verified.ok });

    if (limit > 0 && i >= limit) break;
    await new Promise((r) => setTimeout(r, Math.max(1, Number(intervalSec)) * 1000));
  }

  return { ok: true, intervalSec: Number(intervalSec), retainCount: Number(retainCount), ticks: runs.length, runs };
}

if (require.main === module) {
  const [cmd = 'create', arg1, arg2, arg3, arg4] = process.argv.slice(2);
  const ctx = getContext();
  (async () => {
    if (cmd === 'create') console.log(JSON.stringify(createGlobalBackupCut(ctx, arg1 || 'cli'), null, 2));
    else if (cmd === 'verify') console.log(JSON.stringify(verifyBackupCut(ctx, arg1), null, 2));
    else if (cmd === 'restore') console.log(JSON.stringify(await restoreShardsFromCut(ctx, arg1), null, 2));
    else if (cmd === 'prune') console.log(JSON.stringify(pruneBackupCuts(ctx, Number(arg1 || 4), arg2 || 'sched'), null, 2));
    else if (cmd === 'schedule') {
      console.log(JSON.stringify(await runScheduledBackups(ctx, {
        intervalSec: Number(arg1 || ctx.env.FLASH_BACKUP_INTERVAL || 30),
        retainCount: Number(arg2 || ctx.env.FLASH_BACKUP_RETENTION || 4),
        maxRuns: Number(arg3 || 3),
        labelPrefix: arg4 || 'sched',
      }), null, 2));
    } else throw new Error('Unknown command: ' + cmd);
  })().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = {
  createGlobalBackupCut,
  verifyBackupCut,
  switchWalOnActiveShards,
  restoreShardsFromCut,
  pruneBackupCuts,
  runScheduledBackups,
};

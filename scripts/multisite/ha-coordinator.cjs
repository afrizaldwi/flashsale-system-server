'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { siteShort, oppositeSite, defaultPrimarySiteForSeq, writeTopologyFiles } = require('./topology.cjs');
const { sqlSingle, sqlExec } = require('./bootstrap-shards.cjs');

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 120000,
    input: opts.input,
  }).trim();
}

function execDocker(ctx, args, opts = {}) {
  return execFileSync('docker', args, {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
  }).trim();
}

function appendJournal(ctx, entry) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  const jPath = path.join(ctx.runtimeRoot, 'ha-journal.jsonl');
  fs.appendFileSync(jPath, JSON.stringify({ utc: new Date().toISOString(), ...entry }) + '\n');
}

async function withTopologyLock(ctx, holder, fn, opts = {}) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  const lockPath = path.join(ctx.runtimeRoot, 'topology.lock');
  const deadline = Date.now() + Number(opts.timeoutMs ?? 30000);
  let fd = null;
  while (fd == null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ holder, pid: process.pid, acquiredAt: new Date().toISOString() }));
    } catch (err) {
      if (err.code !== 'EEXIST' || Date.now() >= deadline) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

function containerRunning(ctx, service) {
  try {
    const out = execDocker(ctx, ['inspect', '-f', '{{.State.Running}}', `${ctx.project}-${service}-1`]);
    return out === 'true';
  } catch {
    return false;
  }
}

function pcpCmd(ctx, poolService, cmdName, args = []) {
  const argStr = args.join(' ');
  const cmd = `printf '127.0.0.1:9898:pcpadmin:%s\\n' "$PCP_PASS" > /tmp/.pcppass && chmod 600 /tmp/.pcppass && PCPPASSFILE=/tmp/.pcppass ${cmdName} -h 127.0.0.1 -p 9898 -U pcpadmin -w ${argStr}; RC=$?; rm -f /tmp/.pcppass; exit $RC`;
  return execCompose(ctx, ['exec', '-T', '-e', 'PCP_PASS', poolService, 'sh', '-c', cmd], {
    extraEnv: { PCP_PASS: ctx.env.FLASH_PG_PASSWORD },
  });
}

function showPoolNodes(ctx, poolService) {
  try {
    const cmd = `printf '127.0.0.1:9898:pcpadmin:%s\\n' "$PCP_PASS" > /tmp/.pcppass && chmod 600 /tmp/.pcppass && PCPPASSFILE=/tmp/.pcppass pcp_node_info -h 127.0.0.1 -p 9898 -U pcpadmin -w -n 0 && PCPPASSFILE=/tmp/.pcppass pcp_node_info -h 127.0.0.1 -p 9898 -U pcpadmin -w -n 1; rm -f /tmp/.pcppass`;
    const out = execCompose(ctx, ['exec', '-T', '-e', 'PCP_PASS', poolService, 'sh', '-c', cmd], {
      extraEnv: { PCP_PASS: ctx.env.FLASH_PG_PASSWORD },
    });
    return out.split(/\r?\n/).filter(Boolean).map((line, idx) => {
      const c = line.trim().split(/\s+/);
      return {
        nodeId: idx,
        hostname: c[0],
        status: c[4],
        pgStatus: c[5],
        role: c[6],
        pgRole: c[7],
      };
    });
  } catch {
    return [];
  }
}

async function syncPgpoolAfterTopologyChange(ctx, poolService, primaryHost, standbyHost, { allowStandbyDown = false } = {}) {
  if (!containerRunning(ctx, poolService)) return [];
  for (let i = 0; i < 20; i++) {
    const nodes = showPoolNodes(ctx, poolService);
    const pNode = nodes.find((n) => n.hostname === primaryHost);
    const sNode = nodes.find((n) => n.hostname === standbyHost);
    if (!pNode || !sNode) {
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    if (pNode.status === 'down' && containerRunning(ctx, primaryHost)) {
      try { pcpCmd(ctx, poolService, 'pcp_attach_node', ['-n', String(pNode.nodeId)]); } catch {}
    }
    if (sNode.status === 'up' && allowStandbyDown && !containerRunning(ctx, standbyHost)) {
      try { pcpCmd(ctx, poolService, 'pcp_detach_node', ['-n', String(sNode.nodeId)]); } catch {}
    }
    if (sNode.status === 'down' && !allowStandbyDown && containerRunning(ctx, standbyHost)) {
      try { pcpCmd(ctx, poolService, 'pcp_attach_node', ['-n', String(sNode.nodeId)]); } catch {}
    }
    if (pNode.role === 'primary' && pNode.status === 'up') {
      if (allowStandbyDown || (sNode.status === 'up' && sNode.role === 'standby')) return nodes;
    } else if (pNode.status === 'up' && pNode.role !== 'primary') {
      try { pcpCmd(ctx, poolService, 'pcp_promote_node', ['-n', String(pNode.nodeId)]); } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return showPoolNodes(ctx, poolService);
}

async function reloadManifestInBackends(ctx, sites = ['site-j', 'site-s']) {
  for (const site of sites) {
    try {
      const port = ctx.env.TEDUH_GLOBAL_PORT || 8080;
      await fetch(`http://127.0.0.1:${port}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) });
    } catch {}
  }
}

function fencePgNodeVolume(ctx, pgService) {
  if (containerRunning(ctx, pgService)) {
    try {
      sqlSingle(ctx, pgService, "ALTER SYSTEM SET synchronous_standby_names = ''");
      sqlSingle(ctx, pgService, 'SELECT pg_reload_conf()');
      sqlExec(ctx, pgService, `
        BEGIN;
        SET LOCAL synchronous_commit = 'local';
        UPDATE shard_tx.local_identity SET writable = false, durability_mode = 'FENCING', sync_standby_name = '', updated_at = now() WHERE id = 1;
        COMMIT;
      `);
    } catch {}
    try {
      execCompose(ctx, ['exec', '-T', pgService, 'sh', '-c', 'touch /var/lib/postgresql/data/.fenced && chmod 600 /var/lib/postgresql/data/.fenced']);
    } catch {}
    try {
      execCompose(ctx, ['stop', '-t', '10', pgService]);
    } catch {}
  } else {
    execCompose(ctx, [
      'run', '--rm', '--no-deps', '-T', '--entrypoint', '/bin/sh', pgService, '-c',
      'mkdir -p /var/lib/postgresql/data && touch /var/lib/postgresql/data/.fenced && chmod 600 /var/lib/postgresql/data/.fenced',
    ]);
  }
}

async function promoteNodeToPrimary(ctx, shard, newPrimaryService, newPrimarySite, opId) {
  appendJournal(ctx, { opId, action: 'promote_start', shard: shard.id, target: newPrimaryService });
  const inRec = sqlSingle(ctx, newPrimaryService, 'SELECT pg_is_in_recovery()');
  if (inRec === 't') {
    sqlSingle(ctx, newPrimaryService, 'SELECT pg_promote(true, 30)');
    for (let i = 0; i < 40; i++) {
      if (sqlSingle(ctx, newPrimaryService, 'SELECT pg_is_in_recovery()') === 'f') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (sqlSingle(ctx, newPrimaryService, 'SELECT pg_is_in_recovery()') !== 'f') {
      throw new Error(`Promotion timeout for ${newPrimaryService}`);
    }
  }
  sqlSingle(ctx, newPrimaryService, "ALTER SYSTEM SET synchronous_standby_names = ''");
  sqlSingle(ctx, newPrimaryService, 'SELECT pg_reload_conf()');
  sqlExec(ctx, newPrimaryService, `
    UPDATE shard_tx.local_identity
    SET site = '${newPrimarySite}',
        writable = true,
        durability_mode = 'DEGRADED',
        incarnation = incarnation + 1,
        sync_standby_name = '',
        updated_at = now()
    WHERE id = 1;
  `);
  appendJournal(ctx, { opId, action: 'promote_done', shard: shard.id, target: newPrimaryService, durability: 'DEGRADED' });
}

function transitionPrimaryDegraded(ctx, shard, primaryService, opId) {
  appendJournal(ctx, { opId, action: 'degrade_start', shard: shard.id, target: primaryService });
  sqlSingle(ctx, primaryService, "ALTER SYSTEM SET synchronous_standby_names = ''");
  sqlSingle(ctx, primaryService, 'SELECT pg_reload_conf()');
  sqlExec(ctx, primaryService, `
    BEGIN;
    SET LOCAL synchronous_commit = 'local';
    UPDATE shard_tx.local_identity
    SET durability_mode = 'DEGRADED',
        sync_standby_name = '',
        updated_at = now()
    WHERE id = 1;
    COMMIT;
  `);
  appendJournal(ctx, { opId, action: 'degrade_done', shard: shard.id, target: primaryService });
}

async function failoverSite(ctx, outageSite) {
  return withTopologyLock(ctx, `failover-site-${outageSite}`, async () => {
    const opId = randomUUID();
    const manifest = ensureTopology(ctx);
    const survivingSite = oppositeSite(outageSite);
    const outShort = siteShort(outageSite);
    const survShort = siteShort(survivingSite);
    appendJournal(ctx, { opId, action: 'failover_site_start', outageSite, survivingSite, generation: manifest.generation });

    // 1. Stop dead site's application & database tier cleanly (simulating/enforcing hard fence against split-brain)
    const outServices = [`ingress-${outShort}`, `backend-${outShort}`, `edge-${outShort}`, `minio-${outShort}`, `redis-cache-${outShort}`, `redis-session-${outShort}`, `redis-sentinel-${outShort}`];
    for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining')) {
      outServices.push(`pool-${s.id}-${outShort}`);
    }
    for (const svc of outServices) {
      if (containerRunning(ctx, svc)) {
        try { execCompose(ctx, ['stop', '-t', '5', svc]); } catch {}
      }
    }

    // 2. Fence every PG node in outageSite and promote / degrade shards in survivingSite
    const results = [];
    for (const shard of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining').sort((a, b) => a.seq - b.seq)) {
      if (!shard.homeSite) shard.homeSite = defaultPrimarySiteForSeq(shard.seq);
      const outPg = `pg-${shard.id}-${outShort}`;
      const survPg = `pg-${shard.id}-${survShort}`;
      fencePgNodeVolume(ctx, outPg);
      shard.standbyFenced = true;

      if (shard.primarySite === outageSite) {
        await promoteNodeToPrimary(ctx, shard, survPg, survivingSite, opId);
        shard.primarySite = survivingSite;
        shard.standbySite = outageSite;
        shard.incarnation += 1;
        shard.durabilityMode = 'DEGRADED';
        results.push({ shard: shard.id, action: 'promoted', newPrimary: survPg, durability: 'DEGRADED' });
      } else {
        transitionPrimaryDegraded(ctx, shard, survPg, opId);
        shard.durabilityMode = 'DEGRADED';
        results.push({ shard: shard.id, action: 'degraded', primary: survPg, durability: 'DEGRADED' });
      }
    }

    manifest.generation += 1;
    manifest.updatedAt = new Date().toISOString();
    writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
    await reloadManifestInBackends(ctx, [survivingSite]);

    // 3. Ensure surviving site Pgpools reflect new primary/down standby immediately
    for (const shard of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining')) {
      const survPool = `pool-${shard.id}-${survShort}`;
      const survPg = `pg-${shard.id}-${survShort}`;
      const outPg = `pg-${shard.id}-${outShort}`;
      await syncPgpoolAfterTopologyChange(ctx, survPool, survPg, outPg, { allowStandbyDown: true });
    }

    appendJournal(ctx, { opId, action: 'failover_site_done', outageSite, survivingSite, generation: manifest.generation, results });
    return { ok: true, opId, outageSite, survivingSite, generation: manifest.generation, results };
  });
}

async function rejoinShardStandby(ctx, manifest, shard, opId) {
  const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
  const sService = `pg-${shard.id}-${siteShort(shard.standbySite)}`;

  appendJournal(ctx, { opId, action: 'rejoin_start', shard: shard.id, primary: pService, standby: sService });
  // Release sync wait before stopping/rebuilding standby so REPROTECTING write never blocks on down standby
  sqlSingle(ctx, pService, "ALTER SYSTEM SET synchronous_standby_names = ''");
  sqlSingle(ctx, pService, 'SELECT pg_reload_conf()');
  shard.durabilityMode = 'REPROTECTING';
  sqlExec(ctx, pService, `
    BEGIN;
    SET LOCAL synchronous_commit = 'local';
    UPDATE shard_tx.local_identity SET durability_mode = 'REPROTECTING', sync_standby_name = '', updated_at = now() WHERE id = 1;
    COMMIT;
  `);
  if (containerRunning(ctx, sService)) {
    try { execCompose(ctx, ['stop', '-t', '10', sService]); } catch {}
  }

  // Attempt clean crash recovery + pg_rewind, falling back to pg_basebackup if timeline diverged beyond rewind WAL window
  const rewindCmd = `
    set -e
    export PGPASSWORD="$PG_PASS"
    STATE=$(su-exec postgres pg_controldata "$PGDATA" 2>/dev/null | awk -F: '/Database cluster state/ {print $2}' | xargs || echo "")
    if [ "$STATE" = "in production" ] || [ "$STATE" = "in archive recovery" ]; then
      su-exec postgres postgres --single -D "$PGDATA" flashsale_db </dev/null >/dev/null 2>&1 || true
    fi
    METHOD="pg_rewind"
    if ! su-exec postgres pg_rewind --target-pgdata="$PGDATA" --source-server="host=${pService} port=5432 user=postgres password=$PG_PASS dbname=flashsale_db" >/tmp/rewind.log 2>&1; then
      METHOD="pg_basebackup"
      rm -rf "$PGDATA"/* "$PGDATA"/.[!.]* 2>/dev/null || true
      su-exec postgres pg_basebackup --host="${pService}" --username=postgres --pgdata="$PGDATA" --wal-method=stream --checkpoint=fast
    fi
    rm -f "$PGDATA/.fenced" "$PGDATA/standby.signal"
    touch "$PGDATA/standby.signal"
    sed -i '/primary_conninfo/d;/synchronous_standby_names/d' "$PGDATA/postgresql.auto.conf" 2>/dev/null || true
    printf '%s:5432:replication:postgres:%s\\n' "${pService}" "$PG_PASS" > "$PGDATA/primary.pgpass"
    chmod 600 "$PGDATA/primary.pgpass"
    printf "\\nprimary_conninfo = 'host=%s user=postgres passfile=%s/primary.pgpass application_name=%s'\\n" "${pService}" "$PGDATA" "${sService}" >> "$PGDATA/postgresql.auto.conf"
    chown -R postgres:postgres "$PGDATA"
    echo "REJOIN_METHOD:$METHOD"
  `;
  const runOut = execCompose(ctx, [
    'run', '--rm', '--no-deps', '-T', '-e', 'PG_PASS', '--entrypoint', '/bin/sh', sService, '-c', rewindCmd,
  ], { extraEnv: { PG_PASS: ctx.env.FLASH_PG_PASSWORD }, timeout: 120000 });
  const methodMatch = runOut.match(/REJOIN_METHOD:(\w+)/);
  const method = methodMatch ? methodMatch[1] : 'unknown';

  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
  execCompose(ctx, ['up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '90', sService]);

  // Wait for streaming replication and re-enable synchronous standby (PROTECTED)
  let caughtUp = false;
  for (let i = 0; i < 60; i++) {
    const repl = sqlSingle(ctx, pService, `SELECT COALESCE((SELECT state || '|' || pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint FROM pg_stat_replication WHERE application_name = '${sService}'), '')`);
    if (repl.startsWith('streaming|')) {
      const lag = Number(repl.split('|')[1]);
      if (lag <= 65536) {
        caughtUp = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!caughtUp) throw new Error(`Standby ${sService} failed to reach streaming catch-up from ${pService}`);

  sqlSingle(ctx, pService, `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("${sService}")'`);
  sqlSingle(ctx, pService, 'SELECT pg_reload_conf()');
  let synced = false;
  for (let i = 0; i < 40; i++) {
    if (sqlSingle(ctx, pService, `SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sService}'`) === 'streaming|sync') {
      synced = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!synced) throw new Error(`Standby ${sService} failed to enter streaming|sync on ${pService}`);

  shard.durabilityMode = 'PROTECTED';
  shard.standbyFenced = false;
  sqlExec(ctx, pService, `UPDATE shard_tx.local_identity SET durability_mode = 'PROTECTED', sync_standby_name = '${sService}', writable = true, updated_at = now() WHERE id = 1`);
  appendJournal(ctx, { opId, action: 'rejoin_done', shard: shard.id, primary: pService, standby: sService, method, durability: 'PROTECTED' });
  return method;
}

async function controlledSwitchover(ctx, manifest, shard, targetPrimarySite, opId) {
  if (shard.primarySite === targetPrimarySite) return { shard: shard.id, switched: false };
  const oldSite = shard.primarySite;
  const oldP = `pg-${shard.id}-${siteShort(oldSite)}`;
  const newP = `pg-${shard.id}-${siteShort(targetPrimarySite)}`;

  appendJournal(ctx, { opId, action: 'switchover_start', shard: shard.id, from: oldP, to: newP });
  // Ensure old primary is fenced read-only and flushed before promoting standby
  sqlExec(ctx, oldP, `
    CHECKPOINT;
    UPDATE shard_tx.local_identity SET writable = false, durability_mode = 'FENCING', updated_at = now() WHERE id = 1;
  `);
  // Wait briefly for standby to flush final WAL up to old primary
  const targetLsn = sqlSingle(ctx, oldP, 'SELECT pg_current_wal_lsn()::text');
  for (let i = 0; i < 30; i++) {
    const flushed = sqlSingle(ctx, oldP, `SELECT COALESCE((SELECT pg_wal_lsn_diff('${targetLsn}'::pg_lsn, flush_lsn) <= 0 FROM pg_stat_replication WHERE application_name = '${newP}'), false)`);
    if (flushed === 't') break;
    await new Promise((r) => setTimeout(r, 150));
  }
  fencePgNodeVolume(ctx, oldP);

  await promoteNodeToPrimary(ctx, shard, newP, targetPrimarySite, opId);
  shard.primarySite = targetPrimarySite;
  shard.standbySite = oldSite;
  shard.incarnation += 1;
  shard.durabilityMode = 'DEGRADED';
  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);

  const method = await rejoinShardStandby(ctx, manifest, shard, opId);
  // Refresh promoted primary container's Compose healthcheck metadata to primary cleanly
  execCompose(ctx, ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '90', newP]);
  appendJournal(ctx, { opId, action: 'switchover_done', shard: shard.id, newPrimary: newP, oldPrimaryStandbyMethod: method });
  return { shard: shard.id, switched: true, primary: newP, standby: oldP, rejoinMethod: method };
}

async function recoverSite(ctx, recoverSiteName, { restoreHome = true } = {}) {
  return withTopologyLock(ctx, `recover-site-${recoverSiteName}`, async () => {
    const opId = randomUUID();
    const manifest = ensureTopology(ctx);
    const recShort = siteShort(recoverSiteName);
    const peerSite = oppositeSite(recoverSiteName);
    appendJournal(ctx, { opId, action: 'recover_site_start', site: recoverSiteName, restoreHome });

    // 1. Rejoin all shards that were fenced on recoverSiteName first, returning every shard to PROTECTED
    const rejoinSummary = [];
    for (const shard of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining').sort((a, b) => a.seq - b.seq)) {
      if (shard.standbySite === recoverSiteName || shard.standbyFenced) {
        writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
        const method = await rejoinShardStandby(ctx, manifest, shard, opId);
        await syncPgpoolAfterTopologyChange(ctx, `pool-${shard.id}-${siteShort(peerSite)}`, `pg-${shard.id}-${siteShort(shard.primarySite)}`, `pg-${shard.id}-${siteShort(shard.standbySite)}`, { allowStandbyDown: false });
        rejoinSummary.push({ shard: shard.id, method, durability: 'PROTECTED' });
      }
    }

    // 2. Optional home placement restoration via controlled switchover
    const switchovers = [];
    if (restoreHome) {
      for (const shard of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining').sort((a, b) => a.seq - b.seq)) {
        const home = shard.homeSite || defaultPrimarySiteForSeq(shard.seq);
        if (shard.primarySite !== home) {
          writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
          const sw = await controlledSwitchover(ctx, manifest, shard, home, opId);
          switchovers.push(sw);
        }
      }
    }

    manifest.generation += 1;
    manifest.updatedAt = new Date().toISOString();
    writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);

    // 3. Sync MinIO from peer before restarting site edges/backends
    execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '90', `minio-${recShort}`, `redis-cache-${recShort}`, `redis-session-${recShort}`, `redis-sentinel-${recShort}`, `edge-${recShort}`]);
    try {
      const peerMinio = `minio-${siteShort(peerSite)}`;
      const recMinio = `minio-${recShort}`;
      execCompose(ctx, [
        '--profile', 'asset-ops', 'run', '--rm', '--entrypoint', '/bin/sh', 'asset-admin', '-c',
        `mc alias set ${peerMinio} http://${peerMinio}:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc alias set ${recMinio} http://${recMinio}:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc mb --ignore-existing ${recMinio}/assets && mc anonymous set download ${recMinio}/assets && mc mirror --overwrite ${peerMinio}/assets ${recMinio}/assets >/dev/null`,
      ]);
    } catch {}

    // 4. Bring up site Pgpools, backends, ingress and attach both PG nodes
    const poolSvcs = Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining').map((s) => `pool-${s.id}-${recShort}`);
    if (poolSvcs.length) {
      execCompose(ctx, ['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '90', ...poolSvcs]);
    }
    execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '90', `backend-${recShort}`, `ingress-${recShort}`]);
    for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active' || x.state === 'draining')) {
      const pHost = `pg-${s.id}-${siteShort(s.primarySite)}`;
      const sHost = `pg-${s.id}-${siteShort(s.standbySite)}`;
      await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-j`, pHost, sHost, { allowStandbyDown: false });
      await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-s`, pHost, sHost, { allowStandbyDown: false });
    }
    await reloadManifestInBackends(ctx, ['site-j', 'site-s']);

    appendJournal(ctx, { opId, action: 'recover_site_done', site: recoverSiteName, generation: manifest.generation, rejoinSummary, switchovers });
    return { ok: true, opId, recoveredSite: recoverSiteName, generation: manifest.generation, rejoinSummary, switchovers };
  });
}

if (require.main === module) {
  const [cmd, arg1, ...rest] = process.argv.slice(2);
  const ctx = getContext();
  (async () => {
    if (cmd === 'failover-site') {
      if (!arg1 || !['site-j', 'site-s'].includes(arg1)) throw new Error('Usage: failover-site <site-j|site-s>');
      console.log(JSON.stringify(await failoverSite(ctx, arg1), null, 2));
    } else if (cmd === 'recover-site') {
      if (!arg1 || !['site-j', 'site-s'].includes(arg1)) throw new Error('Usage: recover-site <site-j|site-s> [--no-home-restore]');
      const restoreHome = !rest.includes('--no-home-restore');
      console.log(JSON.stringify(await recoverSite(ctx, arg1, { restoreHome }), null, 2));
    } else if (cmd === 'status') {
      const m = ensureTopology(ctx);
      console.log(JSON.stringify({
        project: ctx.project,
        generation: m.generation,
        shards: Object.values(m.shards).map((s) => ({
          id: s.id, primarySite: s.primarySite, standbySite: s.standbySite, durabilityMode: s.durabilityMode, incarnation: s.incarnation, standbyFenced: Boolean(s.standbyFenced),
        })),
      }, null, 2));
    } else {
      throw new Error('Unknown command: ' + cmd);
    }
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  withTopologyLock,
  appendJournal,
  failoverSite,
  recoverSite,
  rejoinShardStandby,
  controlledSwitchover,
  fencePgNodeVolume,
  syncPgpoolAfterTopologyChange,
  showPoolNodes,
  reloadManifestInBackends,
};

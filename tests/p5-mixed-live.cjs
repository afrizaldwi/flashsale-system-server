'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createServer } = require('node:net');
const { setTimeout: sleep } = require('node:timers/promises');

const backendPort = 18278;
const postgresPort = 18432;
const backendUrl = 'http://127.0.0.1:' + backendPort;
const { Pool } = createRequire(path.resolve('backend/package.json'))('pg');

function unused(port) {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

function child(command, args, env, output) {
  const fd = fs.openSync(output, 'w');
  const process = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const exited = new Promise((resolve) => {
    process.once('exit', resolve);
    process.once('error', () => resolve(-1));
  });
  return { process, exited };
}

function dbCpu(pid) {
  assert(Number.isInteger(pid) && pid > 0);
  const command = `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid} OR ParentProcessId = ${pid}' |
    Select-Object ProcessId,KernelModeTime,UserModeTime | ConvertTo-Json -Compress`;
  const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', timeout: 10000, windowsHide: true }));
  return new Map([rows].flat().map((row) => [row.ProcessId, (Number(row.KernelModeTime) + Number(row.UserModeTime)) / 1e7]));
}

async function runMixed(root, assetUrl, pgBin, record) {
  await unused(postgresPort);
  await unused(backendPort);
  const parent = fs.realpathSync(root);
  const ownedBase = fs.realpathSync(path.resolve('results/p5'));
  const relative = path.relative(ownedBase, parent);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  const data = path.join(parent, 'mixed-pgdata');
  const secretFile = path.join(parent, 'mixed-pg-password.tmp');
  assert(!fs.existsSync(data) && !fs.existsSync(secretFile));
  const password = randomUUID();
  const env = { ...process.env, PGPASSWORD: password, K6_NO_USAGE_REPORT: 'true' };
  const pg = (tool, args) => execFileSync(path.join(pgBin, tool + '.exe'), args,
    { env, encoding: 'utf8', timeout: 45000, windowsHide: true,
      stdio: tool === 'pg_ctl' && args.at(-1) === 'start' ? 'ignore' : 'pipe' });
  const psql = (...args) => pg('psql', ['-h', '127.0.0.1', '-p', String(postgresPort), '-U', 'postgres',
    '-v', 'ON_ERROR_STOP=1', ...args]);
  let backend;
  let pool;
  try {
    fs.writeFileSync(secretFile, password + '\n', { flag: 'wx' });
    try { pg('initdb', ['-D', data, '-U', 'postgres', '-A', 'scram-sha-256', '--pwfile=' + secretFile, '--locale=C', '-E', 'UTF8']); }
    finally { fs.unlinkSync(secretFile); }
    pg('pg_ctl', ['-D', data, '-l', path.join(parent, 'mixed-postgres.log'), '-w', '-t', '20',
      '-o', '-h 127.0.0.1 -p ' + postgresPort, 'start']);
    psql('-d', 'postgres', '-c', 'CREATE DATABASE flashsale_db');
    for (const file of ['database/init.sql', 'database/schema.sql', 'tests/load-fixture.sql']) {
      psql('-d', 'flashsale_db', '-f', file);
    }
    backend = child(process.execPath, ['backend/src/api/server.js'], {
      ...env, PORT: String(backendPort), BIND_HOST: '127.0.0.1', DATABASE_URL: '',
      POSTGRES_HOST: '127.0.0.1', POSTGRES_PORT: String(postgresPort), POSTGRES_READ_HOSTS: '',
      POSTGRES_DB: 'flashsale_db', POSTGRES_USER: 'postgres', POSTGRES_PASSWORD: password,
    }, path.join(parent, 'mixed-express.log'));
    let ready = false;
    for (let i = 0; i < 24; ++i) {
      try {
        if ((await fetch(backendUrl + '/api/health', { signal: AbortSignal.timeout(1000) })).ok) {
          ready = true;
          break;
        }
      } catch {}
      await sleep(250);
    }
    assert(ready, 'Native Express did not become writable');
    const pid = Number(fs.readFileSync(path.join(data, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);
    pool = new Pool({ host: '127.0.0.1', port: postgresPort, user: 'postgres', password,
      database: 'flashsale_db', max: 1, statement_timeout: 1500 });
    const phase = async (name, coLoad) => {
      const launched = [];
      const summary = (label) => path.join(parent, label + '.json');
      const launch = (label, script, base, vus, extra) => {
        const proc = child('k6', ['run', '--quiet', '--log-output=none', '--summary-export', summary(label), script],
          { ...env, BASE_URL: base, VUS: String(vus), DURATION: '20s', ...extra }, path.join(parent, label + '.txt'));
        launched.push(proc);
      };
      const cpuBefore = dbCpu(pid);
      const started = performance.now();
      launch(name + '-checkout', 'tests/stress-test.js', backendUrl, 10, { READ_PERCENT: '0', LEDGER: '' });
      if (coLoad) launch(name + '-assets', 'tests/cdn-stress-test.js', assetUrl, 30, {});
      const watchdog = setTimeout(() => launched.forEach(({ process }) => {
        if (process.exitCode === null && process.signalCode === null) process.kill();
      }), 45000);
      let active = true;
      const finished = Promise.all(launched.map(({ exited }) => exited)).then((codes) => { active = false; return codes; });
      let maxLockWaits = 0;
      let maxClientConnections = 0;
      let samples = 0;
      try {
        while (active) {
          const { rows: [row] } = await pool.query(`SELECT count(*) FILTER (WHERE wait_event_type='Lock')::int AS locks,
            count(*) FILTER (WHERE backend_type='client backend' AND pid <> pg_backend_pid())::int AS clients FROM pg_stat_activity`);
          maxLockWaits = Math.max(maxLockWaits, row.locks);
          maxClientConnections = Math.max(maxClientConnections, row.clients);
          samples++;
          await Promise.race([finished, sleep(250, undefined, { ref: false })]);
        }
      } finally {
        await finished;
        clearTimeout(watchdog);
      }
      const exit = await finished;
      const elapsedMs = Math.round(performance.now() - started);
      const cpuAfter = dbCpu(pid);
      const dbCpuSeconds = [...cpuAfter].reduce((sum, [pid, seconds]) => sum + Math.max(0, seconds - (cpuBefore.get(pid) || 0)), 0);
      assert(exit.every((code) => [0, 99].includes(code)), 'Missing k6 result: ' + exit);
      const checkout = JSON.parse(fs.readFileSync(summary(name + '-checkout'), 'utf8')).metrics;
      const assets = coLoad ? JSON.parse(fs.readFileSync(summary(name + '-assets'), 'utf8')).metrics : null;
      record('checkout_asset_phase', { name, exit, elapsedMs, checkoutP95: checkout['http_req_duration{operation:checkout}']['p(95)'],
        checkoutError: checkout.technical_error.value, checkoutCommits: checkout.checkout_commits.count, maxLockWaits,
        maxClientConnections, samples, dbCpuSeconds, assetRps: assets?.http_reqs.rate, assetP95: assets?.http_req_duration['p(95)'],
        assetError: assets?.asset_error.value, cacheHitRatio: assets?.cache_hit.value });
    };
    await phase('checkout-alone', false);
    await phase('checkout-and-cdn', true);
    const { rows: [audit] } = await pool.query(fs.readFileSync('database/audit.sql', 'utf8'));
    for (const key of ['negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']) assert.equal(audit[key], '0');
    record('checkout_asset_audit', audit);
  } finally {
    try {
      if (backend?.process.exitCode === null && backend.process.signalCode === null) backend.process.kill();
      await backend?.exited;
      await pool?.end();
    } finally {
      if (fs.existsSync(path.join(data, 'postmaster.pid'))) pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '20', 'stop']);
      if (fs.existsSync(data)) {
        const target = fs.realpathSync(data);
        assert.equal(path.dirname(target), parent);
        assert.equal(path.basename(target), 'mixed-pgdata');
        assert(!fs.existsSync(path.join(target, 'postmaster.pid')));
        fs.rmSync(target, { recursive: true, force: true });
      }
      record('native_fixture_teardown', { postgresDataExists: fs.existsSync(data) });
    }
  }
}

module.exports = { runMixed };

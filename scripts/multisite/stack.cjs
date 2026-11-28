'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { buildInitialManifest, writeTopologyFiles } = require('./topology.cjs');

const PROTECTED_PROJECTS = new Set(['rapid-mind', 'manajemen-kost']);

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function getContext(options = {}) {
  const envFile = path.resolve(options.envFile || process.env.TEDUH_ENV_FILE || (fs.existsSync('.env.multisite.local') ? '.env.multisite.local' : '.env.multisite.example'));
  const fileVars = parseEnvFile(envFile);
  const project = options.project || process.env.COMPOSE_PROJECT_NAME || fileVars.COMPOSE_PROJECT_NAME || 'teduh-multisite';
  if (PROTECTED_PROJECTS.has(project)) throw new Error('Refusing protected project: ' + project);
  const runtimeRoot = path.resolve(options.runtimeRoot || process.env.TEDUH_RUNTIME_ROOT || `./.multisite-runtime/${project}`);
  const recoveryRoot = path.resolve(options.recoveryRoot || process.env.TEDUH_RECOVERY_ROOT || `./.multisite-recovery/${project}`);
  const shardsCompose = path.join(runtimeRoot, 'docker-compose.shards.generated.yml');
  const manifestPath = path.join(runtimeRoot, 'topology-manifest.json');
  const env = {
    ...fileVars,
    ...process.env,
    COMPOSE_PROJECT_NAME: project,
    TEDUH_RUNTIME_ROOT: runtimeRoot.replaceAll('\\', '/'),
    TEDUH_RECOVERY_ROOT: recoveryRoot.replaceAll('\\', '/'),
  };
  const repoRoot = path.resolve(__dirname, '../..');
  return { root: repoRoot, repoRoot, envFile, project, runtimeRoot, recoveryRoot, shardsCompose, manifestPath, env };
}

function ensureTopology(ctx, initialShards) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  fs.mkdirSync(path.join(ctx.recoveryRoot, 'wal'), { recursive: true });
  fs.mkdirSync(path.join(ctx.recoveryRoot, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(ctx.recoveryRoot, 'manifests'), { recursive: true });
  fs.mkdirSync(path.join(ctx.recoveryRoot, 'asset-snapshots'), { recursive: true });
  const manifest = fs.existsSync(ctx.manifestPath)
    ? JSON.parse(fs.readFileSync(ctx.manifestPath, 'utf8'))
    : buildInitialManifest({
      project: ctx.project,
      initialShards: Number(initialShards || ctx.env.TEDUH_INITIAL_SHARDS || 3),
      minShards: Number(ctx.env.TEDUH_MIN_SHARDS || 2),
      maxShards: Number(ctx.env.TEDUH_MAX_SHARDS || 4),
    });
  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
  return manifest;
}

function composeArgs(ctx, extra = []) {
  const baseCompose = fs.existsSync(path.resolve('docker-compose.yml')) ? 'docker-compose.yml' : 'docker-compose.multisite.yml';
  return [
    'compose',
    '--env-file', ctx.envFile,
    '-p', ctx.project,
    '-f', baseCompose,
    '-f', ctx.shardsCompose,
    ...extra,
  ];
}

function runDocker(ctx, args, opts = {}) {
  return execFileSync('docker', args, {
    env: ctx.env,
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : 'pipe',
    timeout: opts.timeout || 240000,
  });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isExpectedScalerProcess(ctx, pid) {
  if (!isPidAlive(pid)) return false;
  if (process.platform !== 'win32') return true;
  try {
    const psCmd = `$ProgressPreference = 'SilentlyContinue'; $p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if ($p) { $p.CommandLine }`;
    const cmdline = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { encoding: 'utf8', timeout: 5000 }).trim();
    return cmdline.includes('db-scaler.cjs') && cmdline.includes(`--project=${ctx.project}`);
  } catch {
    return isPidAlive(pid);
  }
}

function getScalerPidPath(ctx) {
  return path.join(ctx.runtimeRoot, 'db-scaler.pid');
}

function getScalerLockPath(ctx) {
  return path.join(ctx.runtimeRoot, 'db-scaler.lock.json');
}

function getScalerStopPath(ctx) {
  return path.join(ctx.runtimeRoot, 'db-scaler.stop');
}

function getDaemonStatus(ctx) {
  const pidFile = getScalerPidPath(ctx);
  const lockFile = getScalerLockPath(ctx);
  let pid = null;
  if (fs.existsSync(pidFile)) {
    pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || null;
  }
  const alive = pid ? isExpectedScalerProcess(ctx, pid) : false;
  if (!alive && pid !== null) {
    try { fs.unlinkSync(pidFile); } catch {}
    try {
      if (fs.existsSync(lockFile) && JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid === pid) {
        fs.unlinkSync(lockFile);
      }
    } catch {}
  }
  const logFile = path.join(ctx.runtimeRoot, 'db-scaler-daemon.jsonl');
  let lastEvent = null;
  if (fs.existsSync(logFile)) {
    try {
      const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      if (lines.length) lastEvent = JSON.parse(lines.at(-1));
    } catch {}
  }
  const schedFile = path.join(ctx.recoveryRoot, 'scheduled', 'latest.json');
  let scheduledBackup = null;
  if (fs.existsSync(schedFile)) {
    try { scheduledBackup = JSON.parse(fs.readFileSync(schedFile, 'utf8')); } catch {}
  }
  return {
    dbScalerDaemon: {
      running: alive,
      pid: alive ? pid : null,
      staleCleaned: !alive && pid !== null,
      pidFile,
      lockFile,
      logFile,
      lastEvent,
    },
    recoveryBackupScheduler: scheduledBackup
      ? { scheduleId: scheduledBackup.scheduleId, verified: scheduledBackup.verified, ok: scheduledBackup.ok }
      : null,
  };
}

function ensureScalerDaemon(ctx) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  const cur = getDaemonStatus(ctx).dbScalerDaemon;
  if (cur.running) return { started: false, alreadyRunning: true, pid: cur.pid };
  try { fs.unlinkSync(getScalerStopPath(ctx)); } catch {}

  const intervalMs = String(process.env.SCALER_DAEMON_INTERVAL_MS || 5000);
  const maxMs = String(process.env.SCALER_DAEMON_MAX_MS || 0);
  const scaleInFloor = String(process.env.SCALER_SCALE_IN_FLOOR || process.env.TEDUH_INITIAL_SHARDS || 3);
  const scriptPath = path.join(__dirname, 'db-scaler.cjs');
  const daemonArgs = [
    scriptPath,
    'daemon',
    `--project=${ctx.project}`,
    `--runtime-root=${ctx.runtimeRoot}`,
    `--recovery-root=${ctx.recoveryRoot}`,
    `--scale-in-floor=${scaleInFloor}`,
    `--global-port=${String(ctx.env.TEDUH_GLOBAL_PORT || 8080)}`,
    `--synthetic-buyers=${String(ctx.env.SESSION_SYNTHETIC_BUYERS || 'no')}`,
    `--interval-ms=${intervalMs}`,
    `--max-ms=${maxMs}`,
  ];

  let pid = null;
  let method = 'node_detached';
  if (process.platform === 'win32') {
    const q = (s) => `"${String(s)}"`;
    const psQ = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const cmdLine = `${q(process.execPath)} ${daemonArgs.map(q).join(' ')}`;
    const psScript = `$ProgressPreference = 'SilentlyContinue'; $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQ(cmdLine)}; CurrentDirectory = ${psQ(ctx.repoRoot)} }; if ($r.ReturnValue -ne 0) { throw "Win32_Process.Create failed: $($r.ReturnValue)" }; Write-Output $r.ProcessId`;
    const psB64 = Buffer.from(psScript, 'utf16le').toString('base64');
    pid = Number(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', psB64], { encoding: 'utf8', timeout: 10000 }).trim());
    method = 'win32_wmi_detached';
  } else {
    const child = spawn(process.execPath, daemonArgs, {
      cwd: ctx.repoRoot,
      env: { ...ctx.env, SCALER_SCALE_IN_FLOOR: scaleInFloor },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    pid = child.pid;
  }

  fs.writeFileSync(getScalerPidPath(ctx), String(pid));
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !fs.existsSync(getScalerLockPath(ctx))) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  const verifiedAlive = isExpectedScalerProcess(ctx, pid);
  if (!verifiedAlive) {
    throw new Error(`db-scaler daemon (pid=${pid}) failed to stay alive after launch`);
  }
  return { started: true, alreadyRunning: false, pid, intervalMs: Number(intervalMs), method };
}

function stopScalerDaemon(ctx) {
  const pidFile = getScalerPidPath(ctx);
  const lockFile = getScalerLockPath(ctx);
  const stopPath = getScalerStopPath(ctx);
  if (!fs.existsSync(pidFile)) return { stopped: false, reason: 'not_running' };
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim()) || 0;
  let stopped = false;
  if (isExpectedScalerProcess(ctx, pid)) {
    fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
    fs.writeFileSync(stopPath, new Date().toISOString());
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && isExpectedScalerProcess(ctx, pid)) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    if (!isExpectedScalerProcess(ctx, pid)) {
      stopped = true;
    } else {
      try {
        process.kill(pid, 'SIGTERM');
        stopped = true;
      } catch {}
    }
  }
  try { fs.unlinkSync(stopPath); } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
  try { fs.unlinkSync(lockFile); } catch {}
  return { stopped, pid };
}

if (require.main === module) {
  const [cmd = 'config', ...rest] = process.argv.slice(2);
  const ctx = getContext();
  const noDaemon = rest.includes('--no-daemon') || process.env.TEDUH_NO_DAEMON === 'yes';
  const dockerRest = rest.filter((a) => a !== '--no-daemon' && a !== '--daemon');
  if (cmd === 'init') {
    const manifest = ensureTopology(ctx);
    console.log(JSON.stringify({ project: ctx.project, shards: Object.keys(manifest.shards), manifestPath: ctx.manifestPath, shardsCompose: ctx.shardsCompose }));
  } else if (cmd === 'config') {
    ensureTopology(ctx);
    runDocker(ctx, composeArgs(ctx, ['config', '--quiet']), { inherit: true });
    console.log('Compose configuration valid for project ' + ctx.project);
  } else if (cmd === 'up') {
    ensureTopology(ctx);
    runDocker(ctx, composeArgs(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '180', ...dockerRest]), { inherit: true, timeout: 300000 });
    if (!noDaemon && dockerRest.length === 0) {
      console.log('Autonomous db-scaler daemon:', JSON.stringify(ensureScalerDaemon(ctx)));
    }
  } else if (cmd === 'ps') {
    runDocker(ctx, composeArgs(ctx, ['ps', ...dockerRest]), { inherit: true });
    console.log('Autonomous control loops:', JSON.stringify(getDaemonStatus(ctx)));
  } else if (cmd === 'daemon-start') {
    ensureTopology(ctx);
    console.log(JSON.stringify(ensureScalerDaemon(ctx), null, 2));
  } else if (cmd === 'daemon-stop') {
    console.log(JSON.stringify(stopScalerDaemon(ctx), null, 2));
  } else if (cmd === 'daemon-restart') {
    ensureTopology(ctx);
    const prev = stopScalerDaemon(ctx);
    const next = ensureScalerDaemon(ctx);
    console.log(JSON.stringify({ restarted: true, previous: prev, current: next }, null, 2));
  } else if (cmd === 'down') {
    if (!fs.existsSync(ctx.shardsCompose)) ensureTopology(ctx);
    console.log('Stopping db-scaler daemon:', JSON.stringify(stopScalerDaemon(ctx)));
    runDocker(ctx, composeArgs(ctx, ['down', ...dockerRest]), { inherit: true });
  } else {
    runDocker(ctx, composeArgs(ctx, [cmd, ...dockerRest]), { inherit: true });
  }
}

module.exports = { getContext, ensureTopology, composeArgs, runDocker, PROTECTED_PROJECTS, ensureScalerDaemon, stopScalerDaemon, getDaemonStatus, adminHeaders };

/**
 * Returns HTTP headers required for /api/admin/* endpoints.
 * Usage: fetch(url, { method: 'POST', headers: adminHeaders(ctx) })
 * @param {object} ctx - context returned by getContext()
 * @returns {object} headers object with X-Monitor-Token
 */
function adminHeaders(ctx) {
  const token = (ctx && ctx.env && ctx.env.MONITOR_OPERATOR_TOKEN) || process.env.MONITOR_OPERATOR_TOKEN || '';
  return { 'X-Monitor-Token': token };
}

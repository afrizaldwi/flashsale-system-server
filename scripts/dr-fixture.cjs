'use strict';
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { selectBackup } = require('./select-backup.cjs');
const { compareAcknowledgements, recoveredOrdersSql, recoveryTimingVerdict } = require('./dr-ack-audit.cjs');
const { withTopologyLock } = require('./topology-lock.cjs');

const scenario = process.argv[2];
const drVus = Number(process.env.DR_VUS || 3);
const drSeconds = Number(process.env.DR_DURATION_SECONDS || 60);
if (!Number.isInteger(drVus) || drVus < 1 || drVus > 20 ||
    !Number.isInteger(drSeconds) || drSeconds < 60 || drSeconds > 180) {
  throw new Error('Use 1–20 DR checkout VUs and a 60–180 second duration');
}
const project = process.env.FIXTURE_PROJECT;
const physical = process.env.DR_PITR === 'yes';
const synchronous = process.env.DR_SYNC === 'yes';
if(synchronous && scenario!=='t01') throw Error('Sync promotion fixture requires T01');
const port = Number(process.env.FLASH_PORT);
if (!['t01', 't02', 't03'].includes(scenario) || !/^fs-rebuild-[a-z0-9-]+-dr-t0[123]$/.test(project || '') ||
    !project.endsWith('-dr-' + scenario) || !Number.isInteger(port) || port < 18000 || port > 18999 || !process.env.FLASH_PG_PASSWORD) {
  throw new Error('Use a unique disposable project ending in -dr-t01 or -dr-t02, dedicated loopback port 18000–18999 and fixture password.');
}
const directory = path.resolve('results', 'p4', project);
const ledger = path.join(directory, 'acks.ndjson');
const backupFolder = path.join(directory, 'synthetic-backups');
const env = { ...process.env, FLASH_BACKUP_DIR: backupFolder, FLASH_WRITER: 'db-primary',
  SESSION_SYNTHETIC_BUYERS:'yes', FLASH_READERS: 'db-standby', FLASH_BACKEND_COUNT: '2', FLASH_R1_SOURCE: 'db-primary' };
const base = 'http://127.0.0.1:' + port;
const now = () => new Date().toISOString();
function emit(state, details) {
  const line = JSON.stringify({ at: now(), state, ...details });
  console.log(line);
  fs.appendFileSync(path.join(directory, 'incident.ndjson'), line + '\n');
}
function docker(args, input) {
  return execFileSync('docker', args, { input, encoding: 'utf8', env, timeout: 120000,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'] }).trim();
}
const compose = (args, input) => docker(['compose', '--env-file', '.env.example', '-p', project,
  '-f', 'docker-compose.yml', '-f', 'docker-compose.p4.yml', ...(physical ? ['-f','docker-compose.pitr-fixture.yml'] : []), '--profile', 'recovery', '--profile', 'backup', ...args], input);
const psql = (service, query) => compose(['exec', '-T', service, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1',
  '-U', 'postgres', '-d', 'flashsale_db', '-c', query]);
const projectLabel = 'label=com.docker.compose.project=' + project;
let ownsFixture = false;

function assertUnusedProject() {
  for (const [command, separator] of [
    [['ps', '-aq'], '-'], [['volume', 'ls', '-q'], '_'], [['network', 'ls', '-q'], '_'],
  ]) {
    if (docker([...command, '--filter', projectLabel]) ||
        docker([...command, '--filter', 'name=^' + project + separator])) {
      throw new Error('Project namespace is already in use');
    }
  }
}

function cleanup() {
  const containers = new Set(docker(['ps', '-aq', '--no-trunc', '--filter', projectLabel]).split(/\r?\n/).filter(Boolean));
  const keys = new Set(['primary-data', 'standby-data', 'restored-data', 'redundant-data']);
  for (const name of docker(['volume', 'ls', '-q', '--filter', projectLabel]).split(/\r?\n/).filter(Boolean)) {
    const [volume] = JSON.parse(docker(['volume', 'inspect', name]));
    const key = volume.Labels['com.docker.compose.volume'];
    const attached = docker(['ps', '-aq', '--no-trunc', '--filter', 'volume=' + name]).split(/\r?\n/).filter(Boolean);
    if (volume.Labels['com.docker.compose.project'] !== project || !keys.has(key) ||
        name !== project + '_' + key || attached.some((id) => !containers.has(id))) {
      throw new Error('Refusing to delete unexpected or shared fixture volume: ' + name);
    }
  }
  compose(['down', '--volumes']);
  assertUnusedProject();
  emit('teardown', { containers: 0, volumes: 0, networks: 0 });
}

function identity(service, volumeKey) {
  const id = compose(['ps', '-q', service]);
  const [container] = JSON.parse(docker(['inspect', id]));
  const labels = container.Config.Labels;
  const [data] = container.Mounts.filter((mount) => mount.Destination === '/var/lib/postgresql/data');
  if (labels['com.docker.compose.project'] !== project || labels['com.docker.compose.service'] !== service ||
      data?.Type !== 'volume' || data.Name !== project + '_' + volumeKey ||
      container.HostConfig.RestartPolicy.Name !== 'no') {
    throw new Error('Could not prove container ownership, volume scope and restart fencing');
  }
  const [volume] = JSON.parse(docker(['volume', 'inspect', data.Name]));
  if (volume.Labels['com.docker.compose.project'] !== project ||
      volume.Labels['com.docker.compose.volume'] !== volumeKey) throw new Error('Volume ownership mismatch');
  return { id: container.Id, volume: data.Name, labels };
}

function acknowledgements() {
  if (!fs.existsSync(ledger)) return [];
  return fs.readFileSync(ledger, 'utf8').split(/\r?\n/).flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return row.kind === 'checkout' && row.orderId && [200, 201].includes(row.status) ? [row] : [];
    } catch { return []; }
  });
}

async function probe(route, init = {}) {
  try {
    const response = await fetch(base + '/api/' + route, { ...init, signal: AbortSignal.timeout(4500) });
    return { status: response.status, data: await response.json().catch(() => null) };
  } catch { return { status: 0 }; }
}

async function requireSynchronous(writer,standbyName) {
  if(!['r1','recovery-r1'].includes(standbyName)) throw Error('Unexpected standby name');
  psql(writer,`ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("${standbyName}")'`);
  psql(writer,"ALTER SYSTEM SET synchronous_commit = 'remote_apply'");
  psql(writer,'SELECT pg_reload_conf()');
  for(let n=0;n<50;n++){
    if(psql(writer,`SELECT sync_state FROM pg_stat_replication WHERE application_name='${standbyName}'`)==='sync'){
      emit('synchronous_writer',{writer,standbyName,commit:'remote_apply'});return;
    }
    await sleep(200);
  }
  throw Error('Required synchronous peer unavailable');
}

async function main() {
  if (fs.existsSync(directory)) throw new Error('Fixture evidence directory must be new');
  assertUnusedProject();
  fs.mkdirSync(backupFolder, { recursive: true });
  ownsFixture = true;
  emit('starting', { project, scenario, port, vus: drVus, durationSeconds: drSeconds });
  compose(['up', '-d', '--wait', 'db-primary', 'db-standby', 'redis-session', 'backend', 'nginx-ingress']);
  const primary = identity('db-primary', 'primary-data');
  const standby = identity('db-standby', 'standby-data');
  if (psql('db-primary', 'SELECT pg_is_in_recovery()') !== 'f' ||
      psql('db-standby', 'SELECT pg_is_in_recovery()') !== 't') throw new Error('Unexpected database roles');
  compose(['exec', '-T', 'db-primary', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
    '-d', 'flashsale_db'], fs.readFileSync('tests/load-fixture.sql', 'utf8'));
  emit('baseline', { primary, standby, roles: { primaryInRecovery: false, standbyInRecovery: true },
    syntheticUsers: psql('db-primary', 'SELECT count(*) FROM users WHERE id >=1000'),
    stock: psql('db-primary', 'SELECT id, initial_stock, stock FROM products ORDER BY id') });
  if(synchronous) await requireSynchronous('db-primary','r1');
  if (physical) emit('physical_base',{validation: compose(['exec','-T','db-primary','sh','/wal.sh','base'])});
  const login = await fetch(base+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_id:3})});
  if (!login.ok) throw Error('DR probe login failed');
  const probeCookie = login.headers.get('set-cookie').split(';')[0];
  const load = spawn('k6', ['run', '--quiet', '--log-format', 'raw', '--log-output','stdout',
    '--summary-export', path.join(directory, 'k6-summary.json'), 'tests/stress-test.js'], {
    env: { ...env, BASE_URL: base, K6_NO_USAGE_REPORT: 'true', LEDGER: 'yes', VUS: String(drVus), DURATION: drSeconds + 's',
      ARRIVAL_RATE: '', READ_PERCENT: '0', THINK_SECONDS: '0.25' },
    stdio: ['ignore','pipe','ignore'],
  });
  const out=fs.openSync(ledger,'ax');
  const lines=require('node:readline').createInterface({input:load.stdout});
  lines.on('line', line=>{
    if(!line.startsWith('{')) return;
    let record;
    try {record=JSON.parse(line)} catch{return}
    if(record.kind!=='checkout') return;
    fs.writeSync(out,JSON.stringify(record)+'\n');
    fs.fsyncSync(out);
  });
  lines.once('close',()=>fs.closeSync(out));
  const loadExit = new Promise((resolve) => {
    load.once('exit', (code) => resolve(code));
    load.once('error', () => resolve(-1));
  });
  try {
    for (let attempt = 0; acknowledgements().length < 5 && attempt < 20; attempt++) await sleep(500);
    if (acknowledgements().length < 5 || load.exitCode !== null) throw new Error('Live k6 checkout/ledger precondition failed');
    const backupLog = compose(['run', '--rm', '--no-deps', 'db-backup', 'once']);
    const writerSystemId = psql('db-primary', 'SELECT system_identifier FROM pg_control_system()');
    const { manifest: metadata, checksum, rejected } = await selectBackup(backupFolder, writerSystemId);
    if (!metadata) throw new Error('No complete fixture backup passed identity and checksum validation');
    if (rejected.length) emit('backup_candidates_rejected', { rejected });
    const before = acknowledgements().length;
    await sleep(1250);
    if (load.exitCode !== null || acknowledgements().length <= before ||
        identity('db-primary', 'primary-data').id !== primary.id) throw new Error('Checkout traffic or target proof changed before injection');
    if (physical) {
      const lsn = psql('db-primary',"SELECT pg_create_restore_point('cycle_boundary')");
      const segment = psql('db-primary',"SELECT pg_walfile_name('"+lsn+"'::pg_lsn)");
      psql('db-primary','SELECT pg_switch_wal()');
      for(let i=0;i<80 && !fs.existsSync(path.join(backupFolder,segment+'.sha256'));i++) await sleep(250);
      if(!fs.existsSync(path.join(backupFolder,segment+'.sha256'))) throw Error('WAL target unavailable');
      emit('archive_boundary',{lsn,segment,writerSystemId});
    }
    const fd=fs.openSync(ledger,'a');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    const injectionAt = now();
    emit('injection', { scenario, target: primary.id, volume: primary.volume, injectionAt, metadata, checksum, backupLog,
      acknowledgementsBeforeWait: before, acknowledgementsAtInjection: acknowledgements().length });
    if (scenario === 't01') docker(['stop', '-t', '0', primary.id]);
    else docker(['rm', '-f', primary.id]);

    let t0;
    let failures = 0;
    for (let attempt = 0; attempt < 8; attempt++) {
      const response = await probe('health');
      emit('outage_probe', { status: response.status });
      failures = response.status === 200 ? 0 : failures + 1;
      if (failures === 2) { t0 = now(); break; }
      await sleep(500);
    }
    if (!t0) throw new Error('Transaction outage was not confirmed');
    let writer;
    if (scenario === 't01') {
      const replay = psql('db-standby', 'SELECT pg_is_in_recovery(), pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()');
      if (!replay.startsWith('t|') || replay.split('|').some((field) => !field)) throw new Error('Standby did not qualify');
      emit('promotion_candidate', { service: 'db-standby', replay });
      if (psql('db-standby', 'SELECT pg_promote(true, 30)') !== 't') throw new Error('Promotion failed');
      writer = 'db-standby';
    } else {
      if (scenario === 't03') docker(['rm','-f',identity('db-standby','standby-data').id]);
      else compose(['stop', 'db-standby']);
      compose(['up', '-d', '--wait', '--no-deps', 'db-restored']);
      const restored = identity('db-restored', 'restored-data');
      if (restored.volume === primary.volume) throw new Error('Restore data volume is not fresh');
      emit('restore', { target: restored, output: physical ? 'verified physical base + named WAL target' : compose(['exec', '-T', 'db-restored', 'sh', '/restore.sh', metadata.id]) });
      writer = 'db-restored';
    }
    if(synchronous){
      env.FLASH_WRITER=writer;
      compose(['up','-d','--wait','--no-deps','db-redundant']);
      await requireSynchronous(writer,'recovery-r1');
    }
    if (psql(writer, 'SELECT pg_is_in_recovery()') !== 'f') throw new Error('New writer did not become writable');
    const cutoff = Date.parse(t0);
    const acked = acknowledgements().filter((row) => Date.parse(row.at) <= cutoff)
      .sort((a, b) => a.at.localeCompare(b.at));
    const recovered = psql(writer, recoveredOrdersSql).split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const { missing, mismatches, unverified, verified } = compareAcknowledgements(acked, recovered);
    fs.writeFileSync(path.join(directory, 'pre-replay-gap.json'), JSON.stringify({
      t0, acknowledged: acked.length, missing, mismatches, unverified, verified,
    }, null, 2) + '\n');
    let reconciliation;
    if(physical) {
      reconciliation=JSON.parse(compose(['run','--rm','-T','--no-deps','backend','node','-e',
        fs.readFileSync('scripts/reconcile-fixture-receipts.cjs','utf8')],JSON.stringify({writer,acks:missing,systemId:writerSystemId})));
      const reread=psql(writer,recoveredOrdersSql).split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const final=compareAcknowledgements(acked,reread);
      emit('receipt_reconciliation',{replayed:reconciliation.replayed.length,quarantined:reconciliation.quarantined,
        missing:final.missing.length,mismatches:final.mismatches.length,unverified:final.unverified.length,verified:final.verified.length});
    }
    env.FLASH_WRITER = writer;
    env.FLASH_READERS = 'db-redundant';
    compose(['up', '-d', '--no-deps', '--wait', 'backend']);
    const key = randomUUID();
    let checkout;
    for (let attempt = 0; attempt < 20; attempt++) {
      checkout = await probe('flashsale/checkout', { method: 'POST',
        body: JSON.stringify({ user_id: 3, payment_method: 'QRIS', items: [
          { product_id: 7, quantity: 1 }, { product_id: 8, quantity: 1 },
        ] }), headers: { Cookie:probeCookie, 'Idempotency-Key': key, 'Content-Type': 'application/json' } });
      if ([200, 201].includes(checkout.status)) break;
      await sleep(500);
    }
    const audit = await probe('stats');
    const valid = [200, 201].includes(checkout.status) && checkout.data?.order?.items?.length === 2 &&
      audit.status === 200 && ['negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']
        .every((check) => audit.data[check] === '0') && mismatches.length === 0 && unverified.length === 0 &&
      (await probe('health')).status === 200;
    if (!valid) throw new Error('Post-recovery checkout and business audit did not pass');
    const t1 = now();
    const rtoSeconds = (Date.parse(t1) - cutoff) / 1000;
    const latestAcknowledgedRecovered = verified.at(-1)?.at;
    const matched = new Set(verified.map((row) => row.key));
    let verifiedPrefixBoundary;
    for (const row of acked) {
      if (!matched.has(row.key)) break;
      verifiedPrefixBoundary = row.at;
    }
    const boundary = !physical && scenario === 't02' ? metadata.snapshotStart : verifiedPrefixBoundary;
    const rpoBoundaryAgeSeconds = boundary ? (cutoff - Date.parse(boundary)) / 1000 : null;
    const receiptRpoAtInjection = verifiedPrefixBoundary ? Math.max(0,(Date.parse(injectionAt)-Date.parse(verifiedPrefixBoundary))/1000) : null;
    const timing = recoveryTimingVerdict(rtoSeconds, rpoBoundaryAgeSeconds);
    emit('business_recovered', { writer, writerInRecovery: false, checkoutStatus: checkout.status,
      postRecoveryOrderId: checkout.data.order.id, t0, t1, rtoSeconds, boundary, rpoBoundaryAgeSeconds, receiptRpoAtInjection, timing,
      latestAcknowledgedRecovered, verifiedPrefixBoundary, acknowledged: acked.length, missing: missing.length,
      firstMissingAck: missing[0]?.at, lastMissingAck: missing.at(-1)?.at,
      mismatches: mismatches.length, unverified: unverified.length, verified: verified.length,
      reconciliation: physical ? 'see receipt_reconciliation; missing count above precedes replay' : 'not-run', audit: audit.data });
    try { compose(['up', '-d', '--wait', '--no-deps', 'db-redundant']); }
    catch(error){
      const messages=compose(['logs','--no-color','--no-log-prefix','db-redundant']).split(/\r?\n/)
        .filter(line=>/FATAL:|PANIC:|DETAIL:.*lower setting|pg_basebackup: error/.test(line)&&!/password|conninfo|postgres:\/\//i.test(line)).slice(-6);
      emit('reseed_error',{messages});throw error;
    }
    emit('redundancy', { role: psql('db-redundant', 'SELECT pg_is_in_recovery()'),
      source: psql(writer, 'SELECT application_name, state, replay_lsn FROM pg_stat_replication') });
    emit('load_exit', { code: await loadExit });
    const ledgerRows=fs.readFileSync(ledger,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const all=psql(writer,recoveredOrdersSql).split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const audited=compareAcknowledgements(acknowledgements(),all);
    const keys=new Set(all.map(row=>row.key));
    const uncertain=ledgerRows.filter(row=>!row.status || row.status>=500);
    emit('final_ledger',{receipts:acknowledgements().length,verified:audited.verified.length,missing:audited.missing.length,
      mismatches:audited.mismatches.length,unverified:audited.unverified.length,uncertain:uncertain.length,
      uncertainFound:uncertain.filter(row=>keys.has(row.key)).length,pending:ledgerRows.filter(row=>row.status===202).length});
    if (audited.missing.length || audited.mismatches.length || audited.unverified.length) throw Error('Acknowledged receipt gap remains');
    if (timing.rto !== 'PASS' || timing.rpo !== 'PASS') {
      throw new Error(`DR timing targets: RTO ${timing.rto}, RPO ${timing.rpo}`);
    }
  } finally {
    if (load.exitCode === null) load.kill();
  }
}
withTopologyLock(project, () => main().finally(() => {
  if (ownsFixture && process.env.DR_FIXTURE_CLEANUP === 'yes') cleanup();
})).catch((error) => {
  if (ownsFixture) emit('failed', { error: error.message.split('\n')[0] });
  console.error(error.message);
  process.exitCode = 1;
});

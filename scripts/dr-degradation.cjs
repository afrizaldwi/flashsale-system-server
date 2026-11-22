'use strict';
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const project = process.env.FIXTURE_PROJECT;
const port = Number(process.env.FLASH_PORT);
if (!/^fs-rebuild-[a-z0-9-]+-dr-t02$/.test(project || '') || port < 18000 || port > 18999) throw new Error('Use a recovered synthetic T02 project.');
const directory = 'results/p4/' + project;
if (!fs.readFileSync(directory + '/incident.ndjson', 'utf8').includes('"state":"redundancy"')) throw new Error('Recovery evidence missing');
const env = { ...process.env, FLASH_BACKUP_DIR: require('node:path').resolve(directory, 'synthetic-backups'),
  FLASH_WRITER: 'db-restored', FLASH_READERS: 'db-redundant' };
const cli = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', timeout: 60000 }).trim();
const dc = (...args) => cli('compose', '--env-file', '.env.example', '-p', project,
  '-f', 'docker-compose.yml', '-f', 'docker-compose.p4.yml', '--profile', 'recovery', ...args);
const base = 'http://127.0.0.1:' + port + '/api/';
const fetchStatus = async (route) => {
  try { return (await fetch(base + route, { signal: AbortSignal.timeout(5000) })).status; } catch { return 0; }
};
const record = (mode, details) => {
  const row = JSON.stringify({ at: new Date().toISOString(), mode, ...details });
  console.log(row);
  fs.appendFileSync(directory + '/degradation.ndjson', row + '\n');
};
const ids = (...services) => {
  const result = dc('ps', '-q', ...services).split(/\r?\n/).filter(Boolean);
  if (!result.length) throw new Error('No verified targets');
  for (const id of result) {
    const labels = JSON.parse(cli('inspect', '-f', '{{json .Config.Labels}}', id));
    if (labels['com.docker.compose.project'] !== project || !services.includes(labels['com.docker.compose.service'])) {
      throw new Error('Scope mismatch');
    }
  }
  return result;
};
async function outage(mode, targets, check) {
  try {
    cli('stop', ...targets);
    await sleep(4200);
    const health = await fetchStatus('health');
    const live = await fetchStatus('live');
    const products = await fetchStatus('products');
    record(mode, { targets, health, live, products, passed: check({ health, live, products }) });
  } finally {
    cli('start', ...targets);
    for (let i = 0; i < 35; i++) {
      if (await fetchStatus('health') === 200) return;
      await sleep(700);
    }
    throw new Error('Fixture did not recover from ' + mode);
  }
}
async function main() {
  if (await fetchStatus('health') !== 200) throw new Error('Restored fixture unavailable');
  await outage('both backends', ids('backend'), ({ health }) => [502, 504].includes(health));
  await outage('ingress', ids('nginx-ingress'), ({ health }) => health === 0);
  await outage('all active DB nodes', ids('db-redundant', 'db-restored'), ({ health, live, products }) =>
    health === 503 && live === 200 && products === 503);
  await outage('local stack stop', ids('backend', 'nginx-ingress', 'db-redundant', 'db-restored'),
    ({ health }) => health === 0);
  record('recovered', { health: await fetchStatus('health') });
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });

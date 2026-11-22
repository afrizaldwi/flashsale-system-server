'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { compareAcknowledgements, recoveredOrdersSql } = require('../scripts/dr-ack-audit.cjs');

const [docker, project, output] = process.argv.slice(2);
const origin = process.env.FIXTURE_URL;
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-ack-final-c1$/);
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:18\d{3}$/);
const prefix = ['compose', '--env-file', '.env.example', '-p', project, '-f', 'docker-compose.c1.yml'];
const sql = ['exec', '-T', 'db-primary', 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db', '-v', 'ON_ERROR_STOP=1'];
const cli = (args, input) => execFileSync(docker, args, { encoding: 'utf8', timeout: 15000, input }).trim();
const parse = (data) => data.split(/\r?\n/).filter(Boolean).map(JSON.parse);

const writer = cli([...prefix, 'ps', '-q', 'db-primary']);
assert(writer);
const [metadata] = JSON.parse(cli(['inspect', writer]));
assert.equal(metadata.Config.Labels['com.docker.compose.project'], project);
assert.equal(metadata.Config.Labels['com.docker.compose.service'], 'db-primary');
cli([...prefix, ...sql], readFileSync('tests/load-fixture.sql'));
const ledgerPath = join(output, 'acks.ndjson');
execFileSync('k6', ['run', '--quiet', '--log-format', 'raw', '--console-output', ledgerPath,
  'tests/stress-test.js'], {
  timeout: 20000, stdio: 'inherit',
  env: { ...process.env, BASE_URL: origin, LEDGER: 'yes', VUS: '2', DURATION: '3s', READ_PERCENT: '0', K6_NO_USAGE_REPORT: 'true' },
});
const acks = parse(readFileSync(ledgerPath, 'utf8')).filter((entry) => [200, 201].includes(entry.status));
assert(acks.length >= 4);
const stored = parse(cli([...prefix, ...sql, '-c', recoveredOrdersSql]));
const result = compareAcknowledgements(acks, stored);
assert.equal(result.verified.length, acks.length);
assert.equal(result.missing.length + result.mismatches.length + result.unverified.length, 0);
const report = { acknowledgements: acks.length, ...result };
writeFileSync(join(output, 'ack-integrity.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ acknowledgements: acks.length, verified: result.verified.length, missing: 0, mismatches: 0, unverified: 0 }));

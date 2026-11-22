#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const options = process.argv.slice(2);
const base = options.find((arg) => arg.startsWith('--base-url='))?.slice('--base-url='.length) ||
  process.env.FIXTURE_URL;
if (options.some((arg) => !arg.startsWith('--base-url=')) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(base || '') || !process.env.BRAVE_BIN) {
  console.error('Usage: set BRAVE_BIN to a Chromium executable, then run node tests/e2e/run-e2e.js --base-url=http://127.0.0.1:<fixture-port>');
  process.exitCode = 2;
} else {
  const status = spawnSync(process.execPath, ['--test', '--test-force-exit', 'tests/e2e/rebuild.test.cjs'], {
    env: { ...process.env, FIXTURE_URL: base },
    stdio: 'inherit',
  });
  process.exitCode = status.status ?? 1;
}

'use strict';
const { existsSync, mkdirSync, rmdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

function lockPath(project) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(project || '')) throw new Error('Invalid topology lock project');
  return resolve(__dirname, '..', '.fixture', 'topology', project);
}

function topologyLocked(project) {
  return existsSync(lockPath(project));
}

async function withTopologyLock(project, action) {
  const path = lockPath(project);
  mkdirSync(dirname(path), { recursive: true });
  try {
    mkdirSync(path);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Topology changes already in progress for ' + project);
  }
  try {
    return await action();
  } finally {
    rmdirSync(path);
  }
}

module.exports = { topologyLocked, withTopologyLock };

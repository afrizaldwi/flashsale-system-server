'use strict';
const { realpathSync } = require('node:fs');

const readerServices = ['db-standby', 'db-r2', 'db-r3'];

function assertServiceScope(containers, project, service, workspace) {
  if (containers.length === 0) throw new Error('Missing Compose service: ' + service);
  for (const container of containers) {
    const labels = container.Config.Labels || {};
    const workingDir = labels['com.docker.compose.project.working_dir'];
    if (labels['com.docker.compose.project'] !== project || labels['com.docker.compose.service'] !== service ||
        labels['com.docker.compose.oneoff'] === 'True' ||
        (workspace && (!workingDir || realpathSync(workingDir) !== realpathSync(workspace)))) {
      throw new Error('Unexpected Compose project, service or workspace for ' + service);
    }
  }
}

function assertIngressBinding(container, port) {
  const bindings = container.NetworkSettings.Ports['80/tcp'];
  if (bindings?.length !== 1 || bindings[0].HostIp !== '127.0.0.1' || Number(bindings[0].HostPort) !== port) {
    throw new Error('Ingress loopback binding does not match the controller target');
  }
}

function backendReaderHosts(containers) {
  const get = (item, key) => item.Config.Env.find((entry) => entry.startsWith(key + '='))?.slice(key.length + 1);
  const active = (get(containers[0], 'POSTGRES_READ_HOSTS') || '').split(',');
  if (active.some((host, index) => host !== readerServices[index]) ||
      containers.some((item) => get(item, 'POSTGRES_HOST') !== 'db-primary' ||
        get(item, 'POSTGRES_READ_HOSTS') !== active.join(','))) {
    throw new Error('Backend instances disagree on the primary or ordered read-replica membership');
  }
  return active;
}

module.exports = { assertServiceScope, assertIngressBinding, backendReaderHosts };

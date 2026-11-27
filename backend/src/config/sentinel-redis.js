'use strict';

const net = require('node:net');
const { createClient } = require('redis');

function parseRespReply(buffer) {
  const text = buffer.toString('utf8');
  const lines = text.split('\r\n');
  if (!lines.length) throw new Error('Empty RESP reply');
  const first = lines[0];
  if (first.startsWith('-')) throw new Error(first.slice(1));
  if (first.startsWith('+')) return first.slice(1);
  if (first.startsWith(':')) return Number(first.slice(1));
  if (first.startsWith('*')) {
    const count = Number(first.slice(1));
    if (count < 0) return null;
    if (lines.length < 2 + count * 2) return undefined;
    const items = [];
    let idx = 1;
    for (let i = 0; i < count && idx + 1 < lines.length; i++) {
      if (lines[idx].startsWith('$')) {
        const len = Number(lines[idx].slice(1));
        idx++;
        items.push(len < 0 ? null : lines[idx]);
        idx++;
      } else {
        items.push(lines[idx]);
        idx++;
      }
    }
    return items.length === count ? items : undefined;
  }
  return text;
}

function encodeRespCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const s = String(arg);
    out += `$${Buffer.byteLength(s, 'utf8')}\r\n${s}\r\n`;
  }
  return out;
}

function querySentinel(host, port, args, timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port: Number(port) });
    const chunks = [];
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(val);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('Sentinel timeout')));
    socket.on('error', (err) => finish(err));
    socket.on('connect', () => {
      socket.write(encodeRespCommand(args));
    });
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const str = raw.toString('utf8');
      if (str.endsWith('\r\n')) {
        try {
          const parsed = parseRespReply(raw);
          if (parsed !== undefined) {
            finish(null, parsed);
          }
        } catch (err) {
          finish(err);
        }
      }
    });
  });
}

async function resolveMasterFromSentinels(sentinels, masterName, minAgreed = 1) {
  const results = await Promise.allSettled(
    sentinels.map(({ host, port }) => querySentinel(host, port, ['SENTINEL', 'get-master-addr-by-name', masterName])),
  );
  const counts = new Map();
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value) && r.value[0] && r.value[1]) {
      const addr = `${r.value[0]}:${r.value[1]}`;
      counts.set(addr, (counts.get(addr) || 0) + 1);
    }
  }
  if (!counts.size) return null;
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length > 1 && sorted[0][1] === sorted[1][1]) {
    throw new Error('Sentinel split-brain detected');
  }
  const [bestAddr, votes] = sorted[0];
  if (votes < minAgreed) return null;
  const lastColon = bestAddr.lastIndexOf(':');
  return { host: bestAddr.slice(0, lastColon), port: Number(bestAddr.slice(lastColon + 1)), votes };
}

function parseSentinelList(spec) {
  return String(spec || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.lastIndexOf(':');
      return { host: entry.slice(0, idx), port: Number(entry.slice(idx + 1)) || 26379 };
    });
}

function createSentinelSessionManager({ sentinelsSpec, masterName, password }) {
  const sentinels = parseSentinelList(sentinelsSpec);
  let activeClient = null;
  let activeAddr = null;
  let connecting = null;
  let closed = false;

  async function verifyMasterRole(client) {
    const role = await client.sendCommand(['ROLE']);
    if (!Array.isArray(role) || role[0] !== 'master') {
      throw new Error(`Redis instance is ${role?.[0] || 'unknown'}, not master`);
    }
  }

  async function disconnectActive() {
    const old = activeClient;
    activeClient = null;
    activeAddr = null;
    if (old && old.isOpen) {
      await old.disconnect().catch(() => {});
    }
  }

  async function connectMaster() {
    if (closed) throw new Error('Session manager closed');
    const resolved = await resolveMasterFromSentinels(sentinels, masterName, sentinels.length >= 2 ? 2 : 1);
    if (!resolved) throw new Error('No Sentinel quorum for master ' + masterName);
    const addr = `${resolved.host}:${resolved.port}`;
    if (activeClient && activeClient.isReady && activeAddr === addr) {
      return activeClient;
    }
    await disconnectActive();
    const client = createClient({
      socket: {
        host: resolved.host,
        port: resolved.port,
        connectTimeout: 1000,
        reconnectStrategy: false,
      },
      password: password || undefined,
      disableOfflineQueue: true,
    });
    client.on('error', () => {});
    await client.connect();
    await verifyMasterRole(client);
    activeClient = client;
    activeAddr = addr;
    return client;
  }

  async function ensureMaster() {
    if (activeClient && activeClient.isReady) return activeClient;
    if (!connecting) {
      connecting = connectMaster().finally(() => {
        connecting = null;
      });
    }
    return connecting;
  }

  async function execWithMaster(fn, timeoutMs = 1500) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      let timer;
      try {
        const client = await ensureMaster();
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Session timeout')), timeoutMs);
        });
        return await Promise.race([fn(client), deadline]);
      } catch (err) {
        lastError = err;
        await disconnectActive();
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error('Session master unavailable');
  }

  async function isReady() {
    try {
      const client = await ensureMaster();
      await verifyMasterRole(client);
      return Boolean(client.isReady);
    } catch {
      await disconnectActive();
      return false;
    }
  }

  return {
    connect: () => ensureMaster().catch(() => {}),
    exec: execWithMaster,
    isReady,
    currentMaster: () => activeAddr,
    close: async () => {
      closed = true;
      await disconnectActive();
    },
  };
}

module.exports = {
  parseRespReply,
  encodeRespCommand,
  resolveMasterFromSentinels,
  parseSentinelList,
  createSentinelSessionManager,
};

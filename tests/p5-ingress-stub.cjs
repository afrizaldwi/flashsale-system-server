'use strict';

const assert = require('node:assert/strict');
const { lookup } = require('node:dns/promises');
const { createServer } = require('node:http');
const { existsSync, readFileSync } = require('node:fs');

async function main() {
  const body = readFileSync('/asset.webp');
  const names = ['cdn-edge-1', 'cdn-edge-2'];
  const addresses = await Promise.all(names.map(async (name) => (await lookup(name, { family: 4 })).address));
  assert.notEqual(addresses[0], addresses[1], 'Ingress must resolve distinct peer addresses');
  for (const [index, name] of names.entries()) {
    createServer((request, reply) => {
      const fail = existsSync('/tmp/' + name + '.off');
      console.log(JSON.stringify({ name, fail, url: request.url }));
      if (fail) return reply.writeHead(503).end();
      reply.writeHead(200, { 'Content-Type': 'image/webp', 'X-Edge-Id': name });
      reply.end(body);
    }).listen(80, addresses[index]);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

'use strict';
const { Server } = require('node:http');
const { pbkdf2 } = require('node:crypto');

// Loaded only by the isolated Compose overlay. Do real CPU work without using PostgreSQL.
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === 'request' && args[0].method === 'GET' && args[0].url === '/api/fixture-cpu') {
    const rounds = 420000;
    pbkdf2('autoscaling-fixture', 'cpu-work', rounds, 32, 'sha256', error => {
      args[1].statusCode = error ? 500 : 200;
      args[1].setHeader('Content-Type', 'application/json');
      args[1].end(JSON.stringify({ backend: require('node:os').hostname(), rounds }));
    });
    return true;
  }
  return emit.call(this, event, ...args);
};

'use strict';
require('dotenv').config();
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { io } = require('socket.io-client');
const { createNeonPool } = require('../server/services/neonPool');
if (!process.env.NEON_DATABASE_URL) {
  console.error('Set NEON_DATABASE_URL to a dedicated test database first.');
  process.exit(1);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mehfil-smoke-'));
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server/index.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
      CORS_ORIGIN: origin, COMMUNITY_STORAGE_PROVIDER: 'neon', DB_PATH: path.join(dir, 'test.db') },
    stdio: 'ignore' });
  const clients = [], pool = createNeonPool(process.env.NEON_DATABASE_URL);
  const testText = 'Temporary room verification ' + crypto.randomUUID();
  let roomCode;
  try {
    let ready;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw new Error('Server exited before readiness');
      try {
        const response = await fetch(origin + '/api/health/ready', { signal: AbortSignal.timeout(2000) });
        if (response.ok) { ready = await response.json(); break; }
      } catch {}
      await sleep(250);
    }
    assert.deepEqual(ready, { ready: true, storage: 'neon' });
    const page = await fetch(origin + '/');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    const connect = () => {
      const client = io(origin, { forceNew: true, extraHeaders: { Origin: origin }, timeout: 5000 });
      clients.push(client);
      return new Promise((resolve, reject) => { client.once('connect', () => resolve(client)); client.once('connect_error', reject); });
    };
    const [host, guest] = await Promise.all([connect(), connect()]);
    const send = (client, event, data) => new Promise((resolve, reject) => {
      client.timeout(10000).emit('room:' + event, data, (err, result) => err || result?.error
        ? reject(err || new Error(result.error)) : resolve(result));
    });
    const { state } = await send(host, 'create', { songId: 1 });
    roomCode = state.code;
    assert.equal((await send(guest, 'join', { code: state.code })).state.members, 2);
    const changed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { guest.off('room:state', listener); reject(new Error('Sync timeout')); }, 10000);
      function listener(value) {
        if (!value.playing && value.position === 15) {
          clearTimeout(timer); guest.off('room:state', listener); resolve(value);
        }
      }
      guest.on('room:state', listener);
    });
    await send(host, 'control', { playing: false, position: 15 });
    assert.equal((await changed).position, 15);
    const message = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chat timeout')), 10000);
      guest.once('room:message', value => { clearTimeout(timer); resolve(value); });
    });
    await send(host, 'message', { name: 'Smoke test', text: testText });
    const roomMessageId = (await message).id;
    const stored = await pool.query('SELECT id FROM mehfil.room_messages WHERE id=$1', [roomMessageId]);
    assert.equal(stored.rowCount, 1);
    console.log('Production smoke passed: readiness, headers, two clients, sync and Neon room persistence.');
  } finally {
    clients.forEach(client => client.disconnect());
    try {
      if (roomCode) await pool.query('DELETE FROM mehfil.room_messages WHERE room_code=$1 AND text=$2', [roomCode, testText]);
    } catch { console.error('Temporary test message cleanup failed.'); process.exitCode = 1; }
    await pool.end();
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error('Production smoke failed:', error.code || error.message); process.exitCode = 1; });

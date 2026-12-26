const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createStudioRouter } = require('../server/routes/studio');

test('studio isolates workspaces and restores collections with a recovery key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mehfil-studio-test-'));
  const app = express();
  app.use(express.json());
  app.use('/api/studio', createStudioRouter({ filename: path.join(dir, 'test.sqlite'), songExists: id => [1, 2].includes(id) }));
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/studio';
  async function request(route, method = 'GET', body, cookie) {
    return fetch(base + route, { method, headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {})
    }, body: body ? JSON.stringify(body) : undefined });
  }
  try {
    assert.equal((await request('/workspace')).status, 401);
    const first = await request('/workspaces', 'POST');
    const cookie = first.headers.get('set-cookie').split(';')[0];
    const { recoveryKey } = await first.json();
    assert.ok(recoveryKey);
    assert.equal((await request('/favorites', 'POST', { songId: 99 }, cookie)).status, 400);
    await request('/favorites', 'POST', { songId: 1 }, cookie);
    const created = await (await request('/playlists', 'POST', { name: 'Evening' }, cookie)).json();
    const id = created.playlists[0].id;
    await request('/playlists/' + id + '/tracks', 'POST', { songId: 2 }, cookie);
    const second = await request('/workspaces', 'POST');
    const otherCookie = second.headers.get('set-cookie').split(';')[0];
    assert.equal((await request('/playlists/' + id, 'DELETE', null, otherCookie)).status, 404);
    assert.deepEqual((await (await request('/workspace', 'GET', null, otherCookie)).json()).favorites, []);
    const recovered = await request('/recover', 'POST', { recoveryKey });
    const restored = await recovered.json();
    assert.deepEqual(restored.favorites, [1]);
    assert.deepEqual(restored.playlists[0].songIds, [2]);
    assert.equal((await request('/recover', 'POST', { recoveryKey: 'invalid' })).status, 401);
    await request('/logout', 'POST', null, cookie);
    assert.equal((await request('/workspace', 'GET', null, cookie)).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    // Windows may keep the SQLite handle open until the test process exits.
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

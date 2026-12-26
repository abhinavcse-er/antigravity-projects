const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createNeonPool } = require('../server/services/neonPool');
const { createNeonCommunity } = require('../server/services/neonCommunity');

test('Neon connections require PostgreSQL and verified TLS', async () => {
  assert.throws(() => createNeonPool('not a URL'), /Invalid/);
  assert.throws(() => createNeonPool('https://example.com'), /PostgreSQL/);
  const pool = createNeonPool('postgresql://user:password@example.neon.tech/db?sslmode=disable&uselibpqcompat=true');
  const url = new URL(pool.options.connectionString);
  assert.equal(url.searchParams.get('sslmode'), 'verify-full');
  assert.equal(url.searchParams.has('uselibpqcompat'), false);
  await pool.end();
});

test('Neon storage scopes edits and deletes to the owner using parameters', async () => {
  const calls = [];
  const row = { id: '12', user_name: 'Dost', user_avatar: '♪', mood: 'love', text: 'hello',
    is_shayari: false, likes: 1, timestamp: '123', owner_id: 'owner', edited_at: null };
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [row] }; }, end: async () => {} };
  const store = createNeonCommunity(null, { pool });
  assert.equal((await store.checkHealth()).ok, true);
  assert.equal((await store.addMessage({ userName: 'Dost', userAvatar: '♪', mood: 'love', text: 'hello', ownerId: 'owner' })).id, 12);
  await store.editMessage(12, 'owner', { text: "x' OR true", isShayari: false });
  assert.match(calls.at(-1).sql, /WHERE id=\$1 AND owner_id=\$2/);
  assert.deepEqual(calls.at(-1).params.slice(0, 3), [12, 'owner', "x' OR true"]);
  await store.deleteMessage(12, 'owner');
  assert.deepEqual(calls.at(-1).params, [12, 'owner']);
  await store.close();
});

test('Neon health reports missing schema without leaking connection details', async () => {
  const pool = { query: async () => { throw Object.assign(new Error('private detail'), { code: '42P01' }); } };
  assert.deepEqual(await createNeonCommunity(null, { pool }).checkHealth(), { ok: false, mode: 'neon', reason: 'schema' });
});

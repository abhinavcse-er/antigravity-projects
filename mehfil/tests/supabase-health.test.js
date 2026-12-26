const { test } = require('node:test');
const assert = require('node:assert/strict');

test('Supabase health distinguishes DNS, schema and successful checks', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-placeholder';
  const originalFetch = global.fetch;
  const storage = require('../server/services/supabaseCommunity');
  try {
    global.fetch = async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); };
    assert.deepEqual(await storage.checkHealth(), { ok: false, mode: 'supabase', reason: 'dns' });
    global.fetch = async () => new Response(JSON.stringify({ code: 'PGRST205' }), { status: 404 });
    assert.equal((await storage.checkHealth()).reason, 'schema');
    const paths = [];
    global.fetch = async url => { paths.push(url); return new Response('[]', { status: 200 }); };
    assert.deepEqual(await storage.checkHealth(), { ok: true, mode: 'supabase' });
    assert.equal(paths.length, 2);
    assert.ok(paths[1].includes('room_messages'));
  } finally { global.fetch = originalFetch; }
});

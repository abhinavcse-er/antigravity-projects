'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createNeonPool } = require('../server/services/neonPool');
const presence = require('../server/services/presenceService');

async function main() {
  if (!process.env.NEON_DATABASE_URL) throw new Error('NEON_DATABASE_URL is required');
  const pool = createNeonPool(process.env.NEON_DATABASE_URL);
  const clientKey = 'presence_smoke_' + crypto.randomUUID().replace(/-/g, '');
  try {
    await presence.initialize();
    await presence.heartbeat(clientKey, 'sukoon');
    await presence.heartbeat(clientKey, 'sukoon');
    const result = await pool.query(
      'SELECT COUNT(*)::int AS count, MAX(mood) AS mood FROM mehfil.live_presence WHERE client_key=$1',
      [clientKey]
    );
    assert.equal(result.rows[0].count, 1, 'repeated heartbeats must upsert one browser row');
    assert.equal(result.rows[0].mood, 'sukoon');
    const health = await presence.health();
    assert.deepEqual(health, { ok: true, mode: 'neon' });
    console.log('[PRESENCE] Neon shared-presence smoke test passed.');
  } finally {
    await pool.query('DELETE FROM mehfil.live_presence WHERE client_key=$1', [clientKey]).catch(() => {});
    await presence.close();
    await pool.end();
  }
}

main().catch(error => {
  console.error('[PRESENCE] Neon smoke test failed:', error.code || error.name);
  process.exitCode = 1;
});

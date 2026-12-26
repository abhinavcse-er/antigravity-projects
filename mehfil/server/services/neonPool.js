'use strict';
const { Pool } = require('pg');

function createNeonPool(connectionString) {
  let url;
  try { url = new URL(connectionString); } catch { throw new Error('Invalid NEON_DATABASE_URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password) {
    throw new Error('NEON_DATABASE_URL must be a PostgreSQL connection URL');
  }
  // Require certificate and hostname verification even if the supplied URL requests weaker TLS.
  url.searchParams.delete('uselibpqcompat');
  url.searchParams.set('sslmode', 'verify-full');
  const pool = new Pool({ connectionString: url.toString(), max: 4, connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000, statement_timeout: 10000, allowExitOnIdle: true });
  pool.on('error', error => console.error('[NEON] Idle connection error:', error.code || 'connection'));
  return pool;
}
module.exports = { createNeonPool };

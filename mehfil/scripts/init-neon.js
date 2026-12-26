'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
if (!process.env.NEON_DATABASE_URL) {
  console.error('Set NEON_DATABASE_URL before initializing Neon.');
  process.exit(1);
}
const pool = new Pool({ connectionString: process.env.NEON_DATABASE_URL, connectionTimeoutMillis: 10000 });
(async () => {
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, '../neon/schema.sql'), 'utf8'));
    console.log('MEHFIL Neon schema is ready.');
  } catch (error) {
    console.error('Neon schema initialization failed:', error.code || 'connection error');
    process.exitCode = 1;
  } finally { await pool.end(); }
})();

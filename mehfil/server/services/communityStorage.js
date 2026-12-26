'use strict';
// Select once per process to avoid splitting writes between independent databases.
const provider = process.env.COMMUNITY_STORAGE_PROVIDER ||
  (process.env.NEON_DATABASE_URL ? 'neon' : 'supabase');
if (!['neon', 'supabase'].includes(provider)) throw new Error('Invalid COMMUNITY_STORAGE_PROVIDER');
if (provider === 'neon' && !process.env.NEON_DATABASE_URL) throw new Error('NEON_DATABASE_URL is required');
module.exports = provider === 'neon'
  ? require('./neonCommunity').createNeonCommunity(process.env.NEON_DATABASE_URL)
  : require('./supabaseCommunity');

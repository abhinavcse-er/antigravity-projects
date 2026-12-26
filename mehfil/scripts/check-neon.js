'use strict';
require('dotenv').config();
const crypto = require('crypto');
const { Pool } = require('pg');
const { createNeonCommunity } = require('../server/services/neonCommunity');
if (!process.env.NEON_DATABASE_URL) {
  console.error('Set NEON_DATABASE_URL before checking Neon.');
  process.exit(1);
}
const store = createNeonCommunity(process.env.NEON_DATABASE_URL);
const cleanupPool = new Pool({ connectionString: process.env.NEON_DATABASE_URL, connectionTimeoutMillis: 10000 });
const owner = 'healthcheck_' + crypto.randomUUID();
(async () => {
  let id, roomMessageId;
  try {
    const health = await store.checkHealth();
    if (!health.ok) throw new Error(health.reason);
    const msg = await store.addMessage({ userName: 'Health check', userAvatar: '♪', mood: 'love',
      text: 'Temporary MEHFIL connectivity check', isShayari: false, ownerId: owner });
    id = msg.id;
    const edited = await store.editMessage(id, owner, { text: 'Updated connectivity check', isShayari: false });
    const liked = await store.likeMessage(id);
    const deleted = await store.deleteMessage(id, owner);
    if (!edited || liked?.likes !== 1 || !deleted) throw new Error('Round trip failed');
    id = null;
    const roomCode = crypto.randomBytes(4).toString('hex').toUpperCase();
    roomMessageId = crypto.randomUUID();
    await store.addRoomMessage({ id: roomMessageId, room_code: roomCode, user_name: 'Health check',
      text: 'Temporary room check', created_at: Date.now() });
    if (!(await store.getRoomMessages(roomCode)).some(m => m.id === roomMessageId)) throw new Error('Room round trip failed');
    await cleanupPool.query('DELETE FROM mehfil.room_messages WHERE id=$1', [roomMessageId]);
    roomMessageId = null;
    console.log('Neon health, community CRUD and room chat verified.');
  } catch (error) {
    console.error('Neon verification failed:', error.code || error.message);
    process.exitCode = 1;
  } finally {
    if (id) await store.deleteMessage(id, owner).catch(() => {});
    if (roomMessageId) await cleanupPool.query('DELETE FROM mehfil.room_messages WHERE id=$1', [roomMessageId]).catch(() => {});
    await cleanupPool.end();
    await store.close();
  }
})();

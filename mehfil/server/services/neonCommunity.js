'use strict';
const { createNeonPool } = require('./neonPool');

function createNeonCommunity(connectionString, options = {}) {
  const pool = options.pool || createNeonPool(connectionString);
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0] || null;
  const message = row => row && ({
    id: Number(row.id), userName: row.user_name, userAvatar: row.user_avatar, mood: row.mood,
    text: row.text, isShayari: row.is_shayari, likes: Number(row.likes),
    timestamp: Number(row.timestamp), ownerId: row.owner_id, editedAt: row.edited_at == null ? null : Number(row.edited_at)
  });
  return {
    enabled: true,
    async initialize() {
      const fs = require('fs');
      const path = require('path');
      await pool.query(fs.readFileSync(path.join(__dirname, '../../neon/schema.sql'), 'utf8'));
    },
    async checkHealth() {
      try {
        await pool.query('SELECT id FROM mehfil.community_messages LIMIT 1');
        await pool.query('SELECT id FROM mehfil.room_messages LIMIT 1');
        return { ok: true, mode: 'neon' };
      } catch (error) {
        return { ok: false, mode: 'neon', reason: error.code === '42P01' || error.code === '3F000' ? 'schema'
          : error.code === '28P01' || error.code === '42501' ? 'credentials_or_grants'
          : error.code === 'ENOTFOUND' ? 'dns' : 'connection' };
      }
    },
    async getMessages(limit = 40) {
      const n = Math.max(1, Math.min(100, Math.floor(Number(limit) || 40)));
      return (await pool.query('SELECT * FROM mehfil.community_messages ORDER BY timestamp DESC, id DESC LIMIT $1', [n])).rows.reverse().map(message);
    },
    async addMessage(data) {
      return message(await one(`INSERT INTO mehfil.community_messages
        (user_name,user_avatar,mood,text,is_shayari,likes,timestamp,owner_id)
        VALUES ($1,$2,$3,$4,$5,0,$6,$7) RETURNING *`,
      [data.userName, data.userAvatar, data.mood, data.text, Boolean(data.isShayari), Date.now(), data.ownerId]));
    },
    async editMessage(id, ownerId, data) {
      return message(await one(`UPDATE mehfil.community_messages SET text=$3,is_shayari=$4,edited_at=$5
        WHERE id=$1 AND owner_id=$2 RETURNING *`, [id, ownerId, data.text, Boolean(data.isShayari), Date.now()]));
    },
    async deleteMessage(id, ownerId) {
      return Boolean(await one('DELETE FROM mehfil.community_messages WHERE id=$1 AND owner_id=$2 RETURNING id', [id, ownerId]));
    },
    async likeMessage(id) {
      return message(await one('UPDATE mehfil.community_messages SET likes=likes+1 WHERE id=$1 RETURNING *', [id]));
    },
    async getRoomMessages(code) {
      return (await pool.query('SELECT * FROM mehfil.room_messages WHERE room_code=$1 ORDER BY created_at DESC LIMIT 100', [code]))
        .rows.reverse().map(row => ({ ...row, created_at: Number(row.created_at) }));
    },
    async addRoomMessage(data) {
      return one(`INSERT INTO mehfil.room_messages (id,room_code,user_name,text,created_at)
        VALUES ($1,$2,$3,$4,$5) RETURNING *`, [data.id, data.room_code, data.user_name, data.text, data.created_at]);
    },
    close: () => pool.end()
  };
}
module.exports = { createNeonCommunity };

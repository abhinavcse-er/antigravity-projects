'use strict';
const { createNeonPool } = require('./neonPool');
const HEARTBEAT_TTL_MS = 70000;
const VALID_MOODS = new Set(['love', 'dard', 'sukoon', 'safar', 'happy', 'late-night']);
const NICKNAMES = ['Aashiq-Dil','Rafi-Ke-Diwane','Kishore-Fan','Ghalib-Ke-Shagird','Sukoon-Seeker','Midnight-Chai','Purani-Jeans','Musafir-Azad','Dil-Ki-Baatein','Pyaar-Tune-Kya-Kiya','Chai-Aur-Ghazal','Pahadon-Ka-Safar','Nostalgia-Soul','Sufi-Sadhak','Bollywood-Geek','Raahi-Anjaan'];
const AVATARS = ['🎶','🥀','☕','🌧️','✨','🎸','📻','🌙','🎧','🚗'];

class PresenceService {
  constructor() {
    this.clients = new Map();
    this.socketToClient = new Map();
    this.lastCleanupAt = 0;
    this.pool = process.env.NEON_DATABASE_URL ? createNeonPool(process.env.NEON_DATABASE_URL) : null;
  }

  createClient(clientKey, mood = 'love') {
    return {
      clientKey,
      nickname: NICKNAMES[Math.floor(Math.random() * NICKNAMES.length)] + '-' + Math.floor(10 + Math.random() * 90),
      avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],
      mood: VALID_MOODS.has(mood) ? mood : 'love',
      joinedAt: Date.now(),
      lastSeen: Date.now(),
      socketIds: new Set()
    };
  }

  toPublicClient(client, socketId = null) {
    return { socketId, nickname: client.nickname, avatar: client.avatar, mood: client.mood, joinedAt: Number(client.joinedAt) };
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(
      'CREATE SCHEMA IF NOT EXISTS mehfil; ' +
      'CREATE TABLE IF NOT EXISTS mehfil.live_presence (' +
      'client_key varchar(100) PRIMARY KEY, nickname varchar(80) NOT NULL, avatar varchar(12) NOT NULL, ' +
      'mood varchar(20) NOT NULL, joined_at_ms bigint NOT NULL, last_seen_ms bigint NOT NULL); ' +
      'CREATE INDEX IF NOT EXISTS live_presence_last_seen_idx ON mehfil.live_presence (last_seen_ms)'
    );
    await this.pool.query('DELETE FROM mehfil.live_presence WHERE last_seen_ms < $1', [Date.now() - HEARTBEAT_TTL_MS]);
    console.log('[PRESENCE] Shared Neon presence store ready.');
  }

  async upsertClient(clientKey, mood) {
    const key = String(clientKey || '').trim().slice(0, 100);
    if (!key) return null;
    const safeMood = VALID_MOODS.has(mood) ? mood : 'love';
    if (!this.pool) {
      let client = this.clients.get(key);
      if (!client) { client = this.createClient(key, safeMood); this.clients.set(key, client); }
      client.mood = safeMood;
      client.lastSeen = Date.now();
      return client;
    }
    const candidate = this.createClient(key, safeMood);
    const now = Date.now();
    const result = await this.pool.query(
      'INSERT INTO mehfil.live_presence (client_key,nickname,avatar,mood,joined_at_ms,last_seen_ms) ' +
      'VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (client_key) DO UPDATE SET ' +
      'mood=EXCLUDED.mood,last_seen_ms=EXCLUDED.last_seen_ms ' +
      'RETURNING client_key,nickname,avatar,mood,joined_at_ms,last_seen_ms',
      [key, candidate.nickname, candidate.avatar, safeMood, now, now]
    );
    const row = result.rows[0];
    return {
      clientKey: row.client_key, nickname: row.nickname, avatar: row.avatar, mood: row.mood,
      joinedAt: Number(row.joined_at_ms), lastSeen: Number(row.last_seen_ms),
      socketIds: this.clients.get(key)?.socketIds || new Set()
    };
  }

  async addClient(socketId, initialMood = 'love', clientKey = socketId) {
    const suppliedKey = String(clientKey || '').trim();
    const key = /^[a-zA-Z0-9_-]{6,100}$/.test(suppliedKey) ? suppliedKey : String(socketId).slice(0, 100);
    const client = await this.upsertClient(key, initialMood);
    if (!client) return null;
    this.clients.set(key, client);
    client.socketIds.add(socketId);
    this.socketToClient.set(socketId, key);
    return this.toPublicClient(client, socketId);
  }

  async heartbeat(clientKey, mood = 'love') {
    const client = await this.upsertClient(clientKey, mood);
    if (!client) return null;
    this.clients.set(client.clientKey, client);
    return this.getStats();
  }

  async removeClient(socketId) {
    const key = this.socketToClient.get(socketId);
    if (!key) return null;
    this.socketToClient.delete(socketId);
    const client = this.clients.get(key);
    if (!client) return null;
    client.socketIds.delete(socketId);
    // Keep the row until its heartbeat TTL expires; the browser may still poll.
    return this.toPublicClient(client);
  }

  async updateClientMood(socketId, mood) {
    const key = this.socketToClient.get(socketId);
    if (!key) return null;
    const safeMood = VALID_MOODS.has(mood) ? mood : 'love';
    const now = Date.now();
    if (this.pool) {
      const result = await this.pool.query(
        'UPDATE mehfil.live_presence SET mood=$2,last_seen_ms=$3 WHERE client_key=$1 ' +
        'RETURNING client_key,nickname,avatar,mood,joined_at_ms,last_seen_ms',
        [key, safeMood, now]
      );
      const row = result.rows[0];
      if (!row) return null;
      const client = {
        clientKey: row.client_key, nickname: row.nickname, avatar: row.avatar, mood: row.mood,
        joinedAt: Number(row.joined_at_ms), lastSeen: Number(row.last_seen_ms),
        socketIds: this.clients.get(key)?.socketIds || new Set()
      };
      this.clients.set(key, client);
      return this.toPublicClient(client, socketId);
    }
    const client = this.clients.get(key);
    if (!client) return null;
    client.mood = safeMood;
    client.lastSeen = now;
    return this.toPublicClient(client, socketId);
  }

  async getClient(socketId) {
    const key = this.socketToClient.get(socketId);
    if (!key) return null;
    if (this.pool) {
      const result = await this.pool.query(
        'SELECT client_key,nickname,avatar,mood,joined_at_ms FROM mehfil.live_presence ' +
        'WHERE client_key=$1 AND last_seen_ms >= $2',
        [key, Date.now() - HEARTBEAT_TTL_MS]
      );
      const row = result.rows[0];
      if (!row) return null;
      return this.toPublicClient({
        clientKey: row.client_key, nickname: row.nickname, avatar: row.avatar,
        mood: row.mood, joinedAt: Number(row.joined_at_ms)
      }, socketId);
    }
    const client = this.clients.get(key);
    return client ? this.toPublicClient(client, socketId) : null;
  }

  async getStats() {
    const now = Date.now();
    const moods = { love: 0, dard: 0, sukoon: 0, safar: 0, happy: 0, 'late-night': 0 };
    if (this.pool) {
      if (now - this.lastCleanupAt >= 30000) {
        await this.pool.query('DELETE FROM mehfil.live_presence WHERE last_seen_ms < $1', [now - HEARTBEAT_TTL_MS]);
        this.lastCleanupAt = now;
      }
      const result = await this.pool.query(
        'SELECT mood,COUNT(*)::int AS count FROM mehfil.live_presence ' +
        'WHERE last_seen_ms >= $1 GROUP BY mood',
        [now - HEARTBEAT_TTL_MS]
      );
      for (const row of result.rows) {
        const mood = VALID_MOODS.has(row.mood) ? row.mood : 'love';
        moods[mood] = Number(row.count) || 0;
      }
      const total = Object.values(moods).reduce((sum, count) => sum + count, 0);
      return { total, realConnected: total, moods };
    }
    for (const [key, client] of this.clients.entries()) {
      if (client.socketIds.size === 0 && now - client.lastSeen > HEARTBEAT_TTL_MS) this.clients.delete(key);
    }
    for (const client of this.clients.values()) moods[VALID_MOODS.has(client.mood) ? client.mood : 'love']++;
    const total = this.clients.size;
    return { total, realConnected: total, moods };
  }

  async health() {
    if (!this.pool) return { ok: process.env.RENDER !== 'true', mode: 'memory' };
    await this.pool.query('SELECT COUNT(*) FROM mehfil.live_presence');
    return { ok: true, mode: 'neon' };
  }

  close() {
    return this.pool ? this.pool.end() : Promise.resolve();
  }
}
module.exports = new PresenceService();

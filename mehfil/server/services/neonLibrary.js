'use strict';
const { createNeonPool } = require('./neonPool');

// The catalogue is bundled with the app. Personal data lives in Postgres.
function createNeonLibrary(url, catalog) {
  const pool = createNeonPool(url);
  const normalize = row => {
    if (!row) return null;
    for (const key of ['createdAt', 'updatedAt', 'playedAt', 'favoritedAt', 'addedAt', 'songCount']) {
      if (row[key] != null) row[key] = Number(row[key]);
    }
    return row;
  };
  const rows = async (sql, params = [], client = pool) => (await client.query(sql, params)).rows.map(normalize);
  const one = async (sql, params = [], client = pool) => (await rows(sql, params, client))[0] || null;
  async function locked(key, fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  const playlistFields = 'id, name, "createdAt", "updatedAt"';
  const library = {
    async init() {
      await locked('mehfil-library-schema-v1', async client => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS app_requests (id serial PRIMARY KEY, "songTitle" text NOT NULL,
            artist text, mood text NOT NULL, "requesterName" text, dedication text,
            votes integer NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'pending', "createdAt" bigint NOT NULL);
          CREATE TABLE IF NOT EXISTS app_favorites ("userId" text NOT NULL, "songId" integer NOT NULL,
            "createdAt" bigint NOT NULL, PRIMARY KEY ("userId", "songId"));
          CREATE TABLE IF NOT EXISTS app_song_plays ("songId" integer PRIMARY KEY, plays integer NOT NULL);
          CREATE TABLE IF NOT EXISTS app_history (id bigserial PRIMARY KEY, "userId" text NOT NULL,
            "songId" integer, mood text NOT NULL, "playedAt" bigint NOT NULL);
          CREATE INDEX IF NOT EXISTS app_history_user ON app_history ("userId", "playedAt" DESC);
          CREATE TABLE IF NOT EXISTS app_playlists (id serial PRIMARY KEY, "userId" text NOT NULL,
            name text NOT NULL, "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL);
          CREATE UNIQUE INDEX IF NOT EXISTS app_playlist_name ON app_playlists ("userId", lower(name));
          CREATE TABLE IF NOT EXISTS app_playlist_songs ("playlistId" integer NOT NULL REFERENCES app_playlists(id) ON DELETE CASCADE,
            "songId" integer NOT NULL, position integer NOT NULL, "addedAt" bigint NOT NULL,
            PRIMARY KEY ("playlistId", "songId"));
        `);
      });
    },
    async health() { await pool.query('SELECT 1 FROM app_favorites LIMIT 1'); return true; },
    close: () => pool.end(),
    getPlayCounts: () => rows('SELECT "songId", plays FROM app_song_plays'),
    incrementPlay: (id, initial) => one(`INSERT INTO app_song_plays ("songId", plays) VALUES ($1,$2)
      ON CONFLICT ("songId") DO UPDATE SET plays = app_song_plays.plays + 1 RETURNING plays`, [id, initial + 1]),
    getRequests: () => rows('SELECT * FROM app_requests ORDER BY votes DESC, "createdAt" DESC LIMIT 30'),
    addRequest: ({ songTitle, artist, mood, requesterName, dedication }) => one(
      'INSERT INTO app_requests ("songTitle", artist, mood, "requesterName", dedication, "createdAt") VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [songTitle, artist || 'Unknown', mood || 'love', requesterName || 'Mehfil Dost', dedication || '', Date.now()]),
    voteRequest: id => one('UPDATE app_requests SET votes = votes + 1 WHERE id = $1 RETURNING *', [id]),
    async recordListening(userId, songId, mood) {
      if (!userId || !mood) return;
      await locked('history:' + userId, async client => {
        await client.query('INSERT INTO app_history ("userId", "songId", mood, "playedAt") VALUES ($1,$2,$3,$4)',
          [userId, Number.isSafeInteger(Number(songId)) && Number(songId) > 0 ? Number(songId) : null, mood, Date.now()]);
        await client.query('DELETE FROM app_history WHERE "userId" = $1 AND id NOT IN (SELECT id FROM app_history WHERE "userId" = $1 ORDER BY "playedAt" DESC, id DESC LIMIT 500)', [userId]);
      });
    },
    getListeningHistory: (userId, limit = 100) => rows('SELECT "songId", mood, "playedAt" FROM app_history WHERE "userId" = $1 ORDER BY "playedAt" DESC, id DESC LIMIT $2',
      [userId, Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)))]),
    async getFavorites(userId) {
      const favorites = await rows('SELECT "songId", "createdAt" FROM app_favorites WHERE "userId" = $1 ORDER BY "createdAt" DESC', [userId]);
      return favorites.map(f => { const song = catalog.getSongById(f.songId); return song ? { ...song, favoritedAt: f.createdAt } : null; }).filter(Boolean);
    },
    toggleFavorite: (userId, songId) => locked('favorite:' + userId + ':' + songId, async client => {
      const removed = await client.query('DELETE FROM app_favorites WHERE "userId" = $1 AND "songId" = $2 RETURNING "songId"', [userId, songId]);
      if (removed.rowCount) return { isFavorite: false };
      await client.query('INSERT INTO app_favorites ("userId", "songId", "createdAt") VALUES ($1,$2,$3)', [userId, songId, Date.now()]);
      return { isFavorite: true };
    }),
    getPlaylists: userId => rows(`SELECT p.id, p.name, p."createdAt", p."updatedAt", count(s."songId") AS "songCount"
      FROM app_playlists p LEFT JOIN app_playlist_songs s ON s."playlistId" = p.id WHERE p."userId" = $1
      GROUP BY p.id ORDER BY p."updatedAt" DESC, p.id DESC`, [userId]),
    async getPlaylist(userId, id) {
      const playlist = await one(`SELECT ${playlistFields} FROM app_playlists WHERE id = $1 AND "userId" = $2`, [id, userId]);
      if (!playlist) return null;
      const links = await rows('SELECT "songId", position, "addedAt" FROM app_playlist_songs WHERE "playlistId" = $1 ORDER BY position, "addedAt"', [id]);
      return { ...playlist, songs: links.map(link => { const song = catalog.getSongById(link.songId); return song ? { ...song, position: link.position, addedAt: link.addedAt } : null; }).filter(Boolean) };
    },
    createPlaylist: (userId, name) => locked('playlists:' + userId, async client => {
      const existing = await one('SELECT count(*) AS n FROM app_playlists WHERE "userId" = $1', [userId], client);
      if (Number(existing.n) >= 30) return null;
      const now = Date.now();
      return one(`INSERT INTO app_playlists ("userId", name, "createdAt", "updatedAt") VALUES ($1,$2,$3,$3) ON CONFLICT DO NOTHING RETURNING ${playlistFields}`, [userId, name, now], client);
    }),
    renamePlaylist: (userId, id, name) => locked('playlists:' + userId, async client => {
      const duplicate = await one('SELECT id FROM app_playlists WHERE "userId" = $1 AND lower(name) = lower($2) AND id <> $3', [userId, name, id], client);
      if (duplicate) return null;
      return one(`UPDATE app_playlists SET name = $1, "updatedAt" = $2 WHERE id = $3 AND "userId" = $4 RETURNING ${playlistFields}`, [name, Date.now(), id, userId], client);
    }),
    async deletePlaylist(userId, id) { return Boolean(await one('DELETE FROM app_playlists WHERE id = $1 AND "userId" = $2 RETURNING id', [id, userId])); },
    addSongToPlaylist: (userId, id, songId) => locked('playlist:' + id, async client => {
      const playlist = await one('SELECT id FROM app_playlists WHERE id = $1 AND "userId" = $2 FOR UPDATE', [id, userId], client);
      if (!playlist || !catalog.getSongById(songId)) return null;
      const added = await client.query(`INSERT INTO app_playlist_songs ("playlistId", "songId", position, "addedAt")
        SELECT $1::integer,$2::integer,COALESCE(MAX(position),-1)+1,$3::bigint FROM app_playlist_songs WHERE "playlistId" = $1
        ON CONFLICT DO NOTHING RETURNING "songId"`, [id, songId, Date.now()]);
      if (added.rowCount) await client.query('UPDATE app_playlists SET "updatedAt" = $1 WHERE id = $2', [Date.now(), id]);
      return { added: Boolean(added.rowCount) };
    }),
    removeSongFromPlaylist: (userId, id, songId) => locked('playlist:' + id, async client => {
      const playlist = await one('SELECT id FROM app_playlists WHERE id = $1 AND "userId" = $2 FOR UPDATE', [id, userId], client);
      if (!playlist) return false;
      const removed = await client.query('DELETE FROM app_playlist_songs WHERE "playlistId" = $1 AND "songId" = $2', [id, songId]);
      if (removed.rowCount) await client.query('UPDATE app_playlists SET "updatedAt" = $1 WHERE id = $2', [Date.now(), id]);
      return Boolean(removed.rowCount);
    })
  };
  return library;
}
module.exports = { createNeonLibrary };

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

const secret = () => crypto.randomBytes(32).toString('base64url');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const SESSION_AGE = 30 * 24 * 60 * 60;

// Each workspace is owned by a high-entropy recovery key. Only hashes are stored.
function createStudioRouter(options = {}) {
  const filename = options.filename || process.env.STUDIO_DB_PATH ||
    path.join(process.env.DB_PATH ? path.dirname(path.resolve(process.env.DB_PATH)) :
      process.env.RENDER === 'true' ? os.tmpdir() : __dirname + '/../db', 'studio.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, recovery_hash TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS favorites (workspace_id TEXT NOT NULL REFERENCES workspaces(id), song_id INTEGER NOT NULL, PRIMARY KEY(workspace_id, song_id));
    CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tracks (playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, song_id INTEGER NOT NULL, PRIMARY KEY(playlist_id, song_id));
  `);
  const songExists = options.songExists || (id => Boolean(require('../services/songService').getSongById(id)));
  const router = express.Router();
  const attempts = new Map();
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && (req.get('sec-fetch-site') === 'cross-site' ||
      (req.get('origin') && (() => { try { return new URL(req.get('origin')).host !== req.get('host'); } catch { return true; } })()))) {
      return res.status(403).json({ error: 'Cross-site request rejected' });
    }
    const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('mehfil_studio='))?.slice(14);
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      req.workspace = db.prepare('SELECT workspace_id FROM sessions WHERE token_hash = ? AND expires > ?').get(hash(token), Date.now())?.workspace_id;
    }
    next();
  });
  function session(req, res, id) {
    const token = secret();
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(token), id, Date.now() + SESSION_AGE * 1000);
    res.cookie('mehfil_studio', token, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: SESSION_AGE * 1000, path: '/api/studio' });
  }
  function state(id) {
    const favorites = db.prepare('SELECT song_id FROM favorites WHERE workspace_id = ?').all(id).map(r => r.song_id);
    const playlists = db.prepare('SELECT id, name FROM playlists WHERE workspace_id = ? ORDER BY rowid DESC').all(id)
      .map(p => ({ ...p, songIds: db.prepare('SELECT song_id FROM tracks WHERE playlist_id = ? ORDER BY rowid').all(p.id).map(r => r.song_id) }));
    return { favorites, playlists };
  }
  router.post('/workspaces', (req, res) => {
    if (req.workspace) return res.json(state(req.workspace));
    const id = secret(), recoveryKey = secret();
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run(id, hash(recoveryKey));
    session(req, res, id);
    res.status(201).json({ ...state(id), recoveryKey });
  });
  router.post('/recover', (req, res) => {
    const ip = req.ip || 'unknown', now = Date.now();
    for (const [key, entry] of attempts) if (entry.until < now) attempts.delete(key);
    const entry = attempts.get(ip) || { count: 0, until: now + 60000 };
    attempts.set(ip, entry);
    if (++entry.count > 20) return res.status(429).json({ error: 'Please try again in a minute' });
    const key = req.body?.recoveryKey;
    const row = typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key) &&
      db.prepare('SELECT id FROM workspaces WHERE recovery_hash = ?').get(hash(key));
    if (!row) return res.status(401).json({ error: 'Invalid recovery key' });
    session(req, res, row.id);
    res.json(state(row.id));
  });
  router.use((req, res, next) => req.workspace ? next() : res.status(401).json({ error: 'Workspace session required' }));
  router.get('/workspace', (req, res) => res.json(state(req.workspace)));
  router.post('/logout', (req, res) => {
    const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('mehfil_studio='))?.slice(14);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
    res.clearCookie('mehfil_studio', { path: '/api/studio' });
    res.json({ ok: true });
  });
  const validSong = id => Number.isSafeInteger(id) && id > 0 && songExists(id);
  router.post('/favorites', (req, res) => {
    const id = Number(req.body?.songId);
    if (!validSong(id)) return res.status(400).json({ error: 'Unknown song' });
    const removed = db.prepare('DELETE FROM favorites WHERE workspace_id = ? AND song_id = ?').run(req.workspace, id).changes;
    if (!removed) db.prepare('INSERT INTO favorites VALUES (?, ?)').run(req.workspace, id);
    res.json(state(req.workspace));
  });
  router.post('/playlists', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 50) return res.status(400).json({ error: 'Name must be 1–50 characters' });
    const list = state(req.workspace).playlists;
    if (list.length >= 30 || list.some(p => p.name.toLowerCase() === name.toLowerCase()))
      return res.status(409).json({ error: 'Playlist already exists or limit reached' });
    db.prepare('INSERT INTO playlists VALUES (?, ?, ?)').run(secret(), req.workspace, name);
    res.status(201).json(state(req.workspace));
  });
  router.post('/playlists/:id/tracks', (req, res) => {
    const owned = db.prepare('SELECT id FROM playlists WHERE id = ? AND workspace_id = ?').get(req.params.id, req.workspace);
    if (!owned) return res.status(404).json({ error: 'Playlist not found' });
    const id = Number(req.body?.songId);
    if (!validSong(id)) return res.status(400).json({ error: 'Unknown song' });
    db.prepare('INSERT OR IGNORE INTO tracks VALUES (?, ?)').run(owned.id, id);
    res.json(state(req.workspace));
  });
  router.delete('/playlists/:id/tracks/:songId', (req, res) => {
    const owned = db.prepare('SELECT id FROM playlists WHERE id = ? AND workspace_id = ?').get(req.params.id, req.workspace);
    if (!owned) return res.status(404).json({ error: 'Playlist not found' });
    const result = db.prepare('DELETE FROM tracks WHERE playlist_id = ? AND song_id = ?').run(owned.id, Number(req.params.songId));
    if (!result.changes) return res.status(404).json({ error: 'Track not found' });
    res.json(state(req.workspace));
  });
  router.delete('/playlists/:id', (req, res) => {
    const result = db.prepare('DELETE FROM playlists WHERE id = ? AND workspace_id = ?').run(req.params.id, req.workspace);
    if (!result.changes) return res.status(404).json({ error: 'Playlist not found' });
    res.json(state(req.workspace));
  });
  return router;
}

module.exports = { createStudioRouter };

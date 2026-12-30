const express = require('express');
const router = express.Router();
const asyncRoute = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);
const config = require('../config');
const db = require('../db/database');
const songService = require('../services/songService');
const presenceService = require('../services/presenceService');
const radioService = require('../services/radioService');
const communityService = require('../services/communityService');
const supabaseCommunity = require('../services/communityStorage');

let presenceBroadcastTimer = null;


function createRateLimiter({ windowMs = 60000, max = 30, ipMultiplier = 10 } = {}) {
  const buckets = new Map();
  let operations = 0;
  return (req, res, next) => {
    const clientId = String(req.headers['x-user-id'] || '').slice(0, 100);
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const checks = [
      { key: 'client:' + (clientId || ip), limit: max },
      { key: 'ip:' + ip, limit: max * ipMultiplier }
    ];
    if ((++operations & 255) === 0) {
      for (const [key, bucket] of buckets) {
        if (now - bucket.startedAt >= windowMs) buckets.delete(key);
      }
    }
    for (const check of checks) {
      let bucket = buckets.get(check.key);
      if (!bucket || now - bucket.startedAt >= windowMs) {
        bucket = { startedAt: now, count: 0 };
        buckets.set(check.key, bucket);
      }
      bucket.count++;
      if (bucket.count > check.limit) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((windowMs - (now - bucket.startedAt)) / 1000))));
        return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      }
    }
    next();
  };
}
const writeLimiter = createRateLimiter({ windowMs: 60000, max: 30 });
const heartbeatLimiter = createRateLimiter({ windowMs: 60000, max: 6, ipMultiplier: 1000 });
const validMoods = new Set(['love', 'dard', 'sukoon', 'safar', 'happy', 'late-night']);
const validClientId = value => /^[a-zA-Z0-9_-]{6,100}$/.test(String(value || ''));

router.get('/health/community-storage', asyncRoute(async (req, res) => {
  const health = await supabaseCommunity.checkHealth();
  res.setHeader('Cache-Control', 'no-store');
  res.status(health.ok ? 200 : 503).json(health);
}));

router.get('/health/presence', asyncRoute(async (req, res) => {
  const health = await presenceService.health();
  res.setHeader('Cache-Control', 'no-store');
  res.status(health.ok ? 200 : 503).json(health);
}));

router.get('/health/ready', asyncRoute(async (req, res) => {
  const storage = await supabaseCommunity.checkHealth();
  const presence = await presenceService.health();
  const localAllowed = process.env.NODE_ENV !== 'production' || process.env.ALLOW_LOCAL_COMMUNITY_STORAGE === 'true';
  const local = db.getStorageStatus();
  let remoteLibraryHealthy = false;
  if (local.engine === 'neon') {
    try { remoteLibraryHealthy = await db.checkRemote(); } catch {}
  }
  const localPersistent = process.env.NODE_ENV !== 'production' || remoteLibraryHealthy ||
    (local.engine === 'sqlite' && local.configured && local.writable) ||
    process.env.ALLOW_EPHEMERAL_LOCAL_DB === 'true';
  const ready = storage.ok && presence.ok && (storage.mode !== 'sqlite' || localAllowed) && localPersistent;
  res.setHeader('Cache-Control', 'no-store');
  res.status(ready ? 200 : 503).json({ ready, storage: storage.mode, presence: presence.mode,
    ...(!presence.ok ? { presenceReason: 'shared_presence_unavailable' } : {}),
    ...(!localPersistent ? { reason: 'persistent_local_database_required' } : {}) });
}));


function schedulePresenceBroadcast(io) {
  if (!io || presenceBroadcastTimer) return;
  presenceBroadcastTimer = setTimeout(() => {
    presenceBroadcastTimer = null;
    presenceService.getStats().then(stats => io.emit('presence:update', stats)).catch(error => {
      console.error('[PRESENCE] Broadcast failed:', error.code || error.name);
    });
  }, 500);
}


 // POST /api/presence/heartbeat
// HTTP heartbeat keeps the live audience accurate when a device's WebSocket
// is blocked or temporarily reconnecting. The device ID is shared with Socket.IO.
router.post('/presence/heartbeat', heartbeatLimiter, asyncRoute(async (req, res) => {
  const clientKey = String(req.headers['x-user-id'] || '').trim();
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(clientKey)) {
    return res.status(400).json({ error: 'A valid client ID is required' });
  }

  const mood = String(req.body?.mood || 'love');
  const stats = await presenceService.heartbeat(clientKey, mood);
  schedulePresenceBroadcast(req.app.get('io'));
  res.json({ ok: true, stats });
}));

// GET /api/status
router.get('/status', asyncRoute(async (req, res) => {
  const stats = await presenceService.getStats();
  const radio = radioService.getCurrentState();
  res.json({
    status: 'online',
    appName: 'MEHFIL',
    tagline: 'Jahan Har Mood Ka Ek Gaana Hai',
    listeners: stats.total,
    moods: stats.moods,
    radio: {
      nowPlaying: radio.currentSong?.title,
      artist: radio.currentSong?.artist,
      elapsedSeconds: radio.elapsedSeconds
    }
  });
}));

// GET /api/moods
router.get('/moods', asyncRoute(async (req, res) => {
  const stats = await presenceService.getStats();
  const result = Object.values(config.moods).map(m => ({
    ...m,
    listeners: stats.moods[m.id] || 0
  }));
  res.json(result);
}));

// GET /api/songs
router.get('/songs', asyncRoute(async (req, res) => {
  try {
    const { mood, search, limit } = req.query;
    if (search && search.trim()) {
      const results = await songService.searchSongs(search.trim(), mood);
      return res.json(results);
    }
    const songs = songService.getSongs({ mood, search, limit: limit ? Number(limit) : 50 });
    res.json(songs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch songs', details: err.message });
  }
}));

// GET /api/songs/random
router.get('/songs/random', asyncRoute(async (req, res) => {
  const { mood } = req.query;
  const song = songService.getRandomSong(mood);
  if (!song) return res.status(404).json({ error: 'No songs found' });
  res.json(song);
}));

// GET /api/songs/:id
router.get('/songs/:id', asyncRoute(async (req, res) => {
  const song = songService.getSongById(req.params.id);
  if (!song) return res.status(404).json({ error: 'Song not found' });
  res.json(song);
}));

// POST /api/songs/:id/play
router.post('/songs/:id/play', writeLimiter, asyncRoute(async (req, res) => {
  const userId = String(req.headers['x-user-id'] || '').trim();
  (await songService.recordPlay(
    req.params.id,
    validClientId(userId) ? userId : null,
    validMoods.has(req.body?.mood) ? req.body.mood : null
  ));
  res.json({ success: true });
}));

// GET /api/radio/personalized
// Recommendations are private to the browser's MEHFIL client ID.
router.get('/radio/personalized', asyncRoute(async (req, res) => {
  const userId = String(req.headers['x-user-id'] || '').trim();
  if (!validClientId(userId)) {
    return res.status(400).json({ error: 'A valid client ID is required' });
  }

  const mood = validMoods.has(req.query.mood) ? req.query.mood : 'love';
  const requestedLimit = Number(req.query.limit) || 20;
  const limit = Math.max(1, Math.min(30, Math.floor(requestedLimit)));
  const recentSongIds = String(req.query.recent || '')
    .split(',')
    .map(Number)
    .filter(id => Number.isInteger(id) && id > 0)
    .slice(0, 12);
  const songs = (await songService.getPersonalizedSongs(userId, mood, limit, recentSongIds));
  const hasHistory = (await db.getListeningHistory(userId, 1)).length > 0;
  const hasFavorites = (await db.getFavorites(userId)).length > 0;

  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    songs,
    profile: {
      mood,
      basedOnHistory: hasHistory,
      basedOnFavorites: hasFavorites,
      basedOnRecentlyPlayed: recentSongIds.length > 0,
      personalized: hasHistory || hasFavorites || recentSongIds.length > 0
    }
  });
}));

// GET /api/radio
router.get('/radio', asyncRoute(async (req, res) => {
  res.json(radioService.getCurrentState());
}));

// GET /api/requests
router.get('/requests', asyncRoute(async (req, res) => {
  res.json((await db.getRequests()));
}));

// POST /api/requests
router.post('/requests', writeLimiter, asyncRoute(async (req, res) => {
  const { songTitle, artist, mood, requesterName, dedication } = req.body || {};
  if (typeof songTitle !== 'string' || !songTitle.trim()) {
    return res.status(400).json({ error: 'Song title is required' });
  }
  const newRequest = (await db.addRequest({
    songTitle: songTitle.trim().slice(0, 160),
    artist: typeof artist === 'string' ? artist.trim().slice(0, 100) : '',
    mood: validMoods.has(mood) ? mood : 'love',
    requesterName: typeof requesterName === 'string' ? requesterName.trim().slice(0, 60) || 'Mehfil Dost' : 'Mehfil Dost',
    dedication: typeof dedication === 'string' ? dedication.trim().slice(0, 500) : ''
  }));

  // Broadcast to all sockets via app-level io
  if (req.app.get('io')) {
    req.app.get('io').emit('request:new', newRequest);
  }

  res.status(201).json(newRequest);
}));

// POST /api/requests/:id/vote
router.post('/requests/:id/vote', writeLimiter, asyncRoute(async (req, res) => {
  const updated = (await db.voteRequest(req.params.id));
  if (!updated) return res.status(404).json({ error: 'Request not found' });

  if (req.app.get('io')) {
    req.app.get('io').emit('request:vote', updated);
  }

  res.json(updated);
}));

// Community messages are returned with a per-request ownership flag.
// The private owner ID is never exposed in public chat payloads.
function publicCommunityMessage(message, requesterId) {
  if (!message) return null;
  const { ownerId, ...publicMessage } = message;
  return { ...publicMessage, isMine: Boolean(requesterId && ownerId && ownerId === requesterId) };
}

function communityRequesterId(req, res) {
  const userId = String(req.headers['x-user-id'] || '').trim();
  if (!validClientId(userId)) {
    res.status(401).json({ error: 'A valid MEHFIL browser identity is required' });
    return null;
  }
  return userId;
}

function validCommunityMessageId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// GET /api/community — always fresh; polling is the recovery path for missed socket events.
router.get('/community', asyncRoute(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  const requesterId = validClientId(req.headers['x-user-id']) ? String(req.headers['x-user-id']) : null;
  try {
    const messages = supabaseCommunity.enabled ? await supabaseCommunity.getMessages(40) : db.getCommunityMessages(40);
    res.json(messages.map(message => publicCommunityMessage(message, requesterId)));
  } catch (error) {
    console.error('[COMMUNITY] Could not load messages:', error);
    res.status(503).json({ error: 'Community is temporarily unavailable. Please try again.' });
  }
}));

// POST /api/community
router.post('/community', writeLimiter, asyncRoute(async (req, res) => {
  const ownerId = communityRequesterId(req, res);
  if (!ownerId) return;
  const message = communityService.normalizeCommunityMessage(req.body || {});
  if (!message) return res.status(400).json({ error: 'Message text cannot be empty' });

  try {
    const newMsg = supabaseCommunity.enabled ? await supabaseCommunity.addMessage({ ...message, ownerId }) : db.addCommunityMessage({ ...message, ownerId });
    const io = req.app.get('io');
    if (io && newMsg) io.emit('community:message', publicCommunityMessage(newMsg, null));
    return res.status(201).json(publicCommunityMessage(newMsg, ownerId));
  } catch (error) {
    console.error('[COMMUNITY] Could not save message:', error);
    return res.status(500).json({ error: 'Message could not be saved. Please try again.' });
  }
}));

// PATCH /api/community/:id — only the browser identity that created a message can edit it.
router.patch('/community/:id', writeLimiter, asyncRoute(async (req, res) => {
  const ownerId = communityRequesterId(req, res);
  if (!ownerId) return;
  const id = validCommunityMessageId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid message ID' });
  const normalized = communityService.normalizeCommunityMessage({
    text: req.body?.text,
    isShayari: req.body?.isShayari
  });
  if (!normalized) return res.status(400).json({ error: 'Message text cannot be empty' });

  try {
    const updated = supabaseCommunity.enabled
      ? await supabaseCommunity.editMessage(id, ownerId, { text: normalized.text, isShayari: normalized.isShayari })
      : db.editCommunityMessage(id, ownerId, { text: normalized.text, isShayari: normalized.isShayari });
    if (!updated) return res.status(404).json({ error: 'Message not found or you do not own it' });
    const publicMessage = publicCommunityMessage(updated, null);
    const io = req.app.get('io');
    if (io) io.emit('community:update', publicMessage);
    return res.json(publicCommunityMessage(updated, ownerId));
  } catch (error) {
    console.error('[COMMUNITY] Could not edit message:', error);
    return res.status(500).json({ error: 'Message could not be edited. Please try again.' });
  }
}));

// DELETE /api/community/:id — owner-only deletion.
router.delete('/community/:id', writeLimiter, asyncRoute(async (req, res) => {
  const ownerId = communityRequesterId(req, res);
  if (!ownerId) return;
  const id = validCommunityMessageId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid message ID' });

  try {
    const deleted = supabaseCommunity.enabled ? await supabaseCommunity.deleteMessage(id, ownerId) : db.deleteCommunityMessage(id, ownerId);
    if (!deleted) return res.status(404).json({ error: 'Message not found or you do not own it' });
    const io = req.app.get('io');
    if (io) io.emit('community:delete', { id });
    return res.json({ success: true, id });
  } catch (error) {
    console.error('[COMMUNITY] Could not delete message:', error);
    return res.status(500).json({ error: 'Message could not be deleted. Please try again.' });
  }
}));

// POST /api/community/:id/like
router.post('/community/:id/like', writeLimiter, asyncRoute(async (req, res) => {
  const id = validCommunityMessageId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid message ID' });

  try {
    const updated = supabaseCommunity.enabled
      ? await supabaseCommunity.likeMessage(id)
      : db.likeCommunityMessage(id);
    if (!updated) return res.status(404).json({ error: 'Message not found' });

    const publicMessage = publicCommunityMessage(updated, null);
    if (req.app.get('io')) req.app.get('io').emit('community:like', publicMessage);
    const requesterId = validClientId(req.headers['x-user-id']) ? String(req.headers['x-user-id']) : null;
    return res.json(publicCommunityMessage(updated, requesterId));
  } catch (error) {
    console.error('[COMMUNITY] Could not like message:', error);
    return res.status(503).json({ error: 'Community is temporarily unavailable. Please try again.' });
  }
}));

// Personal music library — every playlist is scoped to the requesting client ID.
function playlistUserId(req, res) {
  const userId = String(req.headers['x-user-id'] || '').trim();
  if (!validClientId(userId)) {
    res.status(400).json({ error: 'A valid client ID is required' });
    return null;
  }
  return userId;
}

function validPlaylistId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get('/playlists', asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  res.setHeader('Cache-Control', 'private, no-store');
  res.json((await db.getPlaylists(userId)));
}));

router.post('/playlists', writeLimiter, asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 50) {
    return res.status(400).json({ error: 'Playlist name must be between 1 and 50 characters' });
  }
  const playlists = (await db.getPlaylists(userId));
  if (playlists.length >= 30) return res.status(409).json({ error: 'You can create up to 30 playlists' });
  if (playlists.some(item => item.name.toLowerCase() === name.toLowerCase())) {
    return res.status(409).json({ error: 'A playlist with this name already exists' });
  }
  try {
    const playlist = (await db.createPlaylist(userId, name));
    if (!playlist) return res.status(409).json({ error: 'Playlist name is already in use' });
    res.status(201).json(playlist);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error.message || '')) {
      return res.status(409).json({ error: 'A playlist with this name already exists' });
    }
    console.error('[PLAYLISTS] Create failed:', error);
    res.status(500).json({ error: 'Could not create playlist' });
  }
}));

router.get('/playlists/:id', asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const playlistId = validPlaylistId(req.params.id);
  if (!playlistId) return res.status(400).json({ error: 'Invalid playlist ID' });
  const playlist = (await db.getPlaylist(userId, playlistId));
  if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(playlist);
}));

router.patch('/playlists/:id', writeLimiter, asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const playlistId = validPlaylistId(req.params.id);
  if (!playlistId) return res.status(400).json({ error: 'Invalid playlist ID' });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 50) {
    return res.status(400).json({ error: 'Playlist name must be between 1 and 50 characters' });
  }
  if ((await db.getPlaylists(userId)).some(item =>
    item.id !== playlistId && item.name.toLowerCase() === name.toLowerCase()
  )) return res.status(409).json({ error: 'A playlist with this name already exists' });
  try {
    const playlist = (await db.renamePlaylist(userId, playlistId, name));
    if (!playlist) {
      const exists = (await db.getPlaylist(userId, playlistId));
      return res.status(exists ? 409 : 404).json({
        error: exists ? 'A playlist with this name already exists' : 'Playlist not found'
      });
    }
    res.json(playlist);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error.message || '')) {
      return res.status(409).json({ error: 'A playlist with this name already exists' });
    }
    console.error('[PLAYLISTS] Rename failed:', error);
    res.status(500).json({ error: 'Could not rename playlist' });
  }
}));

router.delete('/playlists/:id', writeLimiter, asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const playlistId = validPlaylistId(req.params.id);
  if (!playlistId) return res.status(400).json({ error: 'Invalid playlist ID' });
  if (!(await db.deletePlaylist(userId, playlistId))) {
    return res.status(404).json({ error: 'Playlist not found' });
  }
  res.json({ success: true });
}));

router.post('/playlists/:id/songs', writeLimiter, asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const playlistId = validPlaylistId(req.params.id);
  const songId = validPlaylistId(req.body?.songId);
  if (!playlistId || !songId) {
    return res.status(400).json({ error: 'Valid playlist and song IDs are required' });
  }
  if (!(await db.getPlaylist(userId, playlistId))) return res.status(404).json({ error: 'Playlist not found' });
  if (!db.getSongById(songId)) return res.status(404).json({ error: 'Song not found in the MEHFIL library' });
  const result = (await db.addSongToPlaylist(userId, playlistId, songId));
  if (!result) return res.status(404).json({ error: 'Playlist or song not found' });
  res.status(result.added ? 201 : 200).json({ success: true, added: result.added });
}));

router.delete('/playlists/:id/songs/:songId', writeLimiter, asyncRoute(async (req, res) => {
  const userId = playlistUserId(req, res);
  if (!userId) return;
  const playlistId = validPlaylistId(req.params.id);
  const songId = validPlaylistId(req.params.songId);
  if (!playlistId || !songId) {
    return res.status(400).json({ error: 'Valid playlist and song IDs are required' });
  }
  if (!(await db.removeSongFromPlaylist(userId, playlistId, songId))) {
    return res.status(404).json({ error: 'Playlist song not found' });
  }
  res.json({ success: true });
}));

// GET /api/favorites
router.get('/favorites', asyncRoute(async (req, res) => {
  const userId = String(req.headers['x-user-id'] || '');
  if (!validClientId(userId)) return res.status(400).json({ error: 'A valid client ID is required' });
  res.json((await db.getFavorites(userId)));
}));

// POST /api/favorites
router.post('/favorites', writeLimiter, asyncRoute(async (req, res) => {
  const userId = String(req.headers['x-user-id'] || '');
  const { songId } = req.body || {};
  if (!validClientId(userId)) return res.status(400).json({ error: 'A valid client ID is required' });
  if (!Number.isInteger(Number(songId)) || Number(songId) < 1) return res.status(400).json({ error: 'A valid songId is required' });

  const result = (await db.toggleFavorite(userId, songId));
  res.json(result);
}));

module.exports = router;

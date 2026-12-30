const presenceService = require('../services/presenceService');
const radioService = require('../services/radioService');
const db = require('../db/database');
const communityService = require('../services/communityService');
const supabaseCommunity = require('../services/communityStorage');
const { attachRooms } = require('./rooms');

let presenceBroadcastTimer = null;
const socketEventWindows = new Map();

function allowSocketEvent(socket, eventName, max = 8, windowMs = 10000) {
  const now = Date.now();
  const key = socket.id + ':' + eventName;
  let bucket = socketEventWindows.get(key);
  if (!bucket || now - bucket.startedAt >= windowMs) {
    bucket = { startedAt: now, count: 0 };
    socketEventWindows.set(key, bucket);
  }
  bucket.count++;
  return bucket.count <= max;
}

function schedulePresenceBroadcast(io) {
  if (presenceBroadcastTimer) return;
  presenceBroadcastTimer = setTimeout(async () => {
    presenceBroadcastTimer = null;
    try {
      io.emit('presence:update', await presenceService.getStats());
    } catch (error) {
      console.error('[PRESENCE] Broadcast failed:', error.code || error.name);
    }
  }, 300);
}

function setupSockets(io) {
  io.on('connection', socket => {
    attachRooms(io, socket);
    const initialMood = socket.handshake.query.mood || 'love';
    const clientKey = socket.handshake.auth?.userId || socket.handshake.query.userId || socket.id;
    const clientReady = presenceService.addClient(socket.id, initialMood, clientKey);
    const getActiveClient = async () => {
      await clientReady;
      return presenceService.getClient(socket.id);
    };

    clientReady.then(async client => {
      socket.emit('presence:welcome', {
        user: client,
        stats: await presenceService.getStats(),
        radio: radioService.getCurrentState()
      });
      schedulePresenceBroadcast(io);
    }).catch(error => {
      console.error('[PRESENCE] Socket initialization failed:', error.code || error.name);
      socket.disconnect(true);
    });

    socket.on('mood:change', async newMood => {
      try {
        await clientReady;
        const updated = await presenceService.updateClientMood(socket.id, newMood);
        if (updated) schedulePresenceBroadcast(io);
      } catch (error) {
        console.error('[PRESENCE] Mood update failed:', error.code || error.name);
      }
    });

    socket.on('community:message', async (data = {}) => {
      if (!allowSocketEvent(socket, 'community:message', 5)) return;
      if (!data || typeof data !== 'object') return;
      try {
        const activeClient = await getActiveClient();
        const message = communityService.normalizeCommunityMessage(data, {
          userName: activeClient?.nickname || 'Musafir',
          userAvatar: activeClient?.avatar || '🎶',
          mood: activeClient?.mood || 'love'
        });
        if (!message) return;
        const ownerId = String(socket.handshake.auth?.userId || '').trim();
        if (!/^[a-zA-Z0-9_-]{6,100}$/.test(ownerId)) return;
        const newMsg = supabaseCommunity.enabled
          ? await supabaseCommunity.addMessage({ ...message, ownerId })
          : db.addCommunityMessage({ ...message, ownerId });
        if (newMsg) {
          const { ownerId: privateOwnerId, ...publicMessage } = newMsg;
          io.emit('community:message', publicMessage);
        }
      } catch (error) {
        console.error('[COMMUNITY] Socket message could not be saved:', error.code || error.name);
      }
    });

    socket.on('community:reaction', async reaction => {
      if (!allowSocketEvent(socket, 'community:reaction', 12)) return;
      if (!reaction || typeof reaction !== 'object') return;
      try {
        const client = await getActiveClient();
        const allowedReactions = new Set(['❤️', '☕', '🎶', '🌧️', '🥀', '🔥']);
        const value = allowedReactions.has(reaction.type) ? reaction.type : '❤️';
        io.emit('community:reaction', {
          reaction: value,
          user: client?.nickname || 'Dost',
          timestamp: Date.now()
        });
      } catch (error) {
        console.error('[PRESENCE] Reaction identity lookup failed:', error.code || error.name);
      }
    });

    socket.on('request:new', async (data = {}) => {
      if (!allowSocketEvent(socket, 'request:new', 3, 60000)) return;
      if (!data || typeof data !== 'object') return;
      try {
        const client = await getActiveClient();
        const songTitle = typeof data.songTitle === 'string' ? data.songTitle.trim().slice(0, 160) : '';
        if (!songTitle) return;
        const newRequest = await db.addRequest({
          songTitle,
          artist: String(data.artist || '').slice(0, 100),
          mood: data.mood || client?.mood || 'love',
          requesterName: String(data.requesterName || client?.nickname || 'Mehfil Dost').slice(0, 60),
          dedication: String(data.dedication || '').slice(0, 500)
        });
        io.emit('request:new', newRequest);
      } catch {
        socket.emit('request:error', 'Request storage is unavailable.');
      }
    });

    socket.on('request:vote', async requestId => {
      if (!allowSocketEvent(socket, 'request:vote', 10)) return;
      try {
        const updated = await db.voteRequest(requestId);
        if (updated) io.emit('request:vote', updated);
      } catch {
        socket.emit('request:error', 'Request storage is unavailable.');
      }
    });

    socket.on('radio:sync', callback => {
      if (typeof callback === 'function') callback(radioService.getCurrentState());
    });

    socket.on('disconnect', () => {
      for (const key of socketEventWindows.keys()) {
        if (key.startsWith(socket.id + ':')) socketEventWindows.delete(key);
      }
      presenceService.removeClient(socket.id).then(() => schedulePresenceBroadcast(io)).catch(error => {
        console.error('[PRESENCE] Disconnect cleanup failed:', error.code || error.name);
      });
    });
  });
}

module.exports = setupSockets;

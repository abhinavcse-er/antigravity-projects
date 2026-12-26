'use strict';
const crypto = require('crypto');
const db = require('../db/database');
const storage = require('../services/communityStorage');

// Active rooms live on one Socket.IO server. Playback uses a server clock.
function createRoomManager({ getSong = id => db.getSongById(id), defaultSong = () => db.getSongs({ limit: 1 })[0],
  store = storage, now = Date.now } = {}) {
  const rooms = new Map(), membership = new Map(), attempts = new Map();
  const findSong = id => Number.isSafeInteger(Number(id)) && Number(id) > 0 ? getSong(Number(id)) : null;
  const duration = song => Math.max(1, Number(song?.duration) || 240);
  function position(room) {
    return Math.min(duration(room.song), Math.max(0, room.position + (room.playing ? (now() - room.anchor) / 1000 : 0)));
  }
  function snapshot(room) {
    const elapsed = position(room);
    if (elapsed >= duration(room.song) && room.playing) {
      room.position = elapsed; room.playing = false; room.anchor = now();
    }
    const s = room.song;
    const song = { id: s.id, title: s.title, artist: s.artist, mood: s.mood, duration: s.duration,
      youtubeId: s.youtubeId, backupId: s.backupId, cover: s.cover, album: s.album };
    return { code: room.code, hostId: room.hostId, members: room.members.size, song,
      playing: room.playing, position: elapsed, serverTime: now() };
  }
  function leave(socket) {
    const code = membership.get(socket.id), room = rooms.get(code);
    if (!room) return;
    membership.delete(socket.id); room.members.delete(socket.id); socket.leave('room:' + code);
    if (room.hostId === socket.id) room.hostId = room.members.values().next().value || null;
    room.touched = now();
    socket.to('room:' + code).emit('room:state', snapshot(room));
  }
  function attach(io, socket) {
    let lastCreate = -Infinity, chatTimes = [], controlTimes = [];
    const object = value => value && typeof value === 'object' ? value : {};
    const publish = room => io.to('room:' + room.code).emit('room:state', snapshot(room));
    const reply = (ack, value) => { if (typeof ack === 'function') ack(value); };
    function allowEntry() {
      const ip = socket.handshake?.address || socket.id;
      const time = now();
      for (const [key, value] of attempts) if (time - value.start >= 60000) attempts.delete(key);
      const bucket = attempts.get(ip) || { start: time, count: 0 };
      attempts.set(ip, bucket);
      return ++bucket.count <= 30;
    }
    async function enter(room, ack) {
      if (room.members.size >= 50 && !room.members.has(socket.id)) return reply(ack, { error: 'Room is full' });
      if (membership.get(socket.id) !== room.code) leave(socket);
      await socket.join('room:' + room.code);
      room.members.add(socket.id); membership.set(socket.id, room.code);
      if (!room.hostId) room.hostId = socket.id;
      room.touched = now();
      reply(ack, { state: snapshot(room) }); publish(room);
      try {
        const messages = store.enabled ? await store.getRoomMessages(room.code) : room.messages;
        if (membership.get(socket.id) === room.code) socket.emit('room:history', messages);
      } catch { socket.emit('room:notice', 'Room chat history is temporarily unavailable.'); }
    }
    socket.on('room:create', async (data = {}, ack) => {
      data = object(data);
      if (!allowEntry()) return reply(ack, { error: 'Too many room attempts. Try again later.' });
      if (now() - lastCreate < 3000 || rooms.size >= 1000) return reply(ack, { error: 'Please try again shortly' });
      lastCreate = now();
      const song = data.songId ? findSong(data.songId) : defaultSong();
      if (!song) return reply(ack, { error: 'Choose an available track first' });
      let code;
      do { code = crypto.randomBytes(4).toString('hex').toUpperCase(); } while (rooms.has(code));
      const room = { code, song, hostId: null, members: new Set(), messages: [], position: 0,
        playing: true, anchor: now(), touched: now() };
      rooms.set(code, room); await enter(room, ack);
    });
    socket.on('room:join', async (data = {}, ack) => {
      data = object(data);
      if (!allowEntry()) return reply(ack, { error: 'Too many room attempts. Try again later.' });
      const code = String(data.code || '').trim().toUpperCase();
      const room = /^[A-F0-9]{8}$/.test(code) && rooms.get(code);
      if (!room || (!room.members.size && now() - room.touched > 300000)) return reply(ack, { error: 'Room not found or expired' });
      await enter(room, ack);
    });
    socket.on('room:control', (data = {}, ack) => {
      data = object(data);
      const room = rooms.get(membership.get(socket.id));
      if (!room || room.hostId !== socket.id) return reply(ack, { error: 'Only the room host can control playback' });
      controlTimes = controlTimes.filter(t => now() - t < 10000);
      if (controlTimes.length >= 12) return reply(ack, { error: 'Please slow down' });
      controlTimes.push(now());
      if (data.songId != null) {
        const song = findSong(data.songId);
        if (!song) return reply(ack, { error: 'Unknown track' });
        room.song = song; room.position = 0; room.playing = true;
      } else {
        let nextPosition = position(room);
        if (data.position != null) {
          const p = Number(data.position);
          if (!Number.isFinite(p)) return reply(ack, { error: 'Invalid position' });
          nextPosition = Math.max(0, Math.min(duration(room.song), p));
        }
        room.position = nextPosition;
        if (typeof data.playing === 'boolean') room.playing = data.playing;
      }
      room.anchor = now(); room.touched = now(); publish(room); reply(ack, { ok: true });
    });
    socket.on('room:message', async (data = {}, ack) => {
      data = object(data);
      const room = rooms.get(membership.get(socket.id));
      const clean = value => (typeof value === 'string' ? value : '').toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      const text = Array.from(clean(data.text)).slice(0, 1000).join('');
      const name = Array.from(clean(data.name)).slice(0, 32).join('') || 'Musafir';
      if (!room || !text) return reply(ack, { error: 'Join a room and enter a message' });
      chatTimes = chatTimes.filter(t => now() - t < 10000);
      if (chatTimes.length >= 5) return reply(ack, { error: 'Please slow down' });
      chatTimes.push(now());
      const message = { id: crypto.randomUUID(), room_code: room.code, user_name: name, text, created_at: now() };
      try {
        const saved = store.enabled ? await store.addRoomMessage(message) : message;
        if (!saved) throw new Error('Empty response');
        if (!store.enabled) { room.messages.push(saved); room.messages = room.messages.slice(-100); }
        io.to('room:' + room.code).emit('room:message', saved);
        reply(ack, { ok: true });
      } catch { reply(ack, { error: 'Chat storage is unavailable. Please try again.' }); }
    });
    socket.on('room:leave', () => leave(socket));
    socket.on('disconnecting', () => leave(socket));
  }
  function tick(io) {
    for (const [code, room] of rooms) {
      if (!room.members.size && now() - room.touched > 300000) { rooms.delete(code); continue; }
      if (room.members.size) io.to('room:' + code).emit('room:state', snapshot(room));
    }
  }
  return { attach, tick };
}

const manager = createRoomManager();
let timer;
function attachRooms(io, socket) {
  manager.attach(io, socket);
  if (!timer) { timer = setInterval(() => manager.tick(io), 5000); timer.unref(); }
}
module.exports = { attachRooms, createRoomManager };

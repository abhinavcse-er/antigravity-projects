const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRoomManager } = require('../server/sockets/rooms');
const http = require('node:http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');

test('rooms synchronize playback, isolate chat and transfer host on leave', async () => {
  let time = 100000;
  const song = { id: 1, title: 'Test track', artist: 'Test artist', duration: 120 };
  const other = { ...song, id: 2 };
  const saved = [];
  const store = { enabled: true, getRoomMessages: async code => saved.filter(m => m.room_code === code),
    addRoomMessage: async message => { saved.push(message); return message; } };
  const manager = createRoomManager({ now: () => time, getSong: id => ({ 1: song, 2: other })[id],
    defaultSong: () => song, store });
  const broadcasts = [];
  const io = { to: room => ({ emit: (event, data) => broadcasts.push({ room, event, data }) }) };
  function client(id) {
    const handlers = {}, received = [];
    const socket = { id, on: (event, fn) => { handlers[event] = fn; },
      join: async () => {}, leave: () => {}, emit: (event, data) => received.push({ event, data }),
      to: room => ({ emit: (event, data) => broadcasts.push({ room, event, data }) }) };
    manager.attach(io, socket);
    return { received, send: (event, data) => new Promise(resolve => handlers['room:' + event](data, resolve)),
      disconnect: () => handlers.disconnecting() };
  }
  const host = client('host'), guest = client('guest'), outsider = client('outsider');
  const { state } = await host.send('create', { songId: 1 });
  assert.match(state.code, /^[A-F0-9]{8}$/);
  assert.equal((await guest.send('join', { code: state.code })).state.members, 2);
  assert.match((await outsider.send('join', { code: 'INVALID' })).error, /not found/);
  assert.match((await guest.send('control', { playing: false })).error, /host/);
  time += 15000;
  await host.send('control', { playing: false });
  let last = broadcasts.at(-1).data;
  assert.equal(last.position, 15); assert.equal(last.playing, false);
  await host.send('control', { songId: 2 });
  assert.equal(broadcasts.at(-1).data.song.id, 2);
  await guest.send('message', { name: 'Guest', text: 'Hello' });
  assert.equal(saved.length, 1);
  assert.equal(broadcasts.at(-1).room, 'room:' + state.code);
  assert.match((await outsider.send('message', { text: 'No access' })).error, /Join/);
  host.disconnect();
  assert.equal(broadcasts.at(-1).data.hostId, 'guest');
  assert.equal((await guest.send('control', { playing: true })).ok, true);
});

test('two Socket.IO clients join, receive shared playback and exchange room chat', async () => {
  const song = { id: 1, title: 'Test track', artist: 'Test artist', duration: 120 };
  const manager = createRoomManager({ getSong: id => id === 1 ? song : null, defaultSong: () => song,
    store: { enabled: false } });
  const server = http.createServer();
  const io = new Server(server);
  io.on('connection', socket => manager.attach(io, socket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const a = connect(url, { forceNew: true }), b = connect(url, { forceNew: true });
  const wait = socket => new Promise((resolve, reject) => {
    socket.once('connect', resolve); socket.once('connect_error', reject);
  });
  const send = (socket, event, data) => new Promise((resolve, reject) => {
    socket.timeout(3000).emit('room:' + event, data, (error, result) => error ? reject(error) : resolve(result));
  });
  try {
    await Promise.all([wait(a), wait(b)]);
    const { state } = await send(a, 'create', { songId: 1 });
    const joined = await send(b, 'join', { code: state.code });
    assert.equal(joined.state.members, 2);
    const nextState = new Promise(resolve => b.once('room:state', resolve));
    await send(a, 'control', { playing: false, position: 30 });
    const received = await nextState;
    assert.equal(received.playing, false); assert.equal(received.position, 30);
    const chat = new Promise(resolve => b.once('room:message', resolve));
    await send(a, 'message', { name: 'Host', text: 'Hello room' });
    assert.equal((await chat).text, 'Hello room');
    assert.match((await send(b, 'control', { playing: true })).error, /host/);
  } finally {
    a.disconnect(); b.disconnect();
    await new Promise(resolve => io.close(resolve));
  }
});

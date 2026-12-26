(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let room = null, socketId = null, catalogLoaded = false;
  let entering = false;
  const messages = new Map();
  window.isMehfilRoomActive = () => Boolean(room);
  const status = text => { $('roomStatus').textContent = text; };
  const request = (event, data) => MehfilSocket.roomRequest(event, data);
  function connectionStatus(connected) {
    const badge = $('roomConnection');
    badge.classList.toggle('connected', connected);
    badge.querySelector('b').textContent = connected ? 'Live connection ready' : 'Connecting to live radio';
  }
  connectionStatus(MehfilSocket.isConnected());
  window.addEventListener('mehfil:connection', event => connectionStatus(event.detail));
  function renderMessages() {
    const stream = $('roomMessages');
    stream.replaceChildren();
    for (const message of [...messages.values()].sort((a, b) => a.created_at - b.created_at)) {
      const p = document.createElement('p');
      const name = document.createElement('strong');
      name.textContent = message.user_name + ': ';
      p.append(name, document.createTextNode(message.text));
      stream.append(p);
    }
    stream.scrollTop = stream.scrollHeight;
  }
  function addMessage(message) {
    if (message && message.room_code === room?.code) messages.set(message.id, message);
  }
  async function loadCatalog() {
    if (catalogLoaded) return;
    try {
      const songs = await MehfilAPI.getSongs({ limit: 500 });
      if (!Array.isArray(songs)) return;
      $('roomSong').replaceChildren();
      for (const song of songs) {
        const option = document.createElement('option');
        option.value = song.id; option.textContent = song.title + ' · ' + song.artist;
        $('roomSong').append(option);
      }
      catalogLoaded = true;
    } catch { status('Could not load the track list.'); }
  }
  function applyState(state, id) {
    if (!state?.code || (room && room.code !== state.code)) return;
    room = state; socketId = id || socketId;
    const host = room.hostId === socketId;
    $('roomLobby').hidden = true; $('roomActive').hidden = false;
    $('roomHostControls').hidden = !host;
    $('roomInfo').textContent = 'Room ' + room.code + ' · ' + room.members + ' listening' + (host ? ' · You are host' : '');
    $('roomTrack').textContent = room.song.title + ' · ' + room.song.artist + (room.playing ? ' · Playing' : ' · Paused');
    $('roomSeek').max = room.song.duration || 240;
    if (document.activeElement !== $('roomSeek')) $('roomSeek').value = Math.floor(room.position);
    if (host) loadCatalog();
    window.applyMehfilRoomPlayback?.(room);
  }
  window.onMehfilRoomEvent = (type, payload, id) => {
    if (type === 'state') {
      if (room && room.code === payload?.code) applyState(payload, id);
    } else if (type === 'history') {
      if (Array.isArray(payload)) payload.forEach(addMessage);
      renderMessages();
    } else if (type === 'message') {
      addMessage(payload); renderMessages();
    } else if (type === 'notice') status(payload);
  };
  async function enter(event, data) {
    if (entering) return;
    entering = true;
    $('roomCreate').disabled = true;
    $('roomJoinForm').querySelector('button').disabled = true;
    try {
      status(MehfilSocket.isConnected() ? 'Opening room…' : 'Connecting to live radio. This may take a moment…');
      const result = await request(event, data);
      messages.clear(); renderMessages(); room = null;
      applyState(result.state, result.state.hostId === undefined ? null : MehfilSocket.getSocketId());
      status('Share the room code with your listeners.');
    } catch (error) { status(error.message); }
    finally {
      entering = false;
      $('roomCreate').disabled = false;
      $('roomJoinForm').querySelector('button').disabled = false;
    }
  }
  $('roomCreate').onclick = () => enter('create', { songId: MehfilAudioPlayer.getCurrentSong()?.id });
  $('roomJoinForm').onsubmit = event => {
    event.preventDefault();
    const code = $('roomCode').value.trim().toUpperCase();
    if (!/^[A-F0-9]{8}$/.test(code)) { status('Enter the 8-character room code.'); return; }
    enter('join', { code });
  };
  $('roomCode').addEventListener('input', event => { event.target.value = event.target.value.toUpperCase(); });
  $('roomCopy').onclick = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      status('Room code copied.');
    } catch { status('Share this room code: ' + room.code); }
  };
  $('roomLeave').onclick = () => {
    MehfilSocket.roomLeave(); room = null; socketId = null; messages.clear(); renderMessages();
    $('roomLobby').hidden = false; $('roomActive').hidden = true;
    MehfilAudioPlayer.pause(); status('You left the room.');
  };
  $('roomAudio').onclick = () => { if (room) window.applyMehfilRoomPlayback?.(room); };
  async function control(data) {
    try { await request('control', data); status(''); } catch (error) { status(error.message); }
  }
  $('roomPlay').onclick = () => control({ playing: true, ...(room?.position >= room?.song.duration ? { position: 0 } : {}) });
  $('roomPause').onclick = () => control({ playing: false });
  $('roomSeek').onchange = () => control({ position: Number($('roomSeek').value) });
  $('roomChange').onclick = () => control({ songId: Number($('roomSong').value) });
  $('roomChatForm').onsubmit = async event => {
    event.preventDefault();
    const text = $('roomText').value.trim();
    if (!text) return;
    try {
      await request('message', { text, name: $('communityUserNameInput').value || 'Musafir' });
      $('roomText').value = ''; status('');
    } catch (error) { status(error.message); }
  };
  window.onMehfilRoomReconnect = async () => {
    if (!room) return;
    try {
      const result = await request('join', { code: room.code });
      applyState(result.state, MehfilSocket.getSocketId()); status('Room reconnected.');
    } catch (error) { status(error.message); }
  };
  window.onMehfilRoomDisconnect = () => {
    if (!room) return;
    MehfilAudioPlayer.pause();
    status('Disconnected. Reconnecting to your room…');
  };
})();

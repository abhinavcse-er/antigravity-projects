(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const icon = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name); svg.append(use); return svg;
  };
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  let songs = [], workspace = { favorites: [], playlists: [] }, view = 'overview', mood = 'all', selected = null;
  let submitAction = null, toastTimer;
  const colors = [
    ['#8a476c','#3b285b'], ['#ad654d','#563655'], ['#4b638a','#43305e'],
    ['#487a76','#344262'], ['#ac5775','#623a65'], ['#7655a4','#384a79']
  ];
  const moods = ['all','love','dard','sukoon','safar','happy','late-night'];
  const label = value => value === 'all' ? 'All moods' : value.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  async function api(path, method = 'GET', body) {
    const response = await fetch(path, { method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  const studio = (path, method, body) => api('/api/studio' + path, method, body);
  function toast(message) {
    $('toast').textContent = message; $('toast').classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3200);
  }
  function modal(title, build, action, actionText = 'Save') {
    $('dialogTitle').textContent = title; $('dialogBody').replaceChildren();
    $('dialogActions').replaceChildren(); $('dialogError').textContent = '';
    build($('dialogBody')); submitAction = action;
    if (action) { const button = el('button', actionText, 'primary'); button.type = 'submit'; $('dialogActions').append(button); }
    $('dialog').showModal();
  }
  function input(parent, placeholder, type = 'text') {
    const field = el('input'); field.type = type; field.placeholder = placeholder; field.required = true;
    parent.append(field); return field;
  }
  $('close').onclick = () => $('dialog').close();
  $('dialogForm').onsubmit = async event => {
    event.preventDefault();
    const button = $('dialogActions').querySelector('button'); if (button) button.disabled = true;
    try { if (submitAction) await submitAction(); $('dialog').close(); }
    catch (error) { $('dialogError').textContent = error.message; }
    finally { if (button) button.disabled = false; }
  };
  function update(data) { workspace = data; render(); }
  function createPlaylist() {
    let field;
    modal('New playlist', body => {
      body.append(el('p', 'Give your collection a name.'));
      field = input(body, 'Playlist name'); field.maxLength = 50;
    }, async () => {
      update(await studio('/playlists', 'POST', { name: field.value })); toast('Playlist created');
    }, 'Create playlist');
  }
  function addToPlaylist(song) {
    if (!workspace.playlists.length) { toast('Create a playlist first'); createPlaylist(); return; }
    let select;
    modal('Add to playlist', body => {
      body.append(el('p', song.title)); select = el('select');
      workspace.playlists.forEach(p => { const option = el('option', p.name); option.value = p.id; select.append(option); });
      body.append(select);
    }, async () => {
      update(await studio('/playlists/' + encodeURIComponent(select.value) + '/tracks', 'POST', { songId: song.id }));
      toast('Track added to playlist');
    }, 'Add track');
  }
  function access() {
    const key = sessionStorage.getItem('mehfil_studio_recovery');
    let field;
    modal('Workspace access', body => {
      body.append(el('p', 'Use your recovery key to open this workspace on another device. Keep the key private.'));
      if (key) {
        const keyField = el('input'); keyField.value = key; keyField.readOnly = true;
        keyField.setAttribute('aria-label', 'Your recovery key'); body.append(keyField);
        body.append(el('p', 'Copy and save this key before leaving this browser tab.'));
      } else {
        body.append(el('p', 'The current workspace key is no longer in this tab. You can recover a workspace using a saved key.'));
      }
      field = input(body, 'Enter a saved recovery key', 'password');
    }, async () => {
      const data = await studio('/recover', 'POST', { recoveryKey: field.value.trim() });
      sessionStorage.setItem('mehfil_studio_recovery', field.value.trim()); update(data); toast('Workspace restored');
    }, 'Recover workspace');
  }
  $('access').onclick = access;
  document.querySelectorAll('[data-access]').forEach(button => button.onclick = access);
  function navigate(next) {
    view = next; selected = null; mood = 'all'; $('search').value = ''; render();
    if (next !== 'overview') document.querySelector('.collection').scrollIntoView({ behavior: 'smooth', block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  document.querySelectorAll('[data-view]').forEach(button => button.onclick = () => navigate(button.dataset.view));
  $('browse').onclick = () => navigate('library');
  $('create').onclick = createPlaylist;
  $('search').oninput = () => renderCards();
  function renderMoods() {
    $('moods').replaceChildren();
    moods.forEach(m => {
      const button = el('button', label(m), 'chip' + (m === mood ? ' active' : ''));
      button.setAttribute('aria-pressed', String(m === mood));
      button.onclick = () => { mood = m; renderMoods(); renderCards(); };
      $('moods').append(button);
    });
  }
  function actionButton(name, text, callback, cls = '') {
    const button = el('button', null, cls); button.type = 'button'; button.append(icon(name));
    if (text) button.append(document.createTextNode(text));
    else button.setAttribute('aria-label', name === 'heart' ? 'Toggle favorite' : 'Add to playlist');
    button.onclick = async () => { try { await callback(); } catch (error) { toast(error.message); } };
    return button;
  }
  function trackCard(song) {
    const card = el('article', null, 'track'), cover = el('div', null, 'cover');
    const color = colors[Math.abs(Number(song.id)) % colors.length];
    cover.style.setProperty('--c1', color[0]); cover.style.setProperty('--c2', color[1]);
    cover.append(el('span', label(song.mood || 'all'), 'cover-tag'));
    const info = el('div', null, 'track-info'), actions = el('div', null, 'track-actions');
    const play = el('a'); play.href = 'index.html?song=' + encodeURIComponent(song.id);
    play.append(icon('play'), document.createTextNode('Player'));
    const saved = workspace.favorites.includes(song.id);
    const heart = actionButton('heart', '', async () => {
      update(await studio('/favorites', 'POST', { songId: song.id })); toast(saved ? 'Removed from favorites' : 'Saved to favorites');
    }, saved ? 'saved' : '');
    heart.setAttribute('aria-pressed', String(saved));
    actions.append(play, heart, actionButton('plus', '', () => addToPlaylist(song), 'add'));
    if (selected) {
      const remove = el('button', 'Remove'); remove.type = 'button';
      remove.onclick = () => modal('Remove track?', body => body.append(el('p', 'Remove this track from the playlist?')), async () => {
        update(await studio('/playlists/' + encodeURIComponent(selected) + '/tracks/' + song.id, 'DELETE'));
        toast('Track removed');
      }, 'Remove');
      actions.append(remove);
    }
    info.append(el('h3', song.title), el('p', song.artist), actions); card.append(cover, info); return card;
  }
  function renderCards() {
    const cards = $('cards'); cards.replaceChildren();
    if (view === 'playlists' && !selected) {
      if (!workspace.playlists.length) { $('notice').textContent = 'No playlists yet. Create one to collect your tracks.'; return; }
      $('notice').textContent = '';
      workspace.playlists.forEach(p => {
        const card = el('article', null, 'playlist');
        const open = el('button', 'Open playlist');
        open.onclick = () => { selected = p.id; render(); };
        const remove = el('button', 'Delete');
        remove.onclick = () => modal('Delete playlist?', body => body.append(el('p', 'Delete “' + p.name + '”? This cannot be undone.')), async () => {
          update(await studio('/playlists/' + encodeURIComponent(p.id), 'DELETE')); toast('Playlist deleted');
        }, 'Delete');
        card.append(el('h3', p.name), el('p', p.songIds.length + ' tracks'), open, remove); cards.append(card);
      }); return;
    }
    let list = songs;
    if (view === 'favorites') list = list.filter(s => workspace.favorites.includes(s.id));
    if (selected) {
      const ids = workspace.playlists.find(p => p.id === selected)?.songIds || [];
      list = ids.map(id => songs.find(s => s.id === id)).filter(Boolean);
    }
    if (mood !== 'all') list = list.filter(s => s.mood === mood);
    const query = $('search').value.trim().toLowerCase();
    if (query) list = list.filter(s => (s.title + ' ' + s.artist).toLowerCase().includes(query));
    if (view === 'overview') list = list.slice(0, 6);
    $('notice').textContent = list.length ? '' : view === 'favorites' ? 'Save tracks from the library to see them here.' : 'No matching tracks.';
    list.forEach(song => cards.append(trackCard(song)));
  }
  function render() {
    const names = { overview: 'Overview', library: 'Music library', playlists: 'Playlists', favorites: 'Favorites' };
    document.querySelectorAll('.nav-item[data-view]').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
      if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    $('crumb').textContent = names[view]; $('hero').hidden = view !== 'overview'; $('metrics').hidden = view !== 'overview';
    $('trackCount').textContent = songs.length; $('playlistCount').textContent = workspace.playlists.length;
    $('favoriteCount').textContent = workspace.favorites.length;
    $('sectionLabel').textContent = view === 'overview' || view === 'library' ? 'CURATED CATALOG' : 'YOUR WORKSPACE';
    $('sectionTitle').textContent = selected ? workspace.playlists.find(p => p.id === selected)?.name || 'Playlist'
      : view === 'overview' ? 'Discover tracks' : names[view];
    $('create').hidden = view !== 'playlists';
    $('create').textContent = selected ? 'All playlists' : '＋ New playlist';
    $('create').onclick = selected ? () => { selected = null; render(); } : createPlaylist;
    $('filters').hidden = view === 'playlists'; renderMoods(); renderCards();
  }
  async function init() {
    try {
      const catalog = await api('/api/songs?limit=1000');
      songs = Array.isArray(catalog) ? catalog : [];
      let data;
      try { data = await studio('/workspace'); }
      catch { data = await studio('/workspaces', 'POST'); }
      if (data.recoveryKey) {
        sessionStorage.setItem('mehfil_studio_recovery', data.recoveryKey);
        toast('Workspace ready. Save your recovery key in Workspace access.');
      }
      update(data); $('connection').textContent = 'Studio online';
    } catch (error) {
      $('connection').textContent = 'Offline'; $('notice').textContent = 'Could not load the studio. Check the server and refresh.';
    }
  }
  init();
})();

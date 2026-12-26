'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createNeonLibrary } = require('../server/services/neonLibrary');
const { createNeonPool } = require('../server/services/neonPool');
async function main() {
  const url = process.env.NEON_DATABASE_URL;
  const library = createNeonLibrary(url, { getSongById: id => Number(id) === 1 ? { id: 1, title: 'Test' } : null });
  const pool = createNeonPool(url);
  const user = 'smoke_' + crypto.randomUUID();
  let request;
  try {
    await library.init();
    assert.equal(await library.health(), true);
    assert.deepEqual(await library.toggleFavorite(user, 1), { isFavorite: true });
    assert.equal((await library.getFavorites(user))[0].id, 1);
    await library.recordListening(user, 1, 'love');
    assert.equal((await library.getListeningHistory(user))[0].songId, 1);
    const playlist = await library.createPlaylist(user, 'Test');
    assert.ok(playlist);
    assert.equal(await library.createPlaylist(user, 'test'), null);
    assert.deepEqual(await library.addSongToPlaylist(user, playlist.id, 1), { added: true });
    assert.equal((await library.getPlaylist(user, playlist.id)).songs.length, 1);
    assert.ok(await library.renamePlaylist(user, playlist.id, 'Renamed'));
    assert.equal(await library.removeSongFromPlaylist(user, playlist.id, 1), true);
    assert.equal(await library.deletePlaylist(user, playlist.id), true);
    request = await library.addRequest({ songTitle: user, mood: 'love' });
    assert.equal((await library.voteRequest(request.id)).votes, 2);
  } finally {
    for (const table of ['app_playlists', 'app_favorites', 'app_history'])
      await pool.query('DELETE FROM ' + table + ' WHERE "userId" = $1', [user]);
    if (request) await pool.query('DELETE FROM app_requests WHERE id = $1 AND "songTitle" = $2', [request.id, user]);
    await Promise.all([library.close(), pool.end()]);
  }
}
main().then(() => console.log('Neon library CRUD passed')).catch(error => {
  console.error('Neon library test failed:', error.code || error.name); process.exitCode = 1;
});

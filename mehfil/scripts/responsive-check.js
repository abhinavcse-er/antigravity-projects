// Browser regression checks against an isolated local server.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mehfil-ui-'));
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DB_PATH: path.join(dir, 'test.db'), NEON_DATABASE_URL: '', DATABASE_URL: '',
      SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', COMMUNITY_STORAGE_PROVIDER: 'supabase',
      VERIFY_NEON_LIBRARY_ON_START: 'false', RENDER: 'false' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  server.stdout.on('data', data => { logs += data; });
  server.stderr.on('data', data => { logs += data; });
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error('Preview server exited: ' + logs);
      try { ready = (await fetch(url)).ok; } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert(ready, 'Preview server did not start: ' + logs);
    const socketBundle = await fetch(url + '/socket.io/socket.io.js');
    assert(socketBundle.ok && (await socketBundle.text()).includes('Socket.IO'), 'Socket.IO client bundle unavailable');
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
    for (const width of [320, 360, 390, 430, 600, 768, 900, 901, 1024, 1240, 1280, 1440]) {
      const context = await browser.newContext({
        viewport: { width, height: 844 }, ...(width <= 600 ? { isMobile: true, hasTouch: true } : {})
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const target = new URL(route.request().url());
        return target.origin === url ? route.continue() : route.abort();
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const layout = await page.evaluate(() => {
        const rect = selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        return { width: innerWidth, scroll: document.documentElement.scrollWidth,
          cover: rect('.album-cover'), meta: rect('.track-meta'), controls: rect('.player-controls'),
          center: rect('.center-content'), sidebar: rect('.right-sidebar'), card: rect('.player-card') };
      });
      assert.equal(layout.width, width, 'Viewport mismatch at ' + width);
      assert(layout.scroll <= width + 1, 'Horizontal page overflow at ' + width);
      assert(layout.cover.right <= layout.meta.left + 1 || layout.cover.bottom <= layout.meta.top + 1,
        'Artwork overlaps track details at ' + width);
      assert(layout.controls.right <= layout.card.right + 1 && layout.controls.left >= layout.card.left - 1,
        'Controls escape card at ' + width);
      if (width > 900) assert(layout.sidebar.left >= layout.center.right - 1, 'Sidebar wraps at ' + width);
      if (width === 390) {
        await page.locator('#menuButton').click();
        await page.locator('#radioModeMenu').waitFor({ state: 'visible' });
        await page.locator('#radioModeMenu').click();
        assert.equal(await page.locator('#radioModeMenu').getAttribute('aria-pressed'), 'true');
        await page.locator('#radioCardMode').click();
        assert.equal(await page.locator('#radioCardMode').getAttribute('aria-pressed'), 'false');
        await page.locator('.together-action').click();
        await page.locator('#roomPanel[open]').waitFor();
        await page.locator('#roomCreate').click();
        await page.locator('#roomActive').waitFor({ state: 'visible' });
        await page.locator('#roomText').fill('Responsive test');
        await page.locator('#roomChatForm button').click();
        await page.locator('#roomMessages').getByText('Responsive test').waitFor();
        await page.locator('#roomLeave').click();
        await page.locator('#roomLobby').waitFor({ state: 'visible' });
        await page.locator('#communityModal .modal-close-btn').click();
        await page.locator('.mood-button[data-mood="dard"]').click();
        await page.locator('#moodTitle').getByText('DARD', { exact: true }).waitFor();
      }
      assert.deepEqual(errors, [], 'Uncaught page errors at ' + width);
      await context.close();
      console.log('Responsive check passed:', width);
    }
    // Slow initial connections and blocked WebSockets are common on mobile networks.
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    let websocketAttempts = 0;
    await mobile.routeWebSocket('**/*', ws => { websocketAttempts++; ws.close(); });
    let delayed = false;
    await mobile.route('**/socket.io/**', async route => {
      const request = route.request();
      if (!delayed && request.method() === 'GET' && !new URL(request.url()).searchParams.has('sid')) {
        delayed = true;
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
      await route.continue();
    });
    const mobilePage = await mobile.newPage();
    await mobilePage.goto(url, { waitUntil: 'domcontentloaded' });
    await mobilePage.locator('.together-action').click();
    await mobilePage.locator('#roomCreate').click();
    await mobilePage.locator('#roomActive').waitFor({ state: 'visible', timeout: 30000 });
    assert(delayed, 'Slow polling connection was not exercised');
    // Allow an upgrade attempt to occur before checking the room remains usable.
    await mobilePage.waitForTimeout(6000);
    await mobilePage.locator('#roomText').fill('Mobile polling check');
    await mobilePage.locator('#roomChatForm button').click();
    await mobilePage.locator('#roomMessages').getByText('Mobile polling check').waitFor();
    assert.equal(websocketAttempts, 0, 'Mobile polling should not attempt a WebSocket upgrade');
    await mobilePage.locator('#roomLeave').click();
    await mobile.close();
    console.log('Slow mobile connection with WebSockets blocked passed');
  } finally {
    await browser?.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

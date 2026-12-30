const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const config = require('./config');
const apiRouter = require('./routes/api');
const setupSockets = require('./sockets/socketHandler');
const radioService = require('./services/radioService');
const communityStorage = require('./services/communityStorage');
const presenceService = require('./services/presenceService');
const db = require('./db/database');

const app = express();
// Trust the single reverse proxy in front of the Render service for client IP throttling.
app.set('trust proxy', 1);
const server = http.createServer(app);

// Socket.IO: websocket first, polling fallback remains available for restrictive networks.
const io = new Server(server, {
  cors: {
    origin: config.corsOrigin,
    methods: ['GET', 'POST']
  },
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    const allowed = !origin || config.corsOrigin === '*' ||
      (Array.isArray(config.corsOrigin) && config.corsOrigin.includes(origin));
    callback(null, allowed);
  },
  perMessageDeflate: false,
  maxHttpBufferSize: 1e6,
  pingInterval: 25000,
  pingTimeout: 20000
});

app.set('io', io);

app.use(cors({ origin: config.corsOrigin }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: true, limit: '32kb' }));

app.use('/api', apiRouter);

// Serve the app shell with revalidation; allow short-lived caching for static assets.
const clientPath = path.join(__dirname, '../client');
app.use(express.static(clientPath, {
  etag: true,
  lastModified: true,
  maxAge: '5m',
  setHeaders(res, filePath) {
    if (path.basename(filePath) === 'index.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=60');
    }
  }
}));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(clientPath, 'index.html'));
});

const PORT = config.port;
async function start() {
  await communityStorage.initialize?.();
  await db.initializeRemote();
  await presenceService.initialize();
  if (process.env.VERIFY_NEON_LIBRARY_ON_START === 'true') {
    if (!process.env.NEON_DATABASE_URL) throw new Error('Neon is required for verification');
    const { execFile } = require('node:child_process');
    const { promisify } = require('node:util');
    await promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/check-neon-library.js')], { timeout: 90000 });
    console.log('[NEON] Library CRUD verification passed.');
  }
  if (process.env.VERIFY_NEON_PRESENCE_ON_START === 'true') {
    if (!process.env.NEON_DATABASE_URL) throw new Error('Neon is required for presence verification');
    const { execFile } = require('node:child_process');
    const { promisify } = require('node:util');
    await promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/check-neon-presence.js')], { timeout: 30000 });
    console.log('[PRESENCE] Neon shared-presence smoke verification passed.');
  }
  setupSockets(io);
  radioService.init(io);
  server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    console.log(`MEHFIL backend listening on port ${PORT}`);
  });
}
start().catch(error => {
  console.error('[MEHFIL] Startup failed:', error.code || error.name);
  process.exit(1);
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  radioService.stop();
  const deadline = setTimeout(() => process.exit(1), 10000);
  deadline.unref();
  io.close(async () => {
    try { await Promise.all([communityStorage.close?.(), presenceService.close(), db.close()]); }
    catch { code = 1; }
    clearTimeout(deadline);
    process.exit(code);
  });
}
process.once('SIGTERM', () => shutdown());
process.once('SIGINT', () => shutdown());
process.once('uncaughtException', err => {
  console.error('[MEHFIL] Uncaught exception:', err.code || err.name);
  shutdown(1);
});
process.once('unhandledRejection', reason => {
  console.error('[MEHFIL] Unhandled rejection:', reason?.code || reason?.name || 'error');
  shutdown(1);
});

/**
 * server.js
 * -----------------------------------------------------------------------
 * Entry point. Sets up:
 *   - Express static file server for /public (landing, teacher, student pages)
 *   - A single GET /api/ice-servers endpoint so the frontend can fetch
 *     STUN/TURN config without hardcoding it in multiple JS files
 *   - The WebSocket signaling server (see websocket.js), attached to the
 *     same HTTP server so one `npm start` runs everything.
 * -----------------------------------------------------------------------
 */

const path = require('path');
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');

const { PORT, ICE_SERVERS } = require('./config');
const { attachWebSocketServer } = require('./websocket');
const roomManager = require('./roomManager');

const app = express();
const server = http.createServer(app);

// Trust the first proxy hop (nginx/Caddy/Render/Heroku etc.) so req.protocol
// and req.ip are correct behind a reverse proxy in production.
app.set('trust proxy', 1);

// A couple of low-risk default headers. Deliberately minimal for the MVP -
// no CSP/helmet dependency, since we don't want to fight the CDN Tailwind
// script tag or inline handlers used in the static pages.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
  next();
});

// Serve the static frontend (index.html, teacher.html, student.html, css/, js/)
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use(express.json());

// Frontend fetches this once on load so ICE server config (STUN/TURN)
// lives in exactly one place: server/config.js.
app.get('/api/ice-servers', (req, res) => {
  res.json({ iceServers: ICE_SERVERS });
});

// Small debug/health endpoint - lists active rooms without exposing
// connection internals. Handy while testing Part 1/2 locally.
app.get('/api/rooms', (req, res) => {
  res.json({ rooms: roomManager.listRooms() });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// WebSocket signaling server, sharing the same HTTP server/port.
const wss = new WebSocketServer({ server });
attachWebSocketServer(wss);

server.listen(PORT, () => {
  console.log(`Lepto Live Classroom server running at http://localhost:${PORT}`);
  console.log('WebSocket signaling available on the same port (ws://).');
});

// Graceful shutdown: tell every connected client the server is going down
// (so teachers/students see a clear message instead of a silent hang) and
// close sockets before exiting. Matters for zero-surprise redeploys.
function shutdown(signal) {
  console.log(`\n[server] received ${signal}, shutting down…`);
  for (const client of wss.clients) {
    try {
      client.send(JSON.stringify({ type: 'error', message: 'Server is restarting. Please rejoin shortly.', code: 'SERVER_SHUTDOWN' }));
      client.close(1001, 'Server shutting down');
    } catch (err) {
      // ignore - client may already be gone
    }
  }
  server.close(() => {
    console.log('[server] closed cleanly.');
    process.exit(0);
  });
  // Force-exit if something hangs (e.g. a stuck keep-alive connection).
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

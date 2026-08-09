/**
 * config.js
 * -----------------------------------------------------------------------
 * Central configuration for the server.
 *
 * ICE_SERVERS is intentionally kept separate from any WebRTC/signaling
 * logic so that adding a TURN server later (for students behind strict
 * NATs/firewalls) is a one-line change here, with no changes needed to
 * roomManager.js, websocket.js, or the frontend WebRTC code.
 *
 * The frontend fetches this list from GET /api/ice-servers so the same
 * config is shared by server and client without duplication.
 * -----------------------------------------------------------------------
 */

require('dotenv').config();

const PORT = process.env.PORT || 3000;

// Public STUN server for MVP. Add TURN servers here later, e.g.:
// { urls: 'turn:your-turn-server.com:3478', username: 'user', credential: 'pass' }
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

// Practical cap matching the "~20 students" mesh design target.
const MAX_STUDENTS_PER_ROOM = 20;

module.exports = {
  PORT,
  ICE_SERVERS,
  MAX_STUDENTS_PER_ROOM
};

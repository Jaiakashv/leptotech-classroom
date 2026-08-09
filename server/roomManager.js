/**
 * roomManager.js
 * -----------------------------------------------------------------------
 * In-memory room store for the MVP (no database).
 *
 * Shape of a room:
 * {
 *   roomId: "MERN-8F42K",
 *   teacherId: "conn-abc123" | null,
 *   teacherWs: WebSocket | null,
 *   students: Map<studentId, { ws, status, raisedHand, name }>,
 *   messages: [{ id, senderId, role, name, text, timestamp }],
 *   createdAt: Date
 * }
 *
 * `messages` is chat history for the CURRENT class only, kept purely in
 * memory. It is never written to disk and is wiped the instant the room
 * is deleted (class ends / teacher disconnects) - see deleteRoom().
 *
 * This module only manages room membership/state in memory. It knows
 * nothing about WebRTC or WebSocket message formats - that keeps it easy
 * to swap out (e.g. for Redis-backed rooms) later without touching
 * signaling logic.
 * -----------------------------------------------------------------------
 */

const { MAX_STUDENTS_PER_ROOM } = require('./config');

// roomId -> room object
const rooms = new Map();

const ROOM_ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I ambiguity
const MAX_CHAT_HISTORY = 200; // per room, per class - trimmed to keep memory bounded

/**
 * Generates a room ID like "MERN-8F42K".
 * Format: 4 letters, dash, 5 alphanumeric chars.
 */
function generateRoomId() {
  const prefixLetters = 'MERN'; // brand-flavored, fixed prefix keeps IDs recognizable
  let suffix = '';
  for (let i = 0; i < 5; i++) {
    suffix += ROOM_ID_CHARS[Math.floor(Math.random() * ROOM_ID_CHARS.length)];
  }
  const roomId = `${prefixLetters}-${suffix}`;
  // Extremely unlikely to collide, but guard anyway.
  return rooms.has(roomId) ? generateRoomId() : roomId;
}

function roomExists(roomId) {
  return rooms.has(roomId);
}

function getRoom(roomId) {
  return rooms.get(roomId) || null;
}

/**
 * Creates a new room with the given teacher connection.
 * Returns the created room, or null if the room already exists.
 */
function createRoom(roomId, teacherId, teacherWs) {
  if (rooms.has(roomId)) return null;
  const room = {
    roomId,
    teacherId,
    teacherWs,
    students: new Map(),
    messages: [],
    createdAt: new Date()
  };
  rooms.set(roomId, room);
  return room;
}

function isRoomFull(roomId) {
  const room = getRoom(roomId);
  if (!room) return false;
  return room.students.size >= MAX_STUDENTS_PER_ROOM;
}

/**
 * Adds a student to a room. Returns false if room doesn't exist or is full.
 * `name` is the display name the student typed in on the join screen
 * (already trimmed/validated by the caller); falls back to a generic
 * label if empty.
 */
function addStudent(roomId, studentId, ws, name) {
  const room = getRoom(roomId);
  if (!room) return false;
  if (isRoomFull(roomId)) return false;
  room.students.set(studentId, {
    ws,
    status: 'connecting',
    raisedHand: false,
    name: name && name.trim() ? name.trim() : `Student ${studentId.slice(0, 8)}`
  });
  return true;
}

function removeStudent(roomId, studentId) {
  const room = getRoom(roomId);
  if (!room) return;
  room.students.delete(studentId);
}

function setStudentStatus(roomId, studentId, status) {
  const room = getRoom(roomId);
  if (!room) return;
  const student = room.students.get(studentId);
  if (student) student.status = status;
}

function setRaisedHand(roomId, studentId, raised) {
  const room = getRoom(roomId);
  if (!room) return false;
  const student = room.students.get(studentId);
  if (!student) return false;
  student.raisedHand = raised;
  return true;
}

function getStudentCount(roomId) {
  const room = getRoom(roomId);
  return room ? room.students.size : 0;
}

/**
 * Appends a chat message to the room's in-memory history (trimmed to
 * MAX_CHAT_HISTORY) and returns the stored message object.
 */
function addMessage(roomId, message) {
  const room = getRoom(roomId);
  if (!room) return null;
  room.messages.push(message);
  if (room.messages.length > MAX_CHAT_HISTORY) {
    room.messages.splice(0, room.messages.length - MAX_CHAT_HISTORY);
  }
  return message;
}

function getMessages(roomId) {
  const room = getRoom(roomId);
  return room ? room.messages : [];
}

/**
 * Fully removes a room (called when the teacher ends class / disconnects).
 * Dropping the room object also drops its `messages` array - chat history
 * is never persisted anywhere, so this is effectively "delete the chat".
 */
function deleteRoom(roomId) {
  rooms.delete(roomId);
}

/**
 * Utility for debugging / status endpoints.
 */
function listRooms() {
  return Array.from(rooms.values()).map((room) => ({
    roomId: room.roomId,
    studentCount: room.students.size,
    createdAt: room.createdAt
  }));
}

module.exports = {
  generateRoomId,
  roomExists,
  getRoom,
  createRoom,
  isRoomFull,
  addStudent,
  removeStudent,
  setStudentStatus,
  setRaisedHand,
  getStudentCount,
  addMessage,
  getMessages,
  deleteRoom,
  listRooms
};


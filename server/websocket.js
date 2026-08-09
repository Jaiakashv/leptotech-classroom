/**
 * websocket.js
 * -----------------------------------------------------------------------
 * WebSocket signaling layer.
 *
 * IMPORTANT: this module NEVER touches audio/video/screen media. It only
 * relays small JSON control messages between the teacher and students so
 * that their browsers can negotiate a direct WebRTC connection (SDP
 * offer/answer + ICE candidates). Once that handshake completes, media
 * flows peer-to-peer over WebRTC, not through this server.
 *
 * Each socket is tagged with:
 *   ws.id      - unique connection id (uuid-ish string)
 *   ws.role    - "teacher" | "student" | undefined (until they join/create)
 *   ws.roomId  - the room this socket belongs to
 *
 * Message envelope (client <-> server), always JSON:
 *   { type: "<message-type>", ...payload }
 *
 * Supported message types (Part 1 scope: room lifecycle only; the
 * offer/answer/ice-candidate relay is wired here too so Part 2 can add
 * the WebRTC frontend logic without touching this file):
 *
 *   Client -> Server
 *     create-room      { }                                  teacher creates a new room
 *     join-room        { roomId, name }                      student joins an existing room
 *     leave            { }                                   student/teacher leaves voluntarily
 *     end-class        { }                                   teacher ends the whole session
 *     offer             { target, offer }                    teacher -> specific student
 *     answer            { target, answer }                   student -> teacher
 *     ice-candidate      { target, candidate }                 either direction
 *     status-update      { status }                            student reports connection status
 *     chat-message       { text }                              teacher or student sends a chat message
 *     raise-hand         { raised }                            student raises/lowers their own hand
 *     lower-hand         { target }                            teacher lowers a specific student's hand
 *
 *   Server -> Client
 *     room-created      { roomId }
 *     room-joined       { roomId, studentId, name }
 *     student-joined     { studentId, name, studentCount }
 *     student-left       { studentId, studentCount }
 *     student-status      { studentId, status }
 *     teacher-status      { status }               ("connected" | "disconnected")
 *     class-ended        { reason }
 *     error              { message, code }
 *     offer / answer / ice-candidate  (relayed as-is, with `from` added)
 *     chat-history        { messages: [...] }         sent once, right after room-joined
 *     chat-message        { id, senderId, role, name, text, timestamp }  broadcast to whole room
 *     student-hand-status  { studentId, raised }        broadcast to teacher (raise/lower)
 *     hand-lowered         { }                          sent to a student the teacher lowered
 * -----------------------------------------------------------------------
 */

const { randomUUID } = require('crypto');
const roomManager = require('./roomManager');

const MAX_CHAT_MESSAGE_LENGTH = 500;

function send(ws, message) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function sendError(ws, message, code = 'ERROR') {
  send(ws, { type: 'error', message, code });
}

function broadcastToStudents(room, message, excludeId = null) {
  for (const [studentId, student] of room.students) {
    if (studentId !== excludeId) send(student.ws, message);
  }
}

/** Sends a message to everyone in the room: the teacher AND every student. */
function broadcastToRoom(room, message) {
  send(room.teacherWs, message);
  broadcastToStudents(room, message);
}

function handleCreateRoom(ws, payload) {
  if (ws.role) {
    return sendError(ws, 'This connection has already joined a room.', 'ALREADY_JOINED');
  }
  // The teacher page may already have a client-generated room ID in its
  // URL (so it can show/share it immediately). We honor that ID if it's
  // well-formed and free, and fall back to generating a fresh one
  // otherwise (e.g. collision, or no hint provided).
  const requestedId = payload && typeof payload.roomId === 'string' ? payload.roomId.trim().toUpperCase() : null;
  const roomId = requestedId && !roomManager.roomExists(requestedId)
    ? requestedId
    : roomManager.generateRoomId();

  roomManager.createRoom(roomId, ws.id, ws);
  ws.role = 'teacher';
  ws.roomId = roomId;
  send(ws, { type: 'room-created', roomId });
  console.log(`[room] created ${roomId} by teacher ${ws.id}`);
}

function handleJoinRoom(ws, payload) {
  const { roomId, name } = payload || {};
  if (ws.role) {
    return sendError(ws, 'This connection has already joined a room.', 'ALREADY_JOINED');
  }
  if (!roomId || typeof roomId !== 'string') {
    return sendError(ws, 'A valid room ID is required.', 'INVALID_ROOM_ID');
  }

  const room = roomManager.getRoom(roomId);
  if (!room) {
    return sendError(ws, 'Classroom not found.', 'ROOM_NOT_FOUND');
  }
  if (roomManager.isRoomFull(roomId)) {
    return sendError(ws, 'This classroom is full.', 'ROOM_FULL');
  }

  const studentId = ws.id;
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 40) : '';
  const added = roomManager.addStudent(roomId, studentId, ws, cleanName);
  if (!added) {
    return sendError(ws, 'Unable to join classroom.', 'JOIN_FAILED');
  }

  ws.role = 'student';
  ws.roomId = roomId;
  ws.displayName = room.students.get(studentId).name;

  send(ws, { type: 'room-joined', roomId, studentId, name: ws.displayName });

  // Hand the new student whatever's been said so far in THIS class only -
  // nothing is persisted beyond the room's lifetime (see roomManager.js).
  send(ws, { type: 'chat-history', messages: roomManager.getMessages(roomId) });

  // Let the teacher know a new student arrived so it can start WebRTC
  // signaling (createOffer) toward this student.
  send(room.teacherWs, {
    type: 'student-joined',
    studentId,
    name: ws.displayName,
    studentCount: roomManager.getStudentCount(roomId)
  });

  console.log(`[room] student ${studentId} ("${ws.displayName}") joined ${roomId}`);
}

function handleLeave(ws) {
  cleanupConnection(ws, 'left');
}

function handleEndClass(ws) {
  if (ws.role !== 'teacher' || !ws.roomId) return;
  const room = roomManager.getRoom(ws.roomId);
  if (!room) return;

  broadcastToStudents(room, { type: 'class-ended', reason: 'Teacher has ended the class.' });
  console.log(`[room] ${ws.roomId} ended by teacher`);
  roomManager.deleteRoom(ws.roomId);
  ws.role = null;
  ws.roomId = null;
}

/**
 * Generic relay used for WebRTC signaling messages (offer / answer /
 * ice-candidate). The server does not interpret SDP/ICE contents at all -
 * it just forwards the envelope to the intended target connection,
 * validating that both sides belong to the same room first.
 */
function handleRelay(ws, type, payload) {
  const { target } = payload || {};
  if (!ws.roomId || !target) {
    return sendError(ws, 'Invalid signaling message.', 'INVALID_MESSAGE');
  }
  const room = roomManager.getRoom(ws.roomId);
  if (!room) {
    return sendError(ws, 'Classroom not found.', 'ROOM_NOT_FOUND');
  }

  let targetWs = null;
  if (ws.role === 'teacher') {
    const student = room.students.get(target);
    targetWs = student ? student.ws : null;
  } else if (ws.role === 'student' && target === room.teacherId) {
    targetWs = room.teacherWs;
  }

  if (!targetWs) {
    return sendError(ws, 'Target connection not found.', 'TARGET_NOT_FOUND');
  }

  send(targetWs, { ...payload, type, from: ws.id });
}

function handleStatusUpdate(ws, payload) {
  if (ws.role !== 'student' || !ws.roomId) return;
  const { status } = payload || {};
  roomManager.setStudentStatus(ws.roomId, ws.id, status);
  const room = roomManager.getRoom(ws.roomId);
  if (room) {
    send(room.teacherWs, { type: 'student-status', studentId: ws.id, status });
  }
}

/**
 * Chat is deliberately NOT persisted anywhere: messages live only on
 * room.messages (see roomManager.js) for as long as the room exists.
 * The moment the room is deleted (end-class, teacher disconnect, or
 * server shutdown), the whole history is gone with it - there is no
 * separate "delete chat" step because there's nothing left to delete.
 */
function handleChatMessage(ws, payload) {
  if (!ws.role || !ws.roomId) {
    return sendError(ws, 'Join a classroom before sending messages.', 'NOT_IN_ROOM');
  }
  const room = roomManager.getRoom(ws.roomId);
  if (!room) {
    return sendError(ws, 'Classroom not found.', 'ROOM_NOT_FOUND');
  }

  const rawText = payload && typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!rawText) return; // silently ignore empty sends
  const text = rawText.slice(0, MAX_CHAT_MESSAGE_LENGTH);

  const message = {
    id: randomUUID(),
    senderId: ws.id,
    role: ws.role,
    name: ws.role === 'teacher' ? 'Teacher' : (ws.displayName || `Student ${ws.id.slice(0, 8)}`),
    text,
    timestamp: Date.now()
  };

  roomManager.addMessage(ws.roomId, message);
  broadcastToRoom(room, { type: 'chat-message', ...message });
}

/** A student raising or lowering their own hand. */
function handleRaiseHand(ws, payload) {
  if (ws.role !== 'student' || !ws.roomId) return;
  const raised = !!(payload && payload.raised);
  const ok = roomManager.setRaisedHand(ws.roomId, ws.id, raised);
  if (!ok) return;

  const room = roomManager.getRoom(ws.roomId);
  if (room) {
    send(room.teacherWs, { type: 'student-hand-status', studentId: ws.id, raised });
  }
}

/** The teacher clearing a specific student's raised hand. */
function handleLowerHand(ws, payload) {
  if (ws.role !== 'teacher' || !ws.roomId) return;
  const { target } = payload || {};
  if (!target) return;

  const room = roomManager.getRoom(ws.roomId);
  if (!room) return;
  const student = room.students.get(target);
  if (!student) return;

  roomManager.setRaisedHand(ws.roomId, target, false);
  send(student.ws, { type: 'hand-lowered' });
  // Echo back to the teacher too so its own roster stays in sync.
  send(ws, { type: 'student-hand-status', studentId: target, raised: false });
}

/**
 * Handles disconnects (both clean "leave" and abrupt socket close), and
 * abnormal teacher/student loss.
 */
function cleanupConnection(ws, reason = 'disconnected') {
  if (!ws.roomId || !ws.role) return;

  const room = roomManager.getRoom(ws.roomId);
  if (!room) return;

  if (ws.role === 'teacher') {
    // Teacher gone -> class ends for everyone, room is torn down.
    broadcastToStudents(room, {
      type: 'class-ended',
      reason: reason === 'left' ? 'Teacher has ended the class.' : 'Teacher connection was lost.'
    });
    roomManager.deleteRoom(ws.roomId);
    console.log(`[room] ${ws.roomId} torn down (teacher ${reason})`);
  } else if (ws.role === 'student') {
    roomManager.removeStudent(ws.roomId, ws.id);
    send(room.teacherWs, {
      type: 'student-left',
      studentId: ws.id,
      studentCount: roomManager.getStudentCount(ws.roomId)
    });
    console.log(`[room] student ${ws.id} ${reason} room ${ws.roomId}`);
  }

  ws.role = null;
  ws.roomId = null;
}

function attachWebSocketServer(wss) {
  wss.on('connection', (ws) => {
    ws.id = randomUUID();
    ws.role = null;
    ws.roomId = null;
    ws.displayName = null;
    ws.isAlive = true;

    console.log(`[ws] connection opened ${ws.id}`);

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw);
      } catch (err) {
        return sendError(ws, 'Malformed message.', 'BAD_JSON');
      }

      const { type, ...payload } = message || {};

      switch (type) {
        case 'create-room':
          handleCreateRoom(ws, payload);
          break;
        case 'join-room':
          handleJoinRoom(ws, payload);
          break;
        case 'leave':
          handleLeave(ws);
          break;
        case 'end-class':
          handleEndClass(ws);
          break;
        case 'offer':
        case 'answer':
        case 'ice-candidate':
          handleRelay(ws, type, payload);
          break;
        case 'status-update':
          handleStatusUpdate(ws, payload);
          break;
        case 'chat-message':
          handleChatMessage(ws, payload);
          break;
        case 'raise-hand':
          handleRaiseHand(ws, payload);
          break;
        case 'lower-hand':
          handleLowerHand(ws, payload);
          break;
        default:
          sendError(ws, `Unknown message type: ${type}`, 'UNKNOWN_TYPE');
      }
    });

    ws.on('close', () => {
      console.log(`[ws] connection closed ${ws.id}`);
      cleanupConnection(ws, 'disconnected');
    });

    ws.on('error', (err) => {
      console.error(`[ws] error on ${ws.id}:`, err.message);
    });
  });

  // Heartbeat: detect dead connections (e.g. laptop sleep, network drop)
  // so room state / student counts don't go stale.
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        cleanupConnection(ws, 'timed out');
        return ws.terminate();
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, 15000);

  wss.on('close', () => clearInterval(heartbeatInterval));
}

module.exports = { attachWebSocketServer };

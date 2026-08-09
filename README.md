# Lepto Live Classroom

A lightweight live classroom for coding lessons: one teacher broadcasts mic + screen share to up to ~20 students. No accounts, no chat, no recordings — just the essentials.

> **Build status:** All 8 parts complete. Room creation/joining, WebRTC signaling, teacher mic, screen sharing, ~20-student mesh, reconnection handling, and production-readiness touches are all implemented.

## 1. Project Overview

Lepto Live Classroom is a minimal alternative to Google Meet purpose-built for teaching code:

- **Teacher**: creates a room, shares mic audio and their screen, sees who's connected, reads/sends chat, sees and clears raised hands.
- **Students**: join with a room code, watch/listen only (no cam, no mic publishing), can chat and raise their hand.

Everything else (recording, breakout rooms, reactions, auth…) is deliberately out of scope for v1.

## 2. Architecture

```
Teacher Browser                Student Browsers (up to 20)
      |                                |
      |  WebSocket (signaling only)    |  WebSocket (signaling only)
      v                                v
        Node.js Signaling Server (Express + ws)
      ^                                ^
      |         WebRTC (mesh)          |
      +--------------------------------+
      Teacher's mic + screen tracks flow
      directly to each student's browser
```

- **WebSocket** carries *only* small JSON control messages: room create/join, SDP offers/answers, ICE candidates, join/leave/status events.
- **WebRTC** carries the actual audio/video, peer-to-peer between the teacher and each student (mesh topology — the teacher opens a separate `RTCPeerConnection` per student).
- Rooms live in memory on the server (no database) — fine for a single-process MVP with ~20 students per room.

## 3. Installation

```bash
git clone <this-repo>
cd live-classroom
npm install
```

Requires Node.js 18+.

## 4. Running Locally

```bash
npm run dev    # nodemon, restarts on file changes
# or
npm start      # plain node
```

The server prints something like:

```
Lepto Live Classroom server running at http://localhost:3000
```

Open `http://localhost:3000` in your browser. `localhost` is treated as a secure context by browsers, so `getUserMedia`/`getDisplayMedia` work there without HTTPS (see [§10](#10-https-requirement)).

## 5. Creating a Classroom

1. Open `http://localhost:3000`.
2. Click **Create Class**.
3. You land on `teacher.html?room=<ROOM_ID>` and the room is registered with the server over WebSocket.
4. Share the room code (e.g. `MERN-8F42K`) shown at the top with your students.

## 6. Joining a Classroom

1. Open `http://localhost:3000` (or go straight to `student.html?room=<ROOM_ID>`).
2. Enter the classroom code, click **Join Class**.
3. If the room exists and isn't full (max ~20 students), you're connected.

## 7. WebSocket Signaling

All signaling messages are JSON, sent over a single `ws://.../` connection per browser tab (same host/port as the HTTP server). The server never inspects or forwards audio/video through this channel — only control data.

Client → Server: `create-room`, `join-room`, `leave`, `end-class`, `offer`, `answer`, `ice-candidate`, `status-update`, `chat-message`, `raise-hand`, `lower-hand`

Server → Client: `room-created`, `room-joined`, `student-joined`, `student-left`, `student-status`, `class-ended`, `error`, `chat-history`, `chat-message`, `student-hand-status`, `hand-lowered`, plus relayed `offer`/`answer`/`ice-candidate`

See the top-of-file comments in `server/websocket.js` for the full message shapes.

### Chat

- Chat is available to both teacher and students via the floating chat button (bottom-right).
- Messages are relayed live over the same signaling WebSocket - never through WebRTC, never written to a database or disk.
- A new student joining mid-class receives the room's chat history **for that class only** (`chat-history`, sent once right after `room-joined`) so they aren't lost mid-conversation.
- **Chat is deleted automatically when the class ends.** Chat history lives only on the in-memory room object (`room.messages` in `roomManager.js`); the moment the room is torn down - `end-class`, the teacher disconnecting, or a server restart - that object (and the chat with it) is garbage collected. There is no separate "clear chat" step because nothing persists to begin with.

### Raise Hand

- Students can raise/lower their own hand via the "Raise Hand" button next to Leave Class.
- The teacher sees a ✋ badge next to that student in the roster, a toast notification, and a live count in the chat panel header.
- The teacher can clear a student's raised hand with the "Lower hand" button on their roster row; the student's UI resets immediately and shows a toast.
- Like chat, hand-raise state lives only on the in-memory student record and disappears with the room.

## 8. WebRTC Architecture

- **Mesh topology**: the teacher's browser opens one `RTCPeerConnection` per connected student (up to ~20). The teacher is the only publisher (mic + screen tracks); students are receive-only.
- This is intentionally simple for v1. It does *not* scale well past a few dozen students (teacher's upload bandwidth is the bottleneck), which is why the signaling layer is written so it can be swapped for an **SFU** later — see [§13](#13-future-sfu-migration).

## 9. STUN/TURN Configuration

ICE server config lives in **one place**: `server/config.js`.

```js
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];
```

The frontend fetches this via `GET /api/ice-servers` instead of hardcoding it, so adding a TURN server (needed for students behind restrictive NATs/firewalls) is a one-line change:

```js
{ urls: 'turn:your-turn-server.example.com:3478', username: '...', credential: '...' }
```

No other file needs to change when TURN is added.

## 10. HTTPS Requirement

`getUserMedia` (microphone) and `getDisplayMedia` (screen share) only work in a [secure context](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts). Browsers treat `http://localhost` as secure for development, but **any non-localhost deployment must be served over HTTPS**, or mic/screen share will silently fail (or throw a permissions error).

## 11. Deployment

- Run behind a reverse proxy (nginx/Caddy) that terminates TLS and forwards both HTTP and WebSocket (`Upgrade: websocket`) traffic to the Node process.
- Because rooms are in-memory, deploy as a **single process/instance** for now (no horizontal scaling without moving room state to something shared like Redis).
- Set `PORT` via `.env` or your platform's environment variables.

## 12. Known Limitations

- Mesh WebRTC means the teacher's upload bandwidth/CPU caps how many students can join smoothly — fine for ~20, not for hundreds.
- Rooms are in-memory: restarting the server drops all active classes (clients are notified via a graceful-shutdown message before this happens).
- No authentication — anyone with a room code can join as a student, and room codes aren't rate-limited against guessing.
- No TURN server configured by default — students on very restrictive networks (some corporate/school firewalls) may fail to connect until one is added (see §9).
- A teacher's WebSocket dropping (network blip, tab refresh) immediately ends the class and tears down the room, even if it reconnects a second later. Refreshing the teacher tab does create a **new** room with the *same* room ID (since the URL already has the server-confirmed ID), so the link students have keeps working — but any students who were already connected must rejoin.
- If screen sharing is started with "share audio" enabled, the student's single `<audio>` element keeps playing the teacher's microphone and does not also mix in the shared tab/system audio (avoids the mic being silently replaced). Full audio mixing would need the Web Audio API and is out of scope for v1.
- SDP/ICE payloads are trusted as opaque data and relayed as-is between the two ends of a room; the server doesn't parse or validate SDP contents.

## 12b. Testing Notes

The room lifecycle and signaling relay (create-room, join-room, student-joined/left, offer/answer/ice-candidate relay with correct `target`/`from` routing, teacher-disconnect → `class-ended` broadcast, and graceful server shutdown) were verified with scripted WebSocket clients simulating a teacher and up to 5 concurrent students. The WebRTC media path (mic capture, screen share, `RTCPeerConnection` negotiation) uses standard browser APIs that require a real browser with camera/mic hardware or virtual devices to fully exercise — verify locally with two browser tabs (one `teacher.html`, one `student.html`) as described in §5/§6.

## 13. Future SFU Migration

The signaling layer (`server/websocket.js`) only relays opaque `offer`/`answer`/`ice-candidate` envelopes between connections — it never assumes a mesh. To move to an SFU (e.g. mediasoup, LiveKit, Janus) later:

1. Replace the per-student `RTCPeerConnection` array in the teacher's `webrtc.js` with a single connection to the SFU.
2. Have students connect to the SFU instead of directly to the teacher.
3. `roomManager.js` and the room lifecycle messages (`create-room`, `join-room`, `student-joined`, etc.) stay the same — only the *media* path changes, not the signaling contract.

---

## Build Log (staged development)

| Part | Scope | Status |
|------|-------|--------|
| 1 | Server, room create/join, page shells | ✅ Done |
| 2 | WebRTC signaling (offer/answer/ICE), 1 teacher + 1 student | ✅ Done |
| 3 | Teacher microphone audio (start/mute/unmute) | ✅ Done |
| 4 | Screen sharing (start/stop, native "Stop sharing" handling) | ✅ Done |
| 5 | Scale to ~20 students, student list/status, per-student mesh connections | ✅ Done |
| 6 | UI polish (broadcasting badge, scrollable roster, status colors) | ✅ Done |
| 7 | Reconnection & error handling (ICE restart, WS backoff, permission errors) | ✅ Done |
| 8 | Production deployment prep (graceful shutdown, security headers, HTTPS notes) | ✅ Done |
| 9 | Ephemeral class chat + raise hand | ✅ Done |

### What to test locally

1. `npm install && npm run dev`, open `http://localhost:3000` in two tabs (or one normal + one incognito).
2. Tab A: **Create Class** → note the room code. Tab B: **Join Class** with that code.
3. On Tab A, click **Start Microphone** — Tab B's "Teacher Audio" status should go live and you should hear audio if you speak into your mic.
4. Click **Mute**/**Unmute** on Tab A and confirm the student stops/resumes hearing audio.
5. Click **Share Screen** on Tab A, pick a window/tab — Tab B should show it in the screen area within a second or two.
6. Use the browser's native "Stop sharing" control (not the app's button) and confirm Tab B shows "Screen sharing stopped" and the app's button resets.
7. Open a third tab and join as a second student — Tab A's student count and roster should update, and the new student should immediately receive current mic/screen state.
8. Click **Leave Class** on a student tab, then **End Class** on the teacher tab, and confirm remaining students see "Teacher has ended the class." and get redirected home.
9. Open the chat panel (bottom-right bubble icon) on both a teacher and a student tab, send messages from each side, and confirm they appear on both with correct sender labels. Open a second student tab mid-conversation and confirm it receives the existing chat history.
10. Click **Raise Hand** on a student tab and confirm the teacher's roster shows a ✋ badge, a toast, and a count in the chat header; click **Lower hand** on the teacher's roster row and confirm the student's button resets with a toast.
11. End the class and check `GET /api/rooms` (or just restart the server) - the room and all its chat/hand state are gone, since nothing was ever written to disk.

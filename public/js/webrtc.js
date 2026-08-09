/**
 * webrtc.js
 * -----------------------------------------------------------------------
 * All RTCPeerConnection / media logic lives here. Two managers:
 *
 *   TeacherRTCManager  - one RTCPeerConnection PER STUDENT (mesh).
 *                        Publishes mic + screen tracks to every
 *                        connection. Is the only side that creates
 *                        offers (initiator).
 *
 *   StudentRTCManager   - a single RTCPeerConnection to the teacher.
 *                        Receive-only: never publishes a track. Answers
 *                        the teacher's offers.
 *
 * Both managers only deal with media + peer connections. All room/
 * membership logic stays in teacher.js / student.js, which wire these
 * managers up to the LeptoSocket signaling messages.
 *
 * ---- WebRTC signaling in plain terms ------------------------------
 * 1. Teacher creates an RTCPeerConnection for a student and calls
 *    createOffer() -> setLocalDescription(offer) -> sends the offer
 *    over WebSocket to that student.
 * 2. Student receives the offer, calls setRemoteDescription(offer),
 *    then createAnswer() -> setLocalDescription(answer) -> sends the
 *    answer back over WebSocket.
 * 3. Teacher receives the answer and calls setRemoteDescription(answer).
 * 4. In parallel, both sides discover ICE candidates (possible network
 *    paths) and send each one over WebSocket via 'ice-candidate'
 *    messages; the other side calls addIceCandidate() for each.
 * 5. Once ICE completes, media (mic/screen tracks) flows directly
 *    between the two browsers - the WebSocket server is no longer
 *    involved for that data.
 * 6. Whenever the teacher adds/removes a track later (mic on/off,
 *    screen share start/stop), the browser fires 'negotiationneeded'
 *    and steps 1-4 repeat (a "renegotiation") to update the connection.
 * ---------------------------------------------------------------------
 */

let cachedIceServers = null;

async function getIceServers() {
  if (cachedIceServers) return cachedIceServers;
  try {
    const res = await fetch('/api/ice-servers');
    const data = await res.json();
    cachedIceServers = data.iceServers;
  } catch (err) {
    console.warn('Could not fetch ICE server config, falling back to default STUN.', err);
    cachedIceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  }
  return cachedIceServers;
}

// =========================================================================
// TEACHER: one RTCPeerConnection per student
// =========================================================================

class TeacherRTCManager {
  /**
   * @param {LeptoSocket} socket
   * @param {object} callbacks
   *   onStudentConnectionState(studentId, state)
   *   onError(message)
   */
  constructor(socket, callbacks = {}) {
    this.socket = socket;
    this.callbacks = callbacks;
    this.peers = new Map(); // studentId -> { pc, negotiating, queuedRenegotiate }
    this.micStream = null;
    this.screenStream = null;
    this.micEnabled = false;

    socket.on('answer', (msg) => this.handleAnswer(msg.from, msg.answer));
    socket.on('ice-candidate', (msg) => this.handleRemoteIceCandidate(msg.from, msg.candidate));
  }

  async _createPeerConnection(studentId) {
    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    const entry = { pc, negotiating: false, queuedRenegotiate: false, pendingCandidates: [] };
    this.peers.set(studentId, entry);

    // Publish whatever is already live (mic/screen) to this new student.
    if (this.micStream) {
      this.micStream.getAudioTracks().forEach((track) => pc.addTrack(track, this.micStream));
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((track) => pc.addTrack(track, this.screenStream));
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.send({ type: 'ice-candidate', target: studentId, candidate: event.candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      this.callbacks.onStudentConnectionState?.(studentId, pc.connectionState);
      if (pc.connectionState === 'failed') {
        // Simple recovery: attempt an ICE restart rather than dropping the student.
        this._renegotiate(studentId, { iceRestart: true });
      }
    };

    // Fires automatically whenever a track is added/removed after the
    // initial connection - this is how mic-on, screen-share-on/off, etc.
    // trigger a fresh offer/answer round without any manual bookkeeping.
    pc.onnegotiationneeded = () => this._renegotiate(studentId);

    return entry;
  }

  async _renegotiate(studentId, options = {}) {
    const entry = this.peers.get(studentId);
    if (!entry) return;

    if (entry.negotiating) {
      entry.queuedRenegotiate = true;
      return;
    }
    entry.negotiating = true;

    try {
      const offer = await entry.pc.createOffer(options.iceRestart ? { iceRestart: true } : undefined);
      await entry.pc.setLocalDescription(offer);
      this.socket.send({ type: 'offer', target: studentId, offer: entry.pc.localDescription });
    } catch (err) {
      console.error('Renegotiation failed for', studentId, err);
      this.callbacks.onError?.('A connection error occurred with a student. Retrying…');
    } finally {
      entry.negotiating = false;
      if (entry.queuedRenegotiate) {
        entry.queuedRenegotiate = false;
        this._renegotiate(studentId);
      }
    }
  }

  /** Called when the server reports a new student joined the room. */
  async addStudent(studentId) {
    await this._createPeerConnection(studentId);
    // Initial offer is produced by onnegotiationneeded once tracks/no
    // tracks settle, but if there are no tracks yet (mic/screen both
    // off) negotiationneeded may not fire on its own in every browser -
    // so we explicitly kick off the first offer too.
    this._renegotiate(studentId);
  }

  async handleAnswer(studentId, answer) {
    const entry = this.peers.get(studentId);
    if (!entry) return;
    try {
      await entry.pc.setRemoteDescription(answer);
      // Flush any ICE candidates that arrived before the remote description was set.
      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(candidate).catch(() => {});
      }
      entry.pendingCandidates = [];
    } catch (err) {
      console.error('Failed to set remote description (answer) for', studentId, err);
    }
  }

  async handleRemoteIceCandidate(studentId, candidate) {
    const entry = this.peers.get(studentId);
    if (!entry || !candidate) return;
    if (!entry.pc.remoteDescription) {
      entry.pendingCandidates.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(candidate);
    } catch (err) {
      console.warn('Failed to add ICE candidate for', studentId, err);
    }
  }

  removeStudent(studentId) {
    const entry = this.peers.get(studentId);
    if (!entry) return;
    entry.pc.close();
    this.peers.delete(studentId);
  }

  /** Starts the mic (getUserMedia) and publishes it to every connected student. */
  async startMic() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.micStream = stream;
    this.micEnabled = true;
    const [track] = stream.getAudioTracks();
    for (const [, entry] of this.peers) {
      entry.pc.addTrack(track, stream);
    }
    return stream;
  }

  setMicEnabled(enabled) {
    if (!this.micStream) return;
    this.micStream.getAudioTracks().forEach((t) => { t.enabled = enabled; });
    this.micEnabled = enabled;
  }

  stopMic() {
    if (!this.micStream) return;
    this.micStream.getTracks().forEach((t) => t.stop());
    for (const [, entry] of this.peers) {
      entry.pc.getSenders()
        .filter((s) => s.track && s.track.kind === 'audio')
        .forEach((s) => entry.pc.removeTrack(s));
    }
    this.micStream = null;
    this.micEnabled = false;
  }

  /** Starts screen share (getDisplayMedia) and publishes it to every connected student. */
  async startScreenShare(onStoppedByBrowser) {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    this.screenStream = stream;

    stream.getTracks().forEach((track) => {
      for (const [, entry] of this.peers) {
        entry.pc.addTrack(track, stream);
      }
      // Fires when the user clicks the browser's native "Stop sharing" bar/button.
      track.addEventListener('ended', () => {
        if (this.screenStream === stream) {
          this.stopScreenShare();
          onStoppedByBrowser?.();
        }
      });
    });

    return stream;
  }

  stopScreenShare() {
    if (!this.screenStream) return;
    const tracks = this.screenStream.getTracks();
    tracks.forEach((t) => t.stop());
    for (const [, entry] of this.peers) {
      entry.pc.getSenders()
        .filter((s) => s.track && tracks.includes(s.track))
        .forEach((s) => entry.pc.removeTrack(s));
    }
    this.screenStream = null;
  }

  closeAll() {
    this.stopMic();
    this.stopScreenShare();
    for (const [studentId] of this.peers) this.removeStudent(studentId);
  }
}

// =========================================================================
// STUDENT: single RTCPeerConnection, receive-only
// =========================================================================

class StudentRTCManager {
  /**
   * @param {LeptoSocket} socket
   * @param {object} callbacks
   *   onTrack(track, streams)
   *   onConnectionState(state)
   *   onError(message)
   */
  constructor(socket, callbacks = {}) {
    this.socket = socket;
    this.callbacks = callbacks;
    this.pc = null;
    this.teacherId = null;
    this.pendingCandidates = [];

    socket.on('offer', (msg) => this.handleOffer(msg.from, msg.offer));
    socket.on('ice-candidate', (msg) => this.handleRemoteIceCandidate(msg.candidate));
  }

  async _ensurePeerConnection() {
    if (this.pc) return this.pc;
    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });

    pc.onicecandidate = (event) => {
      if (event.candidate && this.teacherId) {
        this.socket.send({ type: 'ice-candidate', target: this.teacherId, candidate: event.candidate });
      }
    };

    pc.ontrack = (event) => {
      this.callbacks.onTrack?.(event.track, event.streams);
    };

    pc.onconnectionstatechange = () => {
      this.callbacks.onConnectionState?.(pc.connectionState);
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.callbacks.onError?.('Connection lost. Reconnecting…');
      }
    };

    this.pc = pc;
    return pc;
  }

  async handleOffer(teacherId, offer) {
    this.teacherId = teacherId;
    const pc = await this._ensurePeerConnection();
    try {
      await pc.setRemoteDescription(offer);
      for (const candidate of this.pendingCandidates) {
        await pc.addIceCandidate(candidate).catch(() => {});
      }
      this.pendingCandidates = [];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.socket.send({ type: 'answer', target: teacherId, answer: pc.localDescription });
    } catch (err) {
      console.error('Failed to handle offer from teacher', err);
      this.callbacks.onError?.('Failed to establish connection to the teacher.');
    }
  }

  async handleRemoteIceCandidate(candidate) {
    if (!candidate) return;
    if (!this.pc || !this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch (err) {
      console.warn('Failed to add ICE candidate', err);
    }
  }

  close() {
    this.pc?.close();
    this.pc = null;
  }
}

window.LeptoWebRTC = { TeacherRTCManager, StudentRTCManager, getIceServers };

/**
 * websocket.js (frontend)
 * -----------------------------------------------------------------------
 * Thin wrapper around the browser WebSocket API used by both
 * teacher.js and student.js for signaling ONLY (room join/create,
 * offer/answer/ice-candidate relay, status/leave events).
 *
 * No audio/video ever goes through this socket - see webrtc.js for the
 * actual RTCPeerConnection / media handling.
 *
 * Usage:
 *   const client = new LeptoSocket();
 *   client.on('room-created', (msg) => { ... });
 *   client.connect();
 *   client.send({ type: 'create-room' });
 * -----------------------------------------------------------------------
 */

class LeptoSocket {
  constructor() {
    this.ws = null;
    this.listeners = new Map(); // type -> Set<fn>
    this.reconnectAttempts = 0;
    this.maxReconnectDelayMs = 8000;
    this.shouldReconnect = true;
    this.connected = false;
  }

  connect() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}`;
    this.ws = new WebSocket(url);

    this.ws.addEventListener('open', () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      this._emit('__open', {});
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.error('Received malformed WS message', event.data);
        return;
      }
      this._emit(msg.type, msg);
    });

    this.ws.addEventListener('close', () => {
      this.connected = false;
      this._emit('__close', {});
      if (this.shouldReconnect) this._scheduleReconnect();
    });

    this.ws.addEventListener('error', () => {
      // 'close' fires right after; reconnect handled there.
    });
  }

  _scheduleReconnect() {
    this.reconnectAttempts += 1;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, this.maxReconnectDelayMs);
    this._emit('__reconnecting', { attempt: this.reconnectAttempts, delayMs: delay });
    setTimeout(() => {
      if (this.shouldReconnect) this.connect();
    }, delay);
  }

  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }

  off(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  _emit(type, msg) {
    this.listeners.get(type)?.forEach((fn) => fn(msg));
  }

  send(message) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      return true;
    }
    console.warn('Cannot send, socket not open:', message);
    return false;
  }

  close() {
    this.shouldReconnect = false;
    this.ws?.close();
  }
}

window.LeptoSocket = LeptoSocket;

/**
 * student.js
 * -----------------------------------------------------------------------
 * Wires the DOM (student.html) to LeptoSocket (signaling) and
 * StudentRTCManager (media, receive-only). Handles:
 *   - joining a room
 *   - answering the teacher's offer, playing incoming audio/screen tracks
 *   - teacher/connection status, class-ended, leave
 *   - error messaging (room not found/full, connection lost, etc.)
 * -----------------------------------------------------------------------
 */

(function () {
  const { toast, getQueryParam, normalizeRoomId } = window.Lepto;
  const { StudentRTCManager } = window.LeptoWebRTC;

  const els = {
    wsStatus: document.getElementById('ws-status'),
    roomIdText: document.getElementById('room-id-text'),
    myNameText: document.getElementById('my-name-text'),
    teacherStatus: document.getElementById('teacher-status'),
    connectionStatus: document.getElementById('connection-status'),
    audioStatus: document.getElementById('audio-status'),
    remoteAudio: document.getElementById('remote-audio'),
    remoteScreen: document.getElementById('remote-screen'),
    fullscreenBtn: document.getElementById('fullscreen-btn'),
    screenPlaceholder: document.getElementById('screen-placeholder'),
    leaveBtn: document.getElementById('leave-class-btn'),
    raiseHandBtn: document.getElementById('raise-hand-btn'),
    chatToggleBtn: document.getElementById('chat-toggle-btn'),
    chatUnreadBadge: document.getElementById('chat-unread-badge'),
    chatPanel: document.getElementById('chat-panel'),
    chatCloseBtn: document.getElementById('chat-close-btn'),
    chatMessages: document.getElementById('chat-messages'),
    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),
    nameGate: document.getElementById('name-gate'),
    nameGateRoom: document.getElementById('name-gate-room'),
    nameGateForm: document.getElementById('name-gate-form'),
    nameGateInput: document.getElementById('name-gate-input')
  };

  const state = {
    roomId: normalizeRoomId(getQueryParam('room')),
    joined: false,
    handRaised: false,
    chatOpen: false,
    unreadCount: 0,
    myName: ''
  };

  const socket = new window.LeptoSocket();
  const rtc = new StudentRTCManager(socket, {
    onTrack: (track, streams) => {
      const stream = streams[0];
      if (track.kind === 'audio') {
        // A single <audio> element only reliably plays one MediaStream at
        // a time. The teacher's mic is the primary audio channel, so the
        // first audio track wins; if screen sharing later adds a system-
        // audio track too, we leave the mic playing rather than silently
        // swapping it out (see README "Known Limitations").
        if (!els.remoteAudio.srcObject) {
          els.remoteAudio.srcObject = stream;
          els.audioStatus.textContent = 'Live';
          els.audioStatus.className = 'font-semibold text-teal-300';
        }
      } else if (track.kind === 'video') {
        els.remoteScreen.srcObject = stream;
        els.remoteScreen.classList.remove('hidden');
        els.fullscreenBtn.classList.remove('hidden');
        els.screenPlaceholder.classList.add('hidden');
        track.addEventListener('ended', () => {
          els.remoteScreen.classList.add('hidden');
          els.fullscreenBtn.classList.add('hidden');
          els.screenPlaceholder.classList.remove('hidden');
          els.screenPlaceholder.querySelector('p').textContent = 'Screen sharing stopped';
          toast('Screen sharing stopped.', 'info');
        });
      }
    },
    onConnectionState: (rtcState) => {
      const map = { new: 'connecting', connecting: 'connecting', connected: 'connected', disconnected: 'disconnected', failed: 'disconnected', closed: 'disconnected' };
      setConnectionStatus(map[rtcState] || 'connecting');
    },
    onError: (message) => toast(message, 'error')
  });

  // --- UI render helpers ---------------------------------------------

  function setWsStatus(status) {
    const map = {
      connecting: { text: 'Connecting…', dot: 'bg-slate-600' },
      connected: { text: 'Signaling connected', dot: 'bg-teal-400' },
      disconnected: { text: 'Reconnecting…', dot: 'bg-red-400' }
    };
    const cfg = map[status] || map.connecting;
    els.wsStatus.innerHTML = `<span class="w-2 h-2 rounded-full ${cfg.dot}"></span> ${cfg.text}`;
  }

  function setTeacherStatus(status) {
    // status: "live" | "waiting" | "offline"
    const map = {
      live: { text: 'LIVE', dot: 'bg-teal-400 pulse-dot', color: 'text-teal-300' },
      waiting: { text: 'Waiting…', dot: 'bg-slate-600', color: 'text-slate-500' },
      offline: { text: 'Offline', dot: 'bg-red-400', color: 'text-red-300' }
    };
    const cfg = map[status] || map.waiting;
    els.teacherStatus.className = `text-lg font-bold flex items-center gap-2 justify-end ${cfg.color}`;
    els.teacherStatus.innerHTML = `<span class="w-2.5 h-2.5 rounded-full ${cfg.dot}"></span> ${cfg.text}`;
  }

  function setConnectionStatus(status) {
    const map = {
      connecting: { text: 'Connecting', dot: 'bg-amber-400', color: 'text-slate-400' },
      connected: { text: 'Connected', dot: 'bg-teal-400', color: 'text-teal-300' },
      disconnected: { text: 'Disconnected', dot: 'bg-red-400', color: 'text-red-300' }
    };
    const cfg = map[status] || map.connecting;
    els.connectionStatus.innerHTML = `Connection: <span class="flex items-center gap-1.5 ${cfg.color}"><span class="w-2 h-2 rounded-full ${cfg.dot}"></span>${cfg.text}</span>`;
    socket.send({ type: 'status-update', status });
  }

  function renderHandState() {
    els.raiseHandBtn.lastChild.textContent = ` ${state.handRaised ? 'Lower Hand' : 'Raise Hand'}`;
    els.raiseHandBtn.classList.toggle('border-amber-500', state.handRaised);
    els.raiseHandBtn.classList.toggle('text-amber-300', state.handRaised);
    els.raiseHandBtn.classList.toggle('bg-amber-500/10', state.handRaised);
  }

  // --- Chat ------------------------------------------------------------

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function appendChatMessage(msg) {
    // A message is "self" if this student sent it (comparing against our
    // own studentId, which we learn from the room-joined response).
    const isSelf = msg.senderId === state.myStudentId;
    const bubble = document.createElement('div');
    bubble.className = `chat-bubble ${isSelf ? 'self' : 'other'} ${msg.role === 'teacher' ? 'teacher-msg' : ''}`;
    const nameEl = document.createElement('div');
    nameEl.className = `text-[11px] font-semibold mb-0.5 ${msg.role === 'teacher' ? 'text-teal-300' : 'text-slate-400'}`;
    nameEl.textContent = `${isSelf ? 'You' : msg.name} · ${formatTime(msg.timestamp)}`;
    const textEl = document.createElement('div');
    textEl.className = 'text-slate-100';
    textEl.textContent = msg.text;
    bubble.appendChild(nameEl);
    bubble.appendChild(textEl);
    els.chatMessages.appendChild(bubble);
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;

    if (!state.chatOpen && !isSelf) {
      state.unreadCount += 1;
      renderUnreadBadge();
    }
  }

  function renderUnreadBadge() {
    if (state.unreadCount > 0) {
      els.chatUnreadBadge.textContent = state.unreadCount > 9 ? '9+' : String(state.unreadCount);
      els.chatUnreadBadge.classList.remove('hidden');
    } else {
      els.chatUnreadBadge.classList.add('hidden');
    }
  }

  function setChatOpen(open) {
    state.chatOpen = open;
    els.chatPanel.classList.toggle('hidden', !open);
    if (open) {
      state.unreadCount = 0;
      renderUnreadBadge();
      els.chatInput.focus();
    }
  }

  // --- WebSocket lifecycle ---------------------------------------------

  socket.on('__open', () => {
    setWsStatus('connected');
    socket.send({ type: 'join-room', roomId: state.roomId, name: state.myName });
  });

  socket.on('__reconnecting', () => {
    setWsStatus('disconnected');
    setConnectionStatus('disconnected');
  });

  socket.on('room-joined', (msg) => {
    state.joined = true;
    state.myStudentId = msg.studentId;
    state.myName = msg.name || state.myName;
    els.roomIdText.textContent = state.roomId;
    els.myNameText.textContent = state.myName;
    setTeacherStatus('live');
    setConnectionStatus('connecting'); // WebRTC handshake with teacher is about to start
    toast(`Joined the classroom as ${state.myName}.`, 'success');
  });

  socket.on('chat-history', (msg) => {
    els.chatMessages.innerHTML = '';
    (msg.messages || []).forEach(appendChatMessage);
  });

  socket.on('chat-message', (msg) => appendChatMessage(msg));

  socket.on('hand-lowered', () => {
    state.handRaised = false;
    renderHandState();
    toast('The teacher lowered your hand.', 'info', 2500);
  });

  socket.on('class-ended', (msg) => {
    toast(msg.reason || 'The class has ended.', 'warn', 5000);
    setTeacherStatus('offline');
    setConnectionStatus('disconnected');
    rtc.close();
    setTimeout(() => { window.location.href = '/'; }, 1500);
  });

  socket.on('error', (msg) => {
    toast(msg.message || 'Something went wrong.', 'error');
    if (['ROOM_NOT_FOUND', 'ROOM_FULL', 'INVALID_ROOM_ID'].includes(msg.code)) {
      setTimeout(() => { window.location.href = '/'; }, 1800);
    }
  });

  // --- UI actions ------------------------------------------------------

  els.leaveBtn.addEventListener('click', () => {
    socket.send({ type: 'leave' });
    rtc.close();
    window.location.href = '/';
  });

  els.raiseHandBtn.addEventListener('click', () => {
    state.handRaised = !state.handRaised;
    socket.send({ type: 'raise-hand', raised: state.handRaised });
    renderHandState();
  });

  els.chatToggleBtn.addEventListener('click', () => setChatOpen(!state.chatOpen));
  els.chatCloseBtn.addEventListener('click', () => setChatOpen(false));

  els.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.chatInput.value.trim();
    if (!text) return;
    socket.send({ type: 'chat-message', text });
    els.chatInput.value = '';
  });

  window.addEventListener('beforeunload', () => {
    socket.send({ type: 'leave' });
    rtc.close();
  });

  els.fullscreenBtn.addEventListener('click', async () => {
    const container = els.remoteScreen.parentElement;
    if (!container) return;

    try {
      if (document.fullscreenElement === container) {
        await document.exitFullscreen();
      } else if (container.requestFullscreen) {
        await container.requestFullscreen();
      } else if (container.webkitRequestFullscreen) {
        await container.webkitRequestFullscreen();
      } else if (container.mozRequestFullScreen) {
        await container.mozRequestFullScreen();
      }
    } catch (err) {
      console.warn('Fullscreen request failed', err);
      toast('Unable to enter fullscreen mode.', 'error');
    }
  });

  els.nameGateForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = els.nameGateInput.value.trim();
    if (!name) {
      toast('Enter your name to join.', 'error');
      return;
    }
    state.myName = name.slice(0, 40);
    els.nameGate.classList.add('hidden');

    els.roomIdText.textContent = state.roomId;
    setWsStatus('connecting');
    setTeacherStatus('waiting');
    renderHandState();
    socket.connect();
  });

  // --- Init --------------------------------------------------------------

  if (!state.roomId) {
    els.nameGate.classList.add('hidden');
    toast('Enter a classroom code from the home page.', 'error');
    setTimeout(() => { window.location.href = '/'; }, 1200);
  } else {
    // Show the name-entry gate first; the socket connects only once the
    // student has typed a name and submitted the form (see handler above).
    els.nameGateRoom.textContent = state.roomId;
    els.nameGateInput.focus();
  }
})();

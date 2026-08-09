/**
 * teacher.js
 * -----------------------------------------------------------------------
 * Wires the DOM (teacher.html) to LeptoSocket (signaling) and
 * TeacherRTCManager (media). Handles:
 *   - room creation + student roster/status
 *   - microphone start/mute/unmute
 *   - screen sharing start/stop (incl. browser's native "stop sharing")
 *   - End Class
 *   - error / permission-denied messaging
 * -----------------------------------------------------------------------
 */

(function () {
  const { toast, getQueryParam, copyToClipboard } = window.Lepto;
  const { TeacherRTCManager } = window.LeptoWebRTC;

  const els = {
    wsStatus: document.getElementById('ws-status'),
    roomIdText: document.getElementById('room-id-text'),
    roomIdBtn: document.getElementById('room-id-btn'),
    studentCount: document.getElementById('student-count'),
    studentList: document.getElementById('student-list'),
    studentListEmpty: document.getElementById('student-list-empty'),
    micBtn: document.getElementById('mic-btn'),
    micStatus: document.getElementById('mic-status'),
    micIcon: document.getElementById('mic-icon'),
    screenBtn: document.getElementById('screen-btn'),
    endClassBtn: document.getElementById('end-class-btn'),
    localScreenPreview: document.getElementById('local-screen-preview'),
    screenPlaceholder: document.getElementById('screen-placeholder'),
    broadcastBadge: document.getElementById('broadcast-badge'),
    chatToggleBtn: document.getElementById('chat-toggle-btn'),
    chatUnreadBadge: document.getElementById('chat-unread-badge'),
    chatPanel: document.getElementById('chat-panel'),
    chatCloseBtn: document.getElementById('chat-close-btn'),
    chatMessages: document.getElementById('chat-messages'),
    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),
    raisedHandsCount: document.getElementById('raised-hands-count')
  };

  const state = {
    roomId: getQueryParam('room'),
    students: new Map(), // studentId -> { wsStatus, rtcStatus, raisedHand }
    micState: 'off', // "off" | "on" | "muted"
    screenSharing: false,
    chatOpen: false,
    unreadCount: 0
  };

  const socket = new window.LeptoSocket();
  const rtc = new TeacherRTCManager(socket, {
    onStudentConnectionState: (studentId, rtcStatus) => {
      const student = state.students.get(studentId);
      if (!student) return;
      student.rtcStatus = rtcStatus;
      renderStudentList();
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

  function combinedStatusLabel(student) {
    // Prefer the richer WebRTC connection state once it's available;
    // fall back to whether the student's WebSocket is simply present.
    const rtcMap = {
      new: 'connecting',
      connecting: 'connecting',
      connected: 'connected',
      disconnected: 'disconnected',
      failed: 'disconnected',
      closed: 'disconnected'
    };
    if (student.rtcStatus && rtcMap[student.rtcStatus]) return rtcMap[student.rtcStatus];
    return 'connecting';
  }

  function renderStudentList() {
    els.studentCount.textContent = state.students.size;

    if (state.students.size === 0) {
      els.studentList.innerHTML = '';
      els.studentList.appendChild(els.studentListEmpty);
      return;
    }

    els.studentList.innerHTML = '';
    for (const [studentId, student] of state.students) {
      const status = combinedStatusLabel(student);
      const styles = {
        connecting: { dot: 'bg-amber-400', text: 'text-amber-300', label: 'Connecting' },
        connected: { dot: 'bg-teal-400', text: 'text-teal-300', label: 'Connected' },
        disconnected: { dot: 'bg-red-400', text: 'text-red-300', label: 'Disconnected' }
      }[status];

      const li = document.createElement('li');
      li.className = 'py-3 flex items-center justify-between gap-3';
      li.innerHTML = `
        <span class="text-sm text-slate-300 flex items-center gap-2">
          ${student.raisedHand ? '<span class="hand-raised-badge" title="Hand raised">✋</span>' : ''}
          ${student.name || `Student ${studentId.slice(0, 8)}`}
        </span>
        <span class="flex items-center gap-3">
          ${student.raisedHand ? `<button data-lower="${studentId}" class="text-[11px] font-medium text-amber-300 hover:text-amber-200 border border-amber-500/40 bg-amber-500/10 rounded-full px-2.5 py-1">Lower hand</button>` : ''}
          <span class="flex items-center gap-1.5 text-xs font-medium ${styles.text}">
            <span class="w-2 h-2 rounded-full ${styles.dot}"></span>
            ${styles.label}
          </span>
        </span>
      `;
      els.studentList.appendChild(li);
    }

    els.studentList.querySelectorAll('[data-lower]').forEach((btn) => {
      btn.addEventListener('click', () => {
        socket.send({ type: 'lower-hand', target: btn.dataset.lower });
      });
    });

    renderRaisedHandsCount();
  }

  function renderRaisedHandsCount() {
    const count = [...state.students.values()].filter((s) => s.raisedHand).length;
    if (count > 0) {
      els.raisedHandsCount.textContent = `✋ ${count}`;
      els.raisedHandsCount.classList.remove('hidden');
    } else {
      els.raisedHandsCount.classList.add('hidden');
    }
  }

  function renderMicState() {
    const cfg = {
      off: { label: 'OFF', color: 'text-slate-500', btn: 'Start Microphone' },
      on: { label: 'ON', color: 'text-teal-300', btn: 'Mute' },
      muted: { label: 'MUTED', color: 'text-amber-300', btn: 'Unmute' }
    }[state.micState];
    els.micStatus.textContent = cfg.label;
    els.micStatus.className = `font-semibold ${cfg.color}`;
    els.micIcon.className = `w-4 h-4 ${state.micState === 'off' ? 'text-slate-500' : 'text-teal-400'}`;
    els.micBtn.lastChild.textContent = ` ${cfg.btn}`;
    renderBroadcastBadge();
  }

  function renderScreenState() {
    const btnLabel = state.screenSharing ? 'Stop Sharing' : 'Share Screen';
    els.screenBtn.lastChild.textContent = ` ${btnLabel}`;
    els.screenBtn.classList.toggle('border-teal-500', state.screenSharing);
    els.screenBtn.classList.toggle('text-teal-300', state.screenSharing);
    renderBroadcastBadge();
  }

  function renderBroadcastBadge() {
    const isLive = state.micState !== 'off' || state.screenSharing;
    els.broadcastBadge.classList.toggle('hidden', !isLive);
  }

  // --- Chat ------------------------------------------------------------

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function appendChatMessage(msg) {
    const isSelf = msg.role === 'teacher'; // this page IS the teacher
    const bubble = document.createElement('div');
    bubble.className = `chat-bubble ${isSelf ? 'self' : 'other'} ${msg.role === 'teacher' ? 'teacher-msg' : ''}`;
    const nameEl = document.createElement('div');
    nameEl.className = `text-[11px] font-semibold mb-0.5 ${msg.role === 'teacher' ? 'text-teal-300' : 'text-slate-400'}`;
    nameEl.textContent = `${msg.name} · ${formatTime(msg.timestamp)}`;
    const textEl = document.createElement('div');
    textEl.className = 'text-slate-100';
    textEl.textContent = msg.text;
    bubble.appendChild(nameEl);
    bubble.appendChild(textEl);
    els.chatMessages.appendChild(bubble);
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;

    if (!state.chatOpen && msg.role === 'student') {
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
    socket.send({ type: 'create-room', roomId: state.roomId });
  });

  socket.on('__reconnecting', () => setWsStatus('disconnected'));

  socket.on('room-created', (msg) => {
    state.roomId = msg.roomId;
    els.roomIdText.textContent = msg.roomId;
    const url = new URL(window.location.href);
    url.searchParams.set('room', msg.roomId);
    window.history.replaceState({}, '', url);
    toast('Classroom ready. Share the room code with your students.', 'success');
  });

  socket.on('student-joined', (msg) => {
    state.students.set(msg.studentId, { rtcStatus: 'new', raisedHand: false, name: msg.name || `Student ${msg.studentId.slice(0, 8)}` });
    renderStudentList();
    toast(`${msg.name || 'A student'} joined the class.`, 'info', 2500);
    rtc.addStudent(msg.studentId);
  });

  socket.on('student-left', (msg) => {
    state.students.delete(msg.studentId);
    rtc.removeStudent(msg.studentId);
    renderStudentList();
  });

  socket.on('student-hand-status', (msg) => {
    const student = state.students.get(msg.studentId);
    if (!student) return;
    student.raisedHand = msg.raised;
    renderStudentList();
    if (msg.raised) toast(`${student.name || 'A student'} raised their hand.`, 'info', 3000);
  });

  socket.on('chat-history', (msg) => {
    els.chatMessages.innerHTML = '';
    (msg.messages || []).forEach(appendChatMessage);
  });

  socket.on('chat-message', (msg) => appendChatMessage(msg));

  socket.on('error', (msg) => {
    toast(msg.message || 'Something went wrong.', 'error');
    console.error('[server error]', msg);
  });

  // --- Mic / screen actions ------------------------------------------

  els.micBtn.addEventListener('click', async () => {
    try {
      if (state.micState === 'off') {
        await rtc.startMic();
        state.micState = 'on';
        toast('Microphone is live.', 'success', 2000);
      } else if (state.micState === 'on') {
        rtc.setMicEnabled(false);
        state.micState = 'muted';
      } else {
        rtc.setMicEnabled(true);
        state.micState = 'on';
      }
      renderMicState();
    } catch (err) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        toast('Microphone permission is required to speak.', 'error');
      } else if (err.name === 'NotFoundError') {
        toast('No microphone was found on this device.', 'error');
      } else {
        toast('Could not start the microphone.', 'error');
      }
      console.error(err);
    }
  });

  els.screenBtn.addEventListener('click', async () => {
    try {
      if (!state.screenSharing) {
        const stream = await rtc.startScreenShare(() => {
          // Called if the user stops sharing via the browser's native control.
          state.screenSharing = false;
          renderScreenState();
          els.localScreenPreview.classList.add('hidden');
          els.screenPlaceholder.classList.remove('hidden');
          toast('Screen sharing stopped.', 'warn');
        });
        els.localScreenPreview.srcObject = stream;
        els.localScreenPreview.classList.remove('hidden');
        els.screenPlaceholder.classList.add('hidden');
        state.screenSharing = true;
        toast('Screen sharing started.', 'success', 2000);
      } else {
        rtc.stopScreenShare();
        state.screenSharing = false;
        els.localScreenPreview.classList.add('hidden');
        els.screenPlaceholder.classList.remove('hidden');
        toast('Screen sharing stopped.', 'info', 2000);
      }
      renderScreenState();
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        toast('Screen sharing permission was denied.', 'error');
      } else {
        toast('Could not start screen sharing.', 'error');
      }
      console.error(err);
    }
  });

  els.roomIdBtn.addEventListener('click', async () => {
    if (!state.roomId) return;
    const ok = await copyToClipboard(state.roomId);
    toast(ok ? 'Room code copied.' : state.roomId, ok ? 'success' : 'info', 1800);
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

  els.endClassBtn.addEventListener('click', () => {
    if (!confirm('End the class for all students?')) return;
    socket.send({ type: 'end-class' });
    rtc.closeAll();
    toast('Class ended.', 'info');
    setTimeout(() => { window.location.href = '/'; }, 800);
  });

  window.addEventListener('beforeunload', () => {
    socket.send({ type: 'leave' });
    rtc.closeAll();
  });

  // --- Init --------------------------------------------------------------

  if (!state.roomId) {
    toast('No room specified. Redirecting…', 'error');
    setTimeout(() => { window.location.href = '/'; }, 1200);
  } else {
    els.roomIdText.textContent = state.roomId;
    setWsStatus('connecting');
    renderMicState();
    renderScreenState();
    socket.connect();
  }
})();

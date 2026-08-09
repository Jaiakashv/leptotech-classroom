/**
 * common.js
 * Small shared helpers used by index.html, teacher.js and student.js.
 * No frameworks - just plain functions attached to `window.Lepto`.
 */

(function () {
  function getQueryParam(name) {
    const params = new URLSearchParams(window.location.search);
    return params.get(name);
  }

  function normalizeRoomId(raw) {
    return (raw || '').trim().toUpperCase();
  }

  /**
   * Shows a small toast message in the fixed toast container that every
   * page includes (`<div id="toast-container">`).
   * type: "info" | "success" | "error" | "warn"
   */
  function toast(message, type = 'info', timeoutMs = 4000) {
    const container = document.getElementById('toast-container');
    if (!container) {
      console.log(`[toast:${type}] ${message}`);
      return;
    }

    const colors = {
      info: 'bg-slate-800 border-slate-600 text-slate-100',
      success: 'bg-teal-900/80 border-teal-500 text-teal-100',
      error: 'bg-red-900/80 border-red-500 text-red-100',
      warn: 'bg-amber-900/80 border-amber-500 text-amber-100'
    };

    const el = document.createElement('div');
    el.className = `toast border rounded-lg px-4 py-3 shadow-lg text-sm max-w-sm ${colors[type] || colors.info}`;
    el.textContent = message;
    container.appendChild(el);

    setTimeout(() => {
      el.style.transition = 'opacity 0.3s ease';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, timeoutMs);
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Generates a client-side "hint" room ID purely for the CREATE CLASS
   * redirect on the landing page. The server is the source of truth and
   * will assign the real room ID when the teacher page connects and
   * sends `create-room` - this just gives a nice-looking URL immediately.
   */
  function generateClientRoomIdHint() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 5; i++) suffix += chars[Math.floor(Math.random() * chars.length)];
    return `MERN-${suffix}`;
  }

  window.Lepto = {
    getQueryParam,
    normalizeRoomId,
    toast,
    copyToClipboard,
    generateClientRoomIdHint
  };
})();

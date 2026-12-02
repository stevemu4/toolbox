(() => {
  'use strict';
  if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl || !['/', '/network/', '/instagram/', '/wechat/'].includes(location.pathname)) return;
  // No production events from development, previews, or the private dashboard.
  if (location.hostname !== 'tools.auspex-ai.cn') return;
  let visitor;
  try {
    const key = 'toolbox-visitor-v1', old = JSON.parse(localStorage.getItem(key) || 'null');
    visitor = old && old.expires > Date.now() && /^[a-f0-9-]{36}$/.test(old.id) ? old.id : crypto.randomUUID();
    if (!old || visitor !== old.id) localStorage.setItem(key, JSON.stringify({ id: visitor, expires: Date.now() + 30 * 86400000 }));
  } catch { return; } // Storage disabled: skip tracking rather than inflate unique visitors.
  let queue = [], busy = false, sending = null, timer, run;
  const event = (type, id = crypto.randomUUID()) => ({ type, id, path: location.pathname, at: Date.now() });
  function flush() {
    clearTimeout(timer);
    if (busy || sending || !queue.length) return sending || Promise.resolve();
    const batch = queue.splice(0, 20);
    sending = fetch('/api/analytics/collect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitor, events: batch }), credentials: 'omit', keepalive: true, signal: AbortSignal.timeout(3000) })
      .then(response => { if (!response.ok && response.status >= 500) queue.unshift(...batch); })
      .catch(() => { queue.unshift(...batch); })
      .finally(() => { sending = null; });
    return sending;
  }
  const schedule = () => { clearTimeout(timer); if (!busy) timer = setTimeout(flush, 1500); };
  window.toolboxAnalytics = Object.freeze({
    async begin() {
      clearTimeout(timer); busy = true; run = crypto.randomUUID();
      // Let any earlier pageview request settle before measuring network throughput.
      if (sending) await sending;
      queue.push(event('speed_start', run));
    },
    end(outcome) {
      if (!run) return;
      const type = { complete: 'speed_complete', failed: 'speed_failed', cancel: 'speed_cancel' }[outcome];
      if (type) queue.push(event(type, run));
      run = null; busy = false; schedule();
    },
  });
  queue.push(event('pageview')); schedule();
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    if (run) { queue.push(event('speed_cancel', run)); run = null; }
    if (queue.length) {
      const payload = JSON.stringify({ visitor, events: queue.slice(0, 20) });
      if (navigator.sendBeacon('/api/analytics/collect', new Blob([payload], { type: 'application/json' }))) queue = [];
    }
  });
  window.addEventListener('pageshow', e => { if (e.persisted) { busy = false; queue.push(event('pageview')); schedule(); } });
})();

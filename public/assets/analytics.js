(() => {
  'use strict';
  if (location.hostname !== 'tools.auspex-ai.cn' || navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
  if (!['/', '/network/', '/wechat/'].includes(location.pathname)) return;
  const MAX_QUEUE = 200;
  let visitor;
  try {
    const key = 'toolbox-visitor-v1';
    const stored = localStorage.getItem(key);
    let old;
    try { old = JSON.parse(stored); } catch {}
    const valid = old && old.expires > Date.now() && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(old.id);
    visitor = valid ? old.id : crypto.randomUUID();
    if (!valid) localStorage.setItem(key, JSON.stringify({ id: visitor, expires: Date.now() + 30 * 86400000 }));
  } catch { return; }

  const queue = [];
  let sending, timer, run;
  let failures = 0;
  let away = false;
  const event = (type, id = crypto.randomUUID()) => ({ type, id, path: location.pathname, at: Date.now() });
  function enqueue(item) {
    if (queue.length < MAX_QUEUE) queue.push(item);
  }
  // A 429 for yesterday must not discard today's events. Use the same Shanghai
  // day boundary for regular requests, retries and page-exit beacons.
  function batchSize() {
    const day = e => Math.floor((e.at + 8 * 3600000) / 86400000);
    const first = day(queue[0]);
    let n = 1;
    while (n < 20 && n < queue.length && day(queue[n]) === first) n++;
    return n;
  }
  function schedule() {
    clearTimeout(timer);
    if (!run && !away && queue.length && failures < 4) timer = setTimeout(flush, 1500 * 2 ** failures);
  }
  async function flush() {
    if (run || away || sending || !queue.length) return sending;
    const batch = queue.splice(0, batchSize());
    const send = async () => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timeout = controller ? setTimeout(() => controller.abort(), location.pathname === '/network/' ? 3000 : 10000) : null;
      try {
        const response = await fetch('/api/analytics/collect', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ visitor, events: batch }), credentials: 'omit', keepalive: true,
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (response.status >= 500) throw Error();
        // Read the acknowledgement before releasing the retry timer.
        if (response.ok && response.json && !(await response.json()).ok) throw Error('unconfirmed');
        failures = 0;
      } catch {
        if (!away) {
          queue.unshift(...batch);
          if (queue.length > MAX_QUEUE) queue.length = MAX_QUEUE;
          failures++;
        }
      } finally {
        if (timeout !== null) clearTimeout(timeout);
      }
    };
    sending = send();
    await sending;
    sending = undefined;
    schedule();
  }
  window.toolboxAnalytics = Object.freeze({
    async begin() {
      clearTimeout(timer);
      if (!run) {
        run = crypto.randomUUID();
        enqueue(event('speed_start', run));
      }
      if (sending) await sending;
    },
    end(outcome) {
      if (!run) return;
      const type = { complete: 'speed_complete', failed: 'speed_failed', cancel: 'speed_cancel' }[outcome];
      if (type) enqueue(event(type, run));
      run = undefined;
      failures = 0;
      schedule();
    },
  });
  enqueue(event('pageview'));
  schedule();
  window.addEventListener('online', () => { failures = 0; schedule(); });
  window.addEventListener('pagehide', () => {
    away = true;
    clearTimeout(timer);
    if (run) { enqueue(event('speed_cancel', run)); run = undefined; }
    while (queue.length) {
      const events = queue.slice(0, batchSize());
      const payload = new Blob([JSON.stringify({ visitor, events })], { type: 'application/json' });
      if (!navigator.sendBeacon?.('/api/analytics/collect', payload)) break;
      queue.splice(0, events.length);
    }
  });
  window.addEventListener('pageshow', eventInfo => {
    if (eventInfo.persisted) {
      away = false;
      failures = 0;
      enqueue(event('pageview'));
      schedule();
    }
  });
})();

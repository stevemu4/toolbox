// Only fixed events and counts; never pass URLs, usernames or media to this module.
export function createInstagramAnalytics(env = globalThis) {
  const noop = { start: () => null, finish: () => {} };
  let visitor;
  try {
    if (env.location.hostname !== 'tools.auspex-ai.cn' || env.location.pathname !== '/instagram/' || env.navigator.doNotTrack === '1' || env.navigator.globalPrivacyControl) return noop;
    const key = 'toolbox-visitor-v1', old = JSON.parse(env.localStorage.getItem(key) || 'null');
    visitor = old && old.expires > Date.now() && /^[a-f0-9-]{36}$/.test(old.id) ? old.id : env.crypto.randomUUID();
    if (!old || visitor !== old.id) env.localStorage.setItem(key, JSON.stringify({ id: visitor, expires: Date.now() + 30 * 86400000 }));
  } catch { return noop; }
  const endpoint = 'https://tools.auspex-ai.cn/api/analytics/collect';
  let queue = [], timer, sending = false, retries = 0, away = false;
  const active = new Map();
  const event = (type, id, photos) => ({ type, id, path: '/instagram/', at: Date.now(), ...(photos === undefined ? {} : { photos }) });
  // A 429 for yesterday must not discard today's events. Use the same Shanghai
  // day boundary for regular requests, retries and page-exit beacons.
  function batchSize() {
    const day = e => Math.floor((e.at + 8 * 3600000) / 86400000);
    const first = day(queue[0]);
    let n = 1;
    while (n < 20 && n < queue.length && day(queue[n]) === first) n++;
    return n;
  }
  function schedule() { env.clearTimeout(timer); if (!away && !active.size && queue.length && retries < 3) timer = env.setTimeout(flush, 1200 * (retries + 1)); }
  function push(e) { if (queue.length < 200) queue.push(e); schedule(); }
  async function flush() {
    env.clearTimeout(timer); if (away || sending || active.size || !queue.length) return;
    const batch = queue.splice(0, batchSize()); sending = true;
    const controller = typeof env.AbortController === 'function' ? new env.AbortController() : null;
    const timeout = controller ? env.setTimeout(() => controller.abort(), 10000) : null;
    try {
      const response = await env.fetch(endpoint, { method: 'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify({ visitor, events: batch }), credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true, ...(controller ? { signal: controller.signal } : {}) });
      if (!response.ok && response.status >= 500) throw Error('retry');
      // Read the acknowledgement before releasing the retry timer.
      if (response.ok && response.json && !(await response.json()).ok) throw Error('unconfirmed');
      retries = 0;
    } catch {
      if (!away) {
        queue.unshift(...batch);
        if (queue.length > 200) queue.length = 200;
        retries++;
      }
    } finally {
      if (timeout !== null) env.clearTimeout(timeout);
      sending = false;
      schedule();
    }
  }
  function finish(kind, outcome, id, photos) {
    if (!id || active.get(id) !== kind || !({ parse: ['success','failed','cancel'], download: ['ready','failed','cancel'] }[kind] || []).includes(outcome)) return;
    active.delete(id);
    push(event(`instagram_${kind}_${outcome}`, id, outcome === 'success' || outcome === 'ready' ? photos : undefined));
  }
  env.addEventListener('pagehide', () => {
    if (away) return;
    away = true;
    for (const [id, kind] of active) finish(kind, 'cancel', id);
    env.clearTimeout(timer);
    // A simple CORS request needs no preflight while the page is closing.
    while (queue.length) {
      const batch = queue.slice(0, batchSize());
      try { if (!env.navigator.sendBeacon(endpoint, new Blob([JSON.stringify({visitor, events:batch})], {type:'text/plain;charset=UTF-8'}))) break; } catch { break; }
      queue.splice(0, batch.length);
    }
  });
  env.addEventListener('pageshow', e => { if (e.persisted) { away = false; retries = 0; push(event('pageview', env.crypto.randomUUID())); } });
  push(event('pageview', env.crypto.randomUUID()));
  return {
    start(kind) {
      if (!['parse','download'].includes(kind)) return null;
      try { const id = env.crypto.randomUUID(); active.set(id,kind); retries = 0; push(event(`instagram_${kind}_start`,id)); return id; } catch { return null; }
    },
    finish,
  };
}
export const instagramAnalytics = createInstagramAnalytics();

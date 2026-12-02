import { createHash, timingSafeEqual } from 'node:crypto';

const DAY = 86400000;
export const instagramOrigin = 'https://instagram-photo-test-fiora.stevemu4.chatgpt.site';
const instagramMetrics = { instagram_parse_start: 'parseStarted', instagram_parse_success: 'parseSucceeded', instagram_parse_failed: 'parseFailed', instagram_parse_cancel: 'parseCancelled', instagram_download_start: 'downloadStarted', instagram_download_ready: 'downloadReady', instagram_download_failed: 'downloadFailed', instagram_download_cancel: 'downloadCancelled' };
const emptyInstagram = () => Object.fromEntries([...Object.values(instagramMetrics), 'photosFound', 'photosReady'].map(k => [k, 0]));
const types = new Set(['pageview', 'speed_start', 'speed_complete', 'speed_failed', 'speed_cancel', ...Object.keys(instagramMetrics)]);
const countType = type => type === 'instagram_parse_success' || type === 'instagram_download_ready';
const paths = { '/': 'home', '/network/': 'network', '/instagram/': 'instagram', '/wechat/': 'wechat' };
const names = Object.fromEntries(Object.entries(paths).map(([path, name]) => [name, path]));
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = text => createHash('sha256').update(text).digest('hex');
export const dayKey = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export function publicOrigin(request) {
  // EdgeOne's Node adapter supplies the public hostname separately from its internal URL.
  const forwarded = request.headers.get('eo-pages-host');
  const ownHost = host => host === 'tools.auspex-ai.cn' || host === 'fiora-toolbox-nomuq780.edgeone.dev' || /^fiora-toolbox-dp[a-z0-9]+\.edgeone\.dev$/.test(host);
  if (forwarded) return ownHost(forwarded) ? `https://${forwarded}` : null;
  const url = new URL(request.url);
  return ownHost(url.hostname) || ['127.0.0.1', 'localhost'].includes(url.hostname) ? url.origin : null;
}

async function boundedBody(request) {
  if (Number(request.headers.get('content-length')) > 8192) throw new Error('body');
  // EdgeOne parses JSON into request.body and retains the original bytes here.
  if (Buffer.isBuffer(request._rawBodyBuffer)) {
    if (request._rawBodyBuffer.length > 8192) throw new Error('body');
    return JSON.parse(request._rawBodyBuffer.toString('utf8'));
  }
  const reader = request.body?.getReader?.();
  if (!reader) throw new Error('body');
  let size = 0, text = ''; const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 8192) throw new Error('body');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { await reader.cancel().catch(() => {}); }
}

export function makeAnalytics(store, { adminHash, now = Date.now } = {}) {
  return async request => {
    const url = new URL(request.url);
    const expected = publicOrigin(request), origin = request.headers.get('origin');
    const collect = url.pathname === '/api/analytics/collect';
    const sites = !!expected && origin === instagramOrigin;
    // CORS applies only to telemetry collection, never the password-protected report.
    const reply = (value, status = 200) => {
      const response = json(value, status);
      if (collect && sites) {
        response.headers.set('Access-Control-Allow-Origin', instagramOrigin);
        response.headers.set('Vary', 'Origin');
      }
      return response;
    };
    try {
      if (collect && request.method === 'OPTIONS') {
        const headers = (request.headers.get('access-control-request-headers') || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
        if (!sites || request.headers.get('access-control-request-method') !== 'POST' || headers.some(h => h !== 'content-type')) return reply({ error: '来源不允许' }, 403);
        const response = reply({ ok: true });
        response.headers.set('Access-Control-Allow-Methods', 'POST');
        response.headers.set('Access-Control-Allow-Headers', 'Content-Type');
        response.headers.set('Access-Control-Max-Age', '600');
        return response;
      }
      if (url.pathname === '/api/analytics/collect' && request.method === 'POST') {
        if (!expected || (origin !== expected && !sites)) return reply({ error: '来源不允许' }, 403);
        if (request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1') return reply({ ok: true, ignored: true });
        let body; try { body = await boundedBody(request); } catch { return reply({ error: '请求无效' }, 400); }
        if (!uuid.test(body?.visitor) || !Array.isArray(body.events) || !body.events.length || body.events.length > 20) return reply({ error: '事件无效' }, 400);
        const timestamp = now();
        if (body.events.some(e => !e || !types.has(e.type) || !Object.hasOwn(paths, e.path) || !uuid.test(e.id) || !Number.isFinite(e.at) || e.at < timestamp - DAY || e.at > timestamp + 60000 || (sites && e.path !== '/instagram/') || (e.type.startsWith('speed_') && e.path !== '/network/') || (Object.hasOwn(instagramMetrics, e.type) && e.path !== '/instagram/') || (countType(e.type) && (!Number.isInteger(e.photos) || e.photos < 0 || e.photos > (e.type === 'instagram_parse_success' ? 100 : 1000))) || (!countType(e.type) && e.photos !== undefined))) return reply({ error: '事件无效' }, 400);
        // Store only an irreversible browser ID and allowlisted event fields. Never store IPs, URLs, referrers or speed results.
        const visitor = hash('toolbox-analytics-v1:' + body.visitor).slice(0, 32);
        const count = await store.list({ prefix: `events/${dayKey(timestamp)}/${visitor}/`, limit: 201, consistency: 'strong' });
        if (count.blobs.length >= 200) return reply({ error: '今日统计已达到上限' }, 429);
        await Promise.all(body.events.map(async e => {
          const key = `events/${dayKey(Math.min(timestamp, e.at))}/${visitor}/${e.type}/${paths[e.path]}/${e.id}`;
          // Keep the original immutable event key: retried IDs cannot change photo counts.
          try { await store.set(key, countType(e.type) ? JSON.stringify({ photos: e.photos }) : '1', { onlyIfNew: true }); }
          catch (error) { if (error.code !== 'PRECONDITION_FAILED') throw error; }
        }));
        return reply({ ok: true });
      }
      if (url.pathname === '/api/analytics/report' && request.method === 'GET') {
        if (!/^[a-f0-9]{64}$/.test(adminHash || '')) return json({ error: '统计看板尚未配置' }, 503);
        const token = request.headers.get('authorization') || '';
        const candidate = hash(token.startsWith('Bearer ') ? token.slice(7) : '');
        if (!timingSafeEqual(Buffer.from(candidate), Buffer.from(adminHash))) return json({ error: '查看密码不正确' }, 401);
        const days = Number(url.searchParams.get('days') || '7');
        if (![1, 7, 30].includes(days)) return json({ error: '时间范围无效' }, 400);
        const timestamp = now();
        const daily = Array.from({ length: days }, (_, i) => ({ date: dayKey(timestamp - (days - 1 - i) * DAY), visitors: new Set(), pageviews: 0, starts: 0, completed: 0, failed: 0, cancelled: 0, instagram: emptyInstagram() }));
        const photoReads = [];
        const unique = new Set(), pages = new Map(); let partial = false;
        // Cap report work; an explicit partial flag prevents a large site appearing to have exact totals.
        for (let i = 0; i < daily.length; i += 4) {
          await Promise.all(daily.slice(i, i + 4).map(async row => {
            const { blobs } = await store.list({ prefix: `events/${row.date}/`, limit: 10001, consistency: 'strong' });
            if (blobs.length > 10000) partial = true;
            for (const { key } of blobs.slice(0, 10000)) {
              const [, , visitor, type, page] = key.split('/');
              if (!types.has(type) || !names[page]) continue;
              if (type === 'pageview') {
                row.pageviews++; row.visitors.add(visitor); unique.add(visitor);
                const item = pages.get(page) || { path: names[page], pageviews: 0, visitors: new Set() };
                item.pageviews++; item.visitors.add(visitor); pages.set(page, item);
              } else if (Object.hasOwn(instagramMetrics, type)) {
                row.instagram[instagramMetrics[type]]++;
                if (countType(type)) photoReads.push({ key, row, type });
              } else row[{ speed_start: 'starts', speed_complete: 'completed', speed_failed: 'failed', speed_cancel: 'cancelled' }[type]]++;
            }
          }));
        }
        // Bound per-report work and keep concurrent Blob reads small.
        if (photoReads.length > 1000) partial = true;
        const reads = photoReads.slice(0, 1000); let next = 0;
        await Promise.all(Array.from({ length: Math.min(8, reads.length) }, async () => {
          while (next < reads.length) {
            const {key, row, type} = reads[next++];
            try {
              const value = await store.get(key, {type:'json', consistency:'strong'});
              if (!Number.isInteger(value?.photos) || value.photos < 0 || value.photos > 1000) { partial = true; continue; }
              row.instagram[type === 'instagram_parse_success' ? 'photosFound' : 'photosReady'] += value.photos;
            } catch { partial = true; }
          }
        }));
        const rows = daily.map(r => ({ ...r, visitors: r.visitors.size }));
        const instagram = emptyInstagram();
        for (const row of rows) for (const name of Object.keys(instagram)) instagram[name] += row.instagram[name];
        const totals = { visitors: unique.size, pageviews: 0, starts: 0, completed: 0, failed: 0, cancelled: 0 };
        for (const r of rows) for (const key of ['pageviews', 'starts', 'completed', 'failed', 'cancelled']) totals[key] += r[key];
        return json({ days, timezone: 'Asia/Shanghai', generatedAt: new Date(timestamp).toISOString(), totals, instagram, daily: rows, pages: [...pages.values()].map(p => ({ ...p, visitors: p.visitors.size })).sort((a, b) => b.pageviews - a.pageviews), partial });
      }
      return json({ error: '接口不存在或方法不支持' }, 404);
    } catch { return reply({ error: '统计暂不可用，请稍后重试' }, 503); }
  };
}

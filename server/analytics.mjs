import { publicOrigin, boundedBody } from './request.mjs';
export { publicOrigin } from './request.mjs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const DAY = 86400000;
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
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

export function hashAdminSecret(secret) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(secret, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function isConfiguredAdminHash(value) {
  if (typeof value !== 'string') return false;
  return /^[a-f0-9]{64}$/.test(value) || /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(value);
}

function verifyAdminSecret(candidate, expected) {
  if (!isConfiguredAdminHash(expected) || !candidate) return false;
  if (expected.startsWith('scrypt$')) {
    const [, salt, keyHex] = expected.split('$');
    const derived = scryptSync(candidate, salt, 32);
    const target = Buffer.from(keyHex, 'hex');
    return derived.length === target.length && timingSafeEqual(derived, target);
  }
  const hashed = Buffer.from(hash(candidate));
  const target = Buffer.from(expected);
  return hashed.length === target.length && timingSafeEqual(hashed, target);
}

async function listBounded(store, prefix, maxKeys) {
  const blobs = [];
  let cursor;
  let truncated = false;
  while (blobs.length < maxKeys + 1) {
    const remaining = maxKeys + 1 - blobs.length;
    const page = await store.list({
      prefix,
      limit: remaining,
      consistency: 'strong',
      ...(cursor ? { cursor } : {}),
    });
    const batch = Array.isArray(page?.blobs) ? page.blobs : [];
    for (const item of batch) {
      blobs.push(item);
      if (blobs.length >= maxKeys + 1) break;
    }
    const next = page?.cursor || page?.nextCursor || (page?.hasMore ? page?.lastKey : null);
    if (!next || next === cursor || !batch.length) {
      if (page?.hasMore || page?.truncated) truncated = true;
      break;
    }
    cursor = next;
  }
  if (blobs.length > maxKeys) {
    truncated = true;
    blobs.length = maxKeys;
  }
  return { blobs, truncated };
}



async function putNew(store, key, value) {
  try {
    await store.set(key, JSON.stringify(value), { onlyIfNew: true });
    return true;
  } catch (error) {
    if (error.code === 'PRECONDITION_FAILED') return false;
    throw error;
  }
}

const strongJSON = { type: 'json', consistency: 'strong' };

// Each immutable revision reserves a batch against the last committed set.
// A conditional-write conflict means another EdgeOne instance won that revision.
async function reserveDay(store, day, visitor, events) {
  const limit = 200;
  const eventPrefix = `events/${day}/${visitor}/`;
  const quotaPrefix = `quota/${day}/${visitor}/`;
  const revisions = await listBounded(store, quotaPrefix, limit);
  let revision = revisions.blobs.length;
  let keys;
  if (revision) {
    keys = await store.get(quotaPrefix + revision, strongJSON);
  } else {
    const existing = await listBounded(store, eventPrefix, limit);
    if (existing.truncated) return false;
    keys = existing.blobs.map(item => item.key.slice(eventPrefix.length));
  }
  for (;;) {
    if (!Array.isArray(keys)) throw Error('Unreadable quota revision');
    const next = new Set([...keys, ...events.keys()]);
    if (next.size > limit) return false;
    if (next.size === keys.length) break;
    const key = quotaPrefix + (++revision);
    if (await putNew(store, key, [...next])) break;
    keys = await store.get(key, strongJSON);
  }
  // Also replay previously reserved events if their original write was interrupted.
  await Promise.all([...events].map(([suffix, value]) => putNew(store, eventPrefix + suffix, value)));
  return true;
}

async function authorizeReport(store, secret, adminHash, timestamp) {
  const window = Math.floor(timestamp / AUTH_WINDOW_MS);
  const prefix = 'auth-failures/' + window + '/';
  const [current, previous] = await Promise.all([
    listBounded(store, prefix, AUTH_MAX_FAILURES),
    listBounded(store, 'auth-failures/' + (window - 1) + '/', AUTH_MAX_FAILURES),
  ]);
  const times = await Promise.all(previous.blobs.map(item => store.get(item.key, strongJSON)));
  const recent = times.filter(at => at > timestamp - AUTH_WINDOW_MS).length;
  let slot = current.blobs.length;
  if (slot + recent >= AUTH_MAX_FAILURES) return 429;
  if (verifyAdminSecret(secret, adminHash)) return 200;
  while (slot + recent < AUTH_MAX_FAILURES) {
    if (await putNew(store, prefix + slot, timestamp)) return 401;
    slot++;
  }
  return 429;
}

export function makeAnalytics(store, { adminHash, now = Date.now } = {}) {
  return async request => {
    const url = new URL(request.url);
    const expected = publicOrigin(request), origin = request.headers.get('origin');
    try {
      if (url.pathname === '/api/analytics/collect' && request.method === 'OPTIONS') return json({ error: '来源不允许' }, 403);
      if (url.pathname === '/api/analytics/collect' && request.method === 'POST') {
        if (!expected || origin !== expected) return json({ error: '来源不允许' }, 403);
        if (request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1') return json({ ok: true, ignored: true });
        let body; try { body = await boundedBody(request); } catch { return json({ error: '请求无效' }, 400); }
        if (!uuid.test(body?.visitor) || !Array.isArray(body.events) || !body.events.length || body.events.length > 20) return json({ error: '事件无效' }, 400);
        const timestamp = now();
        if (body.events.some(e => !e || !types.has(e.type) || !Object.hasOwn(paths, e.path) || !uuid.test(e.id) || !Number.isFinite(e.at) || e.at < timestamp - DAY || e.at > timestamp + 60000 || (e.type.startsWith('speed_') && e.path !== '/network/') || (Object.hasOwn(instagramMetrics, e.type) && e.path !== '/instagram/') || (countType(e.type) && (!Number.isInteger(e.photos) || e.photos < 0 || e.photos > (e.type === 'instagram_parse_success' ? 100 : 1000))) || (!countType(e.type) && e.photos !== undefined))) return json({ error: '事件无效' }, 400);
        // Store only an irreversible browser ID and allowlisted event fields. Never store IPs, URLs, referrers or speed results.
        const visitor = hash('toolbox-analytics-v1:' + body.visitor).slice(0, 32);
        // Enforce the 200-event daily cap against every Shanghai day partition targeted by this batch.
        const eventsByDay = new Map();
        for (const e of body.events) {
          const day = dayKey(Math.min(timestamp, e.at));
          const events = eventsByDay.get(day) || new Map();
          const suffix = `${e.type}/${paths[e.path]}/${e.id}`;
          if (!events.has(suffix)) events.set(suffix, countType(e.type) ? { photos: e.photos } : 1);
          eventsByDay.set(day, events);
        }
        for (const [day, events] of eventsByDay) {
          if (!await reserveDay(store, day, visitor, events)) return json({ error: '今日统计已达到上限' }, 429);
        }
        return json({ ok: true });
      }
      if (url.pathname === '/api/analytics/report' && request.method === 'GET') {
        if (!isConfiguredAdminHash(adminHash)) return json({ error: '统计看板尚未配置' }, 503);
        const timestamp = now();
        const token = request.headers.get('authorization') || '';
        const secret = token.startsWith('Bearer ') ? token.slice(7) : '';
        const status = await authorizeReport(store, secret, adminHash, timestamp);
        if (status === 429) return json({ error: '尝试次数过多，请稍后再试' }, 429);
        if (status === 401) return json({ error: '查看密码不正确' }, 401);
        const days = Number(url.searchParams.get('days') || '7');
        if (![1, 7, 30].includes(days)) return json({ error: '时间范围无效' }, 400);
        const daily = Array.from({ length: days }, (_, i) => ({ date: dayKey(timestamp - (days - 1 - i) * DAY), visitors: new Set(), pageviews: 0, starts: 0, completed: 0, failed: 0, cancelled: 0, instagram: emptyInstagram() }));
        const photoReads = [];
        const unique = new Set(), pages = new Map(); let partial = false;
        // Cap report work; an explicit partial flag prevents a large site appearing to have exact totals.
        for (let i = 0; i < daily.length; i += 4) {
          await Promise.all(daily.slice(i, i + 4).map(async row => {
            const { blobs, truncated } = await listBounded(store, `events/${row.date}/`, 10000);
            if (truncated) partial = true;
            for (const { key } of blobs) {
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
            const { key, row, type } = reads[next++];
            try {
              const value = await store.get(key, { type: 'json', consistency: 'strong' });
              const maxPhotos = type === 'instagram_parse_success' ? 100 : 1000;
              if (!Number.isInteger(value?.photos) || value.photos < 0 || value.photos > maxPhotos) { partial = true; continue; }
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
    } catch { return json({ error: '统计暂不可用，请稍后重试' }, 503); }
  };
}

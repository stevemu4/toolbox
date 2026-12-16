import { timedStore, buildReport } from './analytics-report.mjs';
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
    if (!Array.isArray(page?.blobs)) throw Error('Invalid list response');
    const batch = page.blobs;
    for (const item of batch) {
      blobs.push(item);
      if (blobs.length >= maxKeys + 1) break;
    }
    const next = page?.cursor || page?.nextCursor || (page?.hasMore ? page?.lastKey : null);
    if (!next || next === cursor || !batch.length) {
      if (next || page?.hasMore || page?.truncated) truncated = true;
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
  if (revisions.truncated) throw Error('Incomplete quota history');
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

export function makeAnalytics(store, { adminHash, now = Date.now, reportBudgetMs = 12000 } = {}) {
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
          // A validated timestamp (including up to 60s of clock skew) must map to
          // the same quota and immutable event key, even when a retry crosses midnight.
          const day = dayKey(e.at);
          const events = eventsByDay.get(day) || new Map();
          const suffix = `${e.type}/${paths[e.path]}/${e.id}`;
          if (!events.has(suffix)) events.set(suffix, countType(e.type) ? { photos: e.photos } : 1);
          eventsByDay.set(day, events);
        }
        // Legacy clients can send multiple days at once. Keep unchanged 429/503
        // semantics while allowing unaffected days to complete in the same request.
        const partitions = [];
        for (const date of [...eventsByDay.keys()].sort()) {
          const events = eventsByDay.get(date);
          const result = { date, accepted: 0, limited: 0, unconfirmed: 0 };
          try {
            if (await reserveDay(store, date, visitor, events)) result.accepted = events.size;
            else result.limited = events.size;
          } catch {
            // Some immutable writes may have committed; replaying them is safe.
            result.unconfirmed = events.size;
          }
          partitions.push(result);
        }
        if (partitions.some(p => p.unconfirmed)) return json({ error: '部分日期暂未确认，请重试', partitions }, 503);
        if (partitions.some(p => p.limited)) return json({ error: '部分日期统计已达到上限', partitions }, 429);
        return json({ ok: true, partitions });
      }
      if (url.pathname === '/api/analytics/report' && request.method === 'GET') {
        if (!isConfiguredAdminHash(adminHash)) return json({ error: '统计看板尚未配置' }, 503);
        const timestamp = now();
        const token = request.headers.get('authorization') || '';
        const secret = token.startsWith('Bearer ') ? token.slice(7) : '';
        const bounded = timedStore(store, reportBudgetMs);
        const status = await authorizeReport(bounded, secret, adminHash, timestamp);
        if (status === 429) return json({ error: '尝试次数过多，请稍后再试' }, 429);
        if (status === 401) return json({ error: '查看密码不正确' }, 401);
        const days = Number(url.searchParams.get('days') || '7');
        if (![1, 7, 30].includes(days)) return json({ error: '时间范围无效' }, 400);
        const daily = Array.from({ length: days }, (_, i) => ({ date: dayKey(timestamp - (days - 1 - i) * DAY), visitors: new Set(), pageviews: 0, starts: 0, completed: 0, failed: 0, cancelled: 0, instagram: emptyInstagram() }));
        const data = await buildReport(bounded, { daily, instagram: emptyInstagram(), names, instagramMetrics, listBounded });
        return json({ days, timezone: 'Asia/Shanghai', generatedAt: new Date(timestamp).toISOString(), ...data });
      }
      return json({ error: '接口不存在或方法不支持' }, 404);
    } catch { return json({ error: '统计暂不可用，请稍后重试' }, 503); }
  };
}

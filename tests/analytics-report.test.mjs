import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeAnalytics, dayKey } from '../server/analytics.mjs';

const time = Date.parse('2026-12-10T16:00:30.000Z');
const days = [dayKey(time - 86400000), dayKey(time)];
const adminHash = createHash('sha256').update('test').digest('hex');
function setup({ reportBudgetMs } = {}) {
  const keys = new Map(), reads = [];
  function add(date, count, type, value) {
    for (let i = 0; i < count; i++) {
      keys.set(`events/${date}/v${i}/${type}/instagram/${i}`, value);
    }
  }
  const store = {
    async list({ prefix, limit }) {
      return { blobs: [...keys.keys()].filter(k => k.startsWith(prefix)).slice(0, limit).map(key => ({ key })) };
    },
    async get(k) { reads.push(k); return keys.get(k); },
  };
  const api = makeAnalytics(store, { adminHash, now: () => time, reportBudgetMs });
  async function report(range = 7) {
    const req = new Request('http://127.0.0.1/api/analytics/report?days=' + range, {
      headers: { authorization: 'Bearer test' },
    });
    const res = await api(req);
    assert.equal(res.status, 200);
    return res.json();
  }
  return { add, reads, store, report };
}

test('date and key order, not list timing, decide which 1000 values are read', async () => {
  const t = setup();
  t.add(days[0], 600, 'instagram_parse_success', { photos: 1 });
  t.add(days[1], 600, 'instagram_parse_success', { photos: 5 });
  let delayed = days[0];
  const list = t.store.list;
  t.store.list = async options => {
    const result = await list(options);
    if (options.prefix.includes(delayed)) await new Promise(resolve => setImmediate(resolve));
    if (delayed === days[1]) result.blobs.reverse();
    return result;
  };
  const a = await t.report();
  const firstReads = t.reads.splice(0);
  delayed = days[1];
  const b = await t.report();
  assert.deepEqual(t.reads, firstReads);
  assert.deepEqual(a, b);
  assert.equal(a.partial, true);
  assert.equal(a.instagram.parseSucceeded, 1200);
  assert.equal(a.instagram.photosFound, 2600); // Lower bound kept for legacy readers.
  assert.deepEqual(a.daily.at(-1).coverage.photosFound, { read: 400, expected: 600 });
  assert.deepEqual(a.coverage.photosFound, { read: 1000, expected: 1200 });
  assert.deepEqual(a.coverage.photosReady, { read: 0, expected: 0 });
});

test('coverage distinguishes zero, unavailable values and the inclusive read limit', async () => {
  for (const n of [1000, 1001]) {
    const t = setup();
    t.add(days[1], n, 'instagram_download_ready', { photos: 0 });
    const r = await t.report(1);
    assert.equal(r.partial, n > 1000);
    assert.equal(r.instagram.photosReady, 0);
    assert.equal(t.reads.length, 1000);
    assert.deepEqual(r.coverage.photosReady, { read: 1000, expected: n });
  }
  const t = setup();
  t.add(days[1], 1, 'instagram_parse_success', { photos: 101 });
  const result = await t.report(1);
  assert.deepEqual(result.coverage.photosFound, { read: 0, expected: 1 });
  assert.equal(result.coverage.events.complete, true);
});

test('exactly 10000 event keys fit, the next key marks the affected day', async () => {
  for (const n of [10000, 10001]) {
    const t = setup();
    t.add(days[1], n, 'pageview', 1);
    const r = await t.report();
    assert.equal(r.partial, n > 10000);
    assert.equal(r.totals.pageviews, 10000);
    assert.equal(r.daily.at(-2).coverage.events.complete, true);
    assert.deepEqual(r.daily.at(-1).coverage.events, { read: 10000, complete: n === 10000 });
  }
});

test('a hanging photo read leaves event counts available and stops scheduling new reads', {timeout: 2000}, async () => {
  const t = setup({ reportBudgetMs: 300 });
  t.add(days[1], 80, 'instagram_parse_success', { photos: 3 });
  let calls = 0;
  t.store.get = () => { calls++; return new Promise(() => {}); };
  const r = await t.report();
  assert.equal(r.partial, true);
  assert.equal(r.instagram.parseSucceeded, 80);
  assert.deepEqual(r.coverage.photosFound, { read: 0, expected: 80 });
  assert.equal(calls, 8);
});

test('a hanging list does not turn a missing date into a known zero', {timeout: 2000}, async () => {
  const t = setup({ reportBudgetMs: 300 });
  const list = t.store.list;
  t.store.list = options => options.prefix.includes(days[0]) ? new Promise(() => {}) : list(options);
  const r = await t.report();
  assert.equal(r.partial, true);
  assert.equal(r.daily.at(-2).coverage.events.complete, false);
  assert.equal(r.daily.at(-1).coverage.events.complete, true);
});

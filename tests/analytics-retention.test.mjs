import test from 'node:test';
import assert from 'node:assert/strict';
import { planRetention } from '../scripts/analytics-retention.mjs';

test('offline retention review protects the report, late buffer, current throttling and unknown shapes', () => {
  const at = Date.parse('2026-12-10T15:59:55.000Z');
  const day = 86400000;
  const bucket = Math.floor(at / 300000);
  const visitor = 'a'.repeat(32);
  const event = date => `events/${date}/${visitor}/pageview/home/00000000-0000-0000-0000-000000000001`;
  const quota = date => `quota/${date}/${visitor}/101`;
  const auth = offset => `auth-failures/${bucket - offset}/0`;
  const input = Object.freeze([
    event('2026-11-09'), quota('2026-11-09'), auth(289),
    event('2026-11-10'), quota('2026-11-10'), event('2026-11-11'), event('2026-12-11'),
    auth(288), auth(1), auth(0), event('2026-11-09'),
    event('2026-02-31'), 'unmanaged', quota('2026-11-07') + '/other',
  ]);
  const result = planRetention(input, at);
  assert.deepEqual(result, planRetention(input, at));
  assert.equal(result.dryRun, true);
  assert.equal(result.earliestDay, '2026-11-10');
  assert.equal(result.earliestAuthBucket, Math.floor((at - day) / 300000));
  assert.equal(result.protectedCount, 7);
  assert.equal(result.unknown, 3);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.review.map(item => item.index), [0, 1, 2]);
  assert.ok(!JSON.stringify(result).includes(visitor));
  assert.throws(() => planRetention({}, at));
  assert.throws(() => planRetention(input, NaN));
});

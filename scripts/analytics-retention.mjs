// Offline inventory review only. No Blob provider, credentials or deletion commands.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { dayKey } from '../server/analytics.mjs';

const dayMs = 86400000;
const authBucketMs = 300000;
const partition = /^(events|quota)\/(\d{4}-\d{2}-\d{2})\/[a-f0-9]{32}\/(.+)$/;
const auth = /^auth-failures\/(\d{1,12})\/[0-9]$/;
const event = /^(?:pageview|speed_(?:start|complete|failed|cancel)|instagram_(?:parse_(?:start|success|failed|cancel)|download_(?:start|ready|failed|cancel)))\/(?:home|network|instagram|wechat)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function planRetention(keys, asOf) {
  if (!Array.isArray(keys) || keys.some(k => typeof k !== 'string')) throw TypeError('Expected JSON array of storage keys');
  if (!Number.isFinite(asOf)) throw TypeError('Expected explicit inventory timestamp');
  const earliestDay = dayKey(asOf - 30 * dayMs); // Today, 29 prior report days and one buffer day.
  const earliestAuthBucket = Math.floor((asOf - dayMs) / authBucketMs);
  const review = [];
  let unknown = 0, protectedCount = 0;
  const seen = new Set();
  keys.forEach((key, index) => {
    if (seen.has(key)) return;
    seen.add(key);
    let expired, family, period;
    const match = key.match(partition), failure = key.match(auth);
    if (match) {
      family = match[1];
      period = match[2];
      const ms = Date.parse(period + 'T00:00:00Z');
      const valid = family === 'events' ? event.test(match[3]) : /^(?:[1-9]\d?|1\d\d|200)$/.test(match[3]);
      if (valid && Number.isFinite(ms) && dayKey(ms) === period) expired = period < earliestDay;
    } else if (failure) {
      family = 'auth-failures';
      period = Number(failure[1]);
      expired = period < earliestAuthBucket;
    }
    // Return a row index into the supplied manifest, never visitor or event identifiers.
    if (expired === true) review.push({ index, family, period });
    else if (expired === false) protectedCount++;
    else unknown++;
  });
  return {
    dryRun: true, asOf: new Date(asOf).toISOString(),
    earliestDay, earliestAuthBucket, protectedCount, unknown,
    duplicates: keys.length - seen.size, reviewCount: review.length, review,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, at] = process.argv;
  if (!file || !at || !/(?:Z|[+-]\d\d:\d\d)$/.test(at)) throw Error('Usage: node scripts/analytics-retention.mjs inventory.json 2026-12-10T00:00:00Z');
  const keys = JSON.parse(await readFile(file, 'utf8'));
  console.log(JSON.stringify(planRetention(keys, Date.parse(at)), null, 2));
}

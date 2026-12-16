// Keep a single wall-clock budget for authentication, pagination and photo counts.
// The Blob SDK has no required cancellation API. Ignore late responses and never start
// another call after expiry. Only the current bounded group can still be in flight.
const expired = Symbol('report deadline');
const maxReads = 1000;
const maxEventsPerDay = 10000;
const photoFields = {
  instagram_parse_success: 'photosFound',
  instagram_download_ready: 'photosReady',
};
const speedFields = { speed_start: 'starts', speed_complete: 'completed', speed_failed: 'failed', speed_cancel: 'cancelled' };

function timedStore(store, budgetMs) {
  const end = performance.now() + budgetMs;
  let exhausted = false;
  async function call(method, args) {
    const ms = end - performance.now();
    if (exhausted || ms <= 0) throw expired;
    let timer;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          timer = setTimeout(() => { exhausted = true; reject(expired); }, ms);
        }),
        store[method](...args),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    list: (...args) => call('list', args),
    get: (...args) => call('get', args),
    set: (...args) => call('set', args),
  };
}

function coverage() {
  return {
    events: { complete: true, read: 0 },
    photosFound: { expected: 0, read: 0 },
    photosReady: { expected: 0, read: 0 },
  };
}

async function listDay(store, date, listBounded) {
  try {
    return await listBounded(store, `events/${date}/`, maxEventsPerDay);
  } catch (error) {
    if (error !== expired) throw error;
    return { blobs: [], truncated: true };
  }
}

async function readPhotos(store, queue) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    while (next < queue.length) {
      const { key, row, field } = queue[next++];
      try {
        const value = await store.get(key, { type: 'json', consistency: 'strong' });
        const limit = field === 'photosFound' ? 100 : 1000;
        if (!Number.isInteger(value?.photos) || value.photos < 0 || value.photos > limit) continue;
        row.instagram[field] += value.photos;
        row.coverage[field].read++;
      } catch (error) {
        // A missing value leaves a gap in its own field, not a counted zero.
        if (error === expired) return;
      }
    }
  }));
}

export { timedStore };
export async function buildReport(store, { daily, instagram, names, instagramMetrics, listBounded }) {
  const unique = new Set(), pages = new Map(), queue = [];
  for (let i = 0; i < daily.length; i += 4) {
    const group = daily.slice(i, i + 4);
    // Promise.all retains input order regardless of how quickly each date loads.
    const lists = await Promise.all(group.map(row => listDay(store, row.date, listBounded)));
    group.forEach((row, j) => {
      const { blobs, truncated } = lists[j];
      row.coverage = coverage();
      row.coverage.events = { read: blobs.length, complete: !truncated };
      for (const key of blobs.map(item => item.key).sort()) {
        const [, , visitor, type, page] = key.split('/');
        if (!Object.hasOwn(names, page)) continue;
        if (type === 'pageview') {
          row.pageviews++;
          row.visitors.add(visitor);
          unique.add(visitor);
          const item = pages.get(page) || { path: names[page], pageviews: 0, visitors: new Set() };
          item.pageviews++;
          item.visitors.add(visitor);
          pages.set(page, item);
        } else if (Object.hasOwn(instagramMetrics, type)) {
          row.instagram[instagramMetrics[type]]++;
          const field = photoFields[type];
          if (field) {
            row.coverage[field].expected++;
            if (queue.length < maxReads) queue.push({ key, row, field });
          }
        } else if (Object.hasOwn(speedFields, type)) {
          row[speedFields[type]]++;
        }
      }
    });
  }
  await readPhotos(store, queue);
  const overall = coverage();
  const totals = { visitors: unique.size, pageviews: 0, starts: 0, completed: 0, failed: 0, cancelled: 0 };
  for (const row of daily) {
    for (const k of Object.keys(instagram)) instagram[k] += row.instagram[k];
    for (const k of Object.keys(totals)) if (k !== 'visitors') totals[k] += row[k];
    overall.events.complete &&= row.coverage.events.complete;
    overall.events.read += row.coverage.events.read;
    for (const field of Object.values(photoFields)) {
      overall[field].expected += row.coverage[field].expected;
      overall[field].read += row.coverage[field].read;
    }
  }
  return {
    totals, instagram, coverage: overall,
    partial: !overall.events.complete || Object.values(photoFields).some(k => overall[k].read !== overall[k].expected),
    daily: daily.map(row => ({ ...row, visitors: row.visitors.size })),
    pages: [...pages.values()].map(p => ({ ...p, visitors: p.visitors.size }))
      .sort((a, b) => b.pageviews - a.pageviews || a.path.localeCompare(b.path)),
  };
}

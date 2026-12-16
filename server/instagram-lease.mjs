import { randomUUID } from 'node:crypto';

// Each invocation writes and deletes only its own marker. A strongly consistent,
// single-page listing must show our marker alone before an upstream read starts.
// Simultaneous contenders may both back off. A crashed holder expires after
// the configured 60s maximum Cloud Function lifetime, with a clock-skew margin.
export async function tryInstagramLease(store, { now = Date.now, lifetime = 120000 } = {}) {
  const prefix = 'readers/';
  const key = prefix + (now() + lifetime) + '-' + randomUUID();
  async function inspect() {
    const { blobs, cursor } = await store.list({ prefix, consistency: 'strong', limit: 64, paginate: false });
    const active = [];
    const expired = [];
    for (const blob of blobs) {
      const match = /^readers\/(\d+)-[a-f0-9-]+$/.exec(blob.key);
      if (match && Number(match[1]) <= now()) expired.push(blob.key);
      else active.push(blob.key);
    }
    await Promise.all(expired.map(name => store.delete(name)));
    return cursor || blobs.length === 64 ? null : active;
  }
  const existing = await inspect();
  if (!existing || existing.length) return null;
  await store.setJSON(key, true, { cacheControl: 'no-store' });
  // The result of a committed read must not depend on marker cleanup.
  // Delete only our own marker. A remaining marker still blocks cold reads
  // until its expiry, when inspect() can remove it.
  async function release() {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await store.delete(key);
        return;
      } catch {
        console.warn('instagram_lease_release_failed', {attempt});
      }
    }
  }
  let granted = false;
  try {
    const active = await inspect();
    granted = active?.length === 1 && active[0] === key;
    return granted ? release : null;
  } finally {
    if (!granted) await release();
  }
}

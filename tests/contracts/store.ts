// Compile against the locked adapter, without instantiating a remote store.
import type { Store } from '@edgeone/pages-blob';

export async function persistenceContract(store: Store, key: string, value: string) {
  await store.set(key, value, { onlyIfNew: true, cacheControl: 'no-store' });
  await store.setJSON(key, { value }, { cacheControl: 'no-store' });
  const result = await store.list({ prefix: key, consistency: 'strong', limit: 500, paginate: false });
  const keys: string[] = result.blobs.map(item => item.key);
  const cursor: string | undefined = result.cursor;
  const content = await store.get(key, { type: 'json', consistency: 'strong' });
  await store.delete(key);
  return { keys, cursor, content };
}

import { createHash } from 'node:crypto';
import { createCollector } from '../utilities/instagram-downloader/lib/instagram-collector.js';
import { shortcode, imageURL, proxyImage, json } from '../utilities/instagram-downloader/lib/instagram-media.js';
import { publicOrigin, boundedBody } from './request.mjs';
import { tryInstagramLease } from './instagram-lease.mjs';

const read = (store, key) => store.get(key, { type: 'json', consistency: 'strong' });
const write = (store, key, value) => store.setJSON(key, value, { cacheControl: 'no-store' });
const digest = value => createHash('sha256').update(value).digest('hex');
const unavailable = () => json({error:'取图服务暂不可用，请稍后重试。',code:'STORAGE_UNAVAILABLE'},503);

async function catalog(store) {
  return (await read(store, 'catalog') || []).filter(entry => entry.until > Date.now());
}

async function cachedPost(store, entry) {
  if (!entry) return null;
  const post = await read(store, 'posts/' + entry.slot);
  return post?.code === entry.code && entry.until > Date.now() ? post : null;
}

// A client cannot force a cache miss. Only a confirmed CDN 404/410 marks a
// generation stale. Keep its other images authorized until replacement or expiry.
async function markExpired(store, entry, id) {
  const expired = () => json({error:'照片地址已失效，请重新读取这条帖子。',code:'IMAGE_EXPIRED'},410);
  const unchanged = () => json({error:'更新后地址仍失效，请跳过这张或稍后再试。',code:'IMAGE_UNCHANGED'},410);
  if (entry.unchanged?.includes(id)) return unchanged();
  if (entry.stale) return expired();
  const release = await tryInstagramLease(store);
  if (!release) return json({error:'正在更新其他帖子，请稍后重试下载。',code:'IMAGE_REFRESH_BUSY'},503);
  try {
    const rows = await catalog(store);
    const current = rows.find(row => row.code === entry.code);
    if (!current || current.slot !== entry.slot || current.until !== entry.until ||
        !current.images.includes(id) || current.stale) return expired();
    if (current.unchanged?.includes(id)) return unchanged();
    current.stale = id;
    await write(store, 'catalog', rows);
    return expired();
  } finally {
    await release();
  }
}

async function loadPost(store, code, fetcher) {
  const find = rows => rows.find(entry => entry.code === code);
  const fresh = rows => {
    const entry = find(rows);
    return entry?.stale ? null : cachedPost(store, entry);
  };
  const cached = post => json({...post,cacheHit:true,cacheLayer:store.cacheLayer || 'edgeone-blob',upstreamRead:false});
  const first = await fresh(await catalog(store));
  if (first) return cached(first);
  const release = await tryInstagramLease(store);
  if (!release) return json({error:'正在读取其他帖子，请稍后重试。',code:'BUSY',retryAfter:3,stopBatch:true},503,{'Retry-After':'3'});
  try {
    const entries = await catalog(store);
    const second = await fresh(entries);
    if (second) return cached(second);
    const collector = createCollector({ route:'embed', state:await read(store,'session'), fetcher });
    let post;
    try {
      post = await collector.getPost('https://www.instagram.com/p/'+code+'/');
    } catch (error) {
      const retryAfter = error.retryAfter || 0;
      return json({error:error.status?error.message:'读取 Instagram 失败，请稍后重试。',code:error.code||'FETCH_FAILED',stopBatch:!!error.stopBatch,retryAfter},error.status||502,retryAfter?{'Retry-After':String(retryAfter)}:{});
    } finally {
      await write(store,'session',collector.exportSession());
    }
    let until = Date.now() + 3600000;
    for (const photo of post.photos) {
      const expiry = new URL(imageURL(photo.url)).searchParams.get('oe');
      if (/^[0-9a-f]+$/i.test(expiry || '')) until = Math.min(until,parseInt(expiry,16)*1000-60000);
    }
    if (until <= Date.now()) return json({error:'图片地址已过期，请重新读取。',code:'IMAGE_EXPIRED'},502);
    // Fixed slots bound storage even if a writer stops between these two writes.
    const retained = entries.filter(entry => entry.code !== code).slice(-49);
    const slots = new Set(retained.map(entry => entry.slot));
    let slot = 0;
    while (slots.has(slot)) slot++;
    await write(store,'posts/'+slot,post);
    const previous = find(entries);
    const images = post.photos.map(photo => digest(photo.url));
    const unchanged = images.filter(id => id === previous?.stale || previous?.unchanged?.includes(id));
    retained.push({code,slot,until,images,unchanged});
    await write(store,'catalog',retained);
    return json({...post,cacheLayer:'none',upstreamRead:true});
  } finally {
    await release();
  }
}

export function makeInstagram(store, fetcher = fetch) {
  return async request => {
    const expected = publicOrigin(request);
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if (!expected || (origin && origin !== expected) || (site && !['same-origin','none'].includes(site))) return json({error:'请求来源无效。'},403);
    try {
      if (request.method === 'GET') {
        let remote;
        try { remote = imageURL(new URL(request.url).searchParams.get('image')); }
        catch { return json({error:'无效的照片地址。'},400); }
        const id = digest(remote);
        const entry = (await catalog(store)).find(entry=>entry.images.includes(id));
        const post = await cachedPost(store,entry);
        if (!post?.photos.some(photo=>photo.url===remote)) return json({error:'照片不在已解析的帖子缓存中，请重新读取这条帖子。',code:'IMAGE_EXPIRED'},403);
        let response;
        try { response = await proxyImage(request); }
        catch { return json({error:'图片下载暂时失败，请稍后重试。',code:'IMAGE_FETCH_FAILED'},502); }
        return response.status === 410 ? await markExpired(store, entry, id) : response;
      }
      if (request.method !== 'POST') return json({error:'请从页面提交帖子链接。'},405);
      if (!(request.headers.get('content-type')||'').startsWith('application/json')) return json({error:'请求格式无效。'},415);
      let code;
      try { code = shortcode((await boundedBody(request,4096)).url); }
      catch { return json({error:'请输入有效的 Instagram 帖子链接。'},400); }
      return await loadPost(store,code,fetcher);
    } catch {
      return unavailable();
    }
  };
}

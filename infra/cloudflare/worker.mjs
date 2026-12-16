import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { makeInstagram } from '../../server/instagram.mjs';

export class PostStore {
  constructor(state) {
    const db = state.storage;
    this.handler = makeInstagram({
      cacheLayer: 'cloudflare-do',
      get: key => db.get(key),
      setJSON: (key, value) => db.put(key, value),
      delete: key => db.delete(key),
      async list({ prefix, limit }) {
        const rows = await db.list({ prefix, limit });
        return { blobs: Array.from(rows.keys(), key => ({key})) };
      }
    });
  }
  fetch(request) { return this.handler(request); }
}

export default {
  async fetch(request, env) {
    const key = request.headers.get('x-toolbox-key');
    const url = new URL(request.url);
    if (!env.IG_KEY || !/^[0-9a-f]{64}$/.test(key || '') ||
        !timingSafeEqual(Buffer.from(key), Buffer.from(env.IG_KEY)) ||
        url.pathname !== '/api/instagram' || !['GET','POST'].includes(request.method)) {
      return new Response('Not found', {status:404});
    }
    const stage = request.headers.get('x-toolbox-stage') === 'prod' ? 'prod' : 'preview';
    const headers = new Headers();
    // Keep signed CDN URLs out of intermediary request URLs.
    const image = request.method === 'POST' && request.headers.get('x-toolbox-route') === 'image';
    if (image) {
      const remote = await request.text();
      if (remote.length > 8192) return new Response('Bad request', {status:400});
      url.search = '?image=' + encodeURIComponent(remote);
    }
    if (!image && request.method === 'POST') headers.set('content-type','application/json');
    const target = new Request('https://tools.auspex-ai.cn/api/instagram' + url.search,
      {method:image?'GET':request.method, headers, body:image?null:request.body});
    return env.POSTS.get(env.POSTS.idFromName(stage)).fetch(target);
  }
};

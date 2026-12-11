import { makeInstagram } from '../server/instagram.mjs';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { makeAnalytics } from '../server/analytics.mjs';

const root = resolve('public');
const port = Number(process.env.PORT) || 8765;
const adminHash = createHash('sha256').update('local-preview-only').digest('hex');
const data = new Map();
const store = {
  async list({ prefix, limit = Infinity }) {
    const keys = [...data.keys()].filter(key => key.startsWith(prefix)).sort().slice(0, limit);
    return { blobs: keys.map(key => ({ key })) };
  },
  async get(key) { return data.has(key) ? JSON.parse(data.get(key)) : null; },
  async set(key, value, { onlyIfNew }) {
    if (onlyIfNew && data.has(key)) throw Object.assign(Error(), { code: 'PRECONDITION_FAILED' });
    data.set(key, value);
  },
};
const api = makeAnalytics(store, { adminHash });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.zip': 'application/zip' };
const igData = new Map();
const igApi = makeInstagram({
  get: async k => structuredClone(igData.get(k) ?? null),
  setJSON: async (k, v) => { igData.set(k, structuredClone(v)); },
  delete: async k => { igData.delete(k); },
  list: async ({prefix, limit}) => ({blobs: [...igData.keys()].filter(k=>k.startsWith(prefix)).sort().slice(0,limit).map(key=>({key}))}),
});
const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, '127.0.0.1', 'localhost']);
http.createServer(async (req, res) => {
  try {
    const host = String(req.headers.host || '').toLowerCase();
    if (!allowedHosts.has(host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden host');
    }
    const url = new URL(req.url, 'http://' + host);
    if (url.pathname === '/api/instagram' || url.pathname.startsWith('/api/analytics/')) {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (k.toLowerCase() === 'eo-pages-host') continue;
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else if (v !== undefined) headers.set(k, v);
      }
      const request = new Request(url, { method: req.method, headers, ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}) });
      const response = await (url.pathname === '/api/instagram' ? igApi : api)(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    let file = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (file !== root && !file.startsWith(root + sep)) throw Error();
    if ((await stat(file)).isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        res.writeHead(308, { Location: url.pathname + '/' + url.search });
        return res.end();
      }
      file = resolve(file, 'index.html');
    }
    const body = await readFile(file);
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
    res.end(body);
  } catch {
    try {
      res.writeHead(404, { 'Content-Type': mime['.html'] });
      res.end(await readFile(resolve(root, '404.html')));
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    }
  }
}).listen(port, '127.0.0.1', () => console.log('Local preview http://127.0.0.1:' + port + '/'));

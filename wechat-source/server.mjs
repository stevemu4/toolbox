import http from 'node:http';
import {readFile} from 'node:fs/promises';

const root = new URL('./web/', import.meta.url);
const bundle = '/downloads/wechat-archive-extension-2.4.1.zip';
const files = new Map([
  ['/', 'index.html'],
  ...['index.html', 'app.js', 'core.js', 'workspace.js', 'style.css', 'config.js'].map(name => ['/' + name, name]),
  ['/favicon.svg', '../../public/favicon.svg'],
  [bundle, '../../public' + bundle]
]);
const types = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', svg: 'image/svg+xml', zip: 'application/zip'
};
const localHost = '127.0.0.1:8765';
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== localHost) {
    res.writeHead(403).end('Invalid host');
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, {Allow: 'GET, HEAD'}).end();
    return;
  }
  const route = req.url.split('?')[0];
  if (route === '/health') {
    res.writeHead(200, {'Content-Type': 'text/plain'}).end('wechat-archive-local-v2');
    return;
  }
  const file = files.get(route);
  if (!file) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const data = await readFile(new URL(file, root));
    res.writeHead(200, {
      'Content-Type': types[file.split('.').pop()], 'Content-Length': data.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    }).end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404).end('File unavailable');
  }
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? '8765 端口已被使用。请关闭其他服务，或使用已启动的本工具。' : error.message);
  process.exitCode = 1;
});
server.listen(8765, '127.0.0.1', () => console.log('推文存档已启动：http://' + localHost));

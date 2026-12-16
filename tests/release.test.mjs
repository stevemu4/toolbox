import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EXTENSION_ID } from '../wechat-source/web/config.js';
const read = path => readFileSync(path, 'utf8');
function checkExtension(version, page, server) {
  const name = '/downloads/wechat-archive-extension-' + version + '.zip';
  assert.ok(page.includes(name), 'Web bundle version mismatch');
  assert.ok(server.includes(name), 'Local bundle version mismatch');
}
test('candidate has consistent extension identity, version and downloads', () => {
  const { key, version } = JSON.parse(read('wechat-source/extension/manifest.json'));
  const id = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex')
    .slice(0, 32).replace(/./g, c => String.fromCharCode(97+parseInt(c,16)));
  assert.equal(EXTENSION_ID, id);
  const page = read('public/wechat/index.html'), server=read('wechat-source/server.mjs');
  checkExtension(version, page, server);
  assert.throws(() => checkExtension(version, page.replaceAll(version, '0.0.0'), server), /mismatch/);
  assert.equal(JSON.parse(read('wechat-source/package.json')).version,version);
});

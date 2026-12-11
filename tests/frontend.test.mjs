import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseLinks } from '../wechat-source/extension/core.js';

test('home.js routes username Instagram URLs and strips Chinese punctuation from WeChat links', () => {
  const source = fs.readFileSync('public/assets/home.js', 'utf8')
    .replace(/^import \{ parseLinks \} from .*;\r?\n/, '');
  const listeners = {};
  const attrs = new Map();
  let navigated = null;
  const form = { hidden: true, addEventListener: (k, f) => { listeners['form:' + k] = f; } };
  const input = {
    value: '',
    addEventListener: (k, f) => { listeners['input:' + k] = f; },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    focus() {},
  };
  const message = { textContent: '' };
  const ctx = vm.createContext({
    parseLinks,
    URL,
    URLSearchParams,
    location: { assign: url => { navigated = url; } },
    document: { getElementById: id => ({ 'link-form': form, 'quick-link': input, 'link-message': message }[id]) },
  });
  vm.runInContext(source, ctx);

  input.value = 'https://www.instagram.com/natgeo/reel/CxYz12345/';
  listeners['form:submit']({ preventDefault() {} });
  assert.equal(navigated, '/instagram/#url=https%3A%2F%2Fwww.instagram.com%2Fp%2FCxYz12345%2F');

  navigated = null;
  input.value = 'https://mp.weixin.qq.com/s/AbCdEf123！';
  listeners['form:submit']({ preventDefault() {} });
  assert.equal(navigated, '/wechat/#url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2FAbCdEf123');

  navigated = null;
  input.value = 'https://user:pass@www.instagram.com/p/CxYz12345/';
  listeners['form:submit']({ preventDefault() {} });
  assert.equal(navigated, null);
  assert.equal(attrs.get('aria-invalid'), 'true');
});

test('Instagram route serves the downloader and same-origin assets', () => {
  const page = fs.readFileSync('public/instagram/index.html', 'utf8');
  assert.match(page, /id="parse"/);
  assert.match(page, /src="\/assets\/instagram.js/);
  assert.doesNotMatch(page, /chatgpt\.site|handoff/);
});

test('network.js works without crypto.randomUUID (offline file://) and distinguishes unverified end exit', async () => {
  const source = fs.readFileSync('public/assets/network.js', 'utf8');
  const nodes = new Map();
  const element = () => ({
    value: '', checked: false, textContent: '', style: {}, classList: { toggle() {} },
    children: [], setAttribute() {}, replaceChildren() { this.children = []; this.textContent = ''; },
    append(...c) { this.children.push(...c); }, addEventListener() {}, remove() {}, select() {},
  });
  const doc = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    createElement: element, body: element(),
  };
  doc.getElementById('mode').value = 'light';
  let traces = 0;
  const fetcher = async url => {
    if (url.includes('/cdn-cgi/trace')) {
      traces++;
      return traces === 1 ? new Response('ip=203.0.113.8\nloc=JP\ncolo=NRT\n') : new Response('', { status: 503 });
    }
    const bytes = Number(new URL(url).searchParams.get('bytes'));
    if (url.includes('/__up')) return new Response('', { headers: { 'cf-meta-upload-bytes': String(bytes) } });
    return new Response(new Uint8Array(bytes));
  };
  const insecureCrypto = { getRandomValues: arr => crypto.getRandomValues(arr) };
  const store = new Map();
  const ctx = vm.createContext({
    window: { addEventListener() {} },
    document: doc,
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) },
    fetch: fetcher, performance, crypto: insecureCrypto, TextDecoder, Uint8Array, AbortController,
    DOMException, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(source, ctx);
  await vm.runInContext('start()', ctx);
  assert.equal(vm.runInContext('history.length', ctx), 1);
  assert.equal(nodes.get('exit-ip').textContent, '203.0.113.8 → 未复核');
  assert.equal(nodes.get('server-colo').textContent, 'NRT → 未复核');
});

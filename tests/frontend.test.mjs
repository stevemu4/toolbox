import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseLinks } from '../wechat-source/extension/core.js';
import { canonicalPost, extract } from '../utilities/instagram-downloader/public/assets/instagram-links.js';

function makeHome(clipboard) {
  const source = fs.readFileSync('public/assets/home.js', 'utf8')
    .replace(/^import .*;\r?\n/gm, '');
  const listeners = {};
  const attrs = new Map();
  let navigated = null;
  const form = { hidden: true, addEventListener: (k, f) => { listeners['form:' + k] = f; } };
  class HTMLInputElement {}
  const input = Object.assign(new HTMLInputElement(), {
    value: '',
    addEventListener: (k, f) => { listeners['input:' + k] = f; },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    focus() {}, select() { this.selected = true; },
  });
  const message = { textContent: '' };
  const copy = { hidden: true, addEventListener: (k, f) => { listeners['copy:' + k] = f; } };
  const ctx = vm.createContext({
    parseLinks, canonicalPost, Error, HTMLInputElement, navigator: { clipboard },window:{addEventListener(){}},
    URL,
    URLSearchParams,
    location: { assign: url => { navigated = url; } },
    document: { getElementById: id => ({ 'link-form': form, 'open-link':{}, 'quick-link': input, 'link-message': message, 'copy-link': copy }[id]) },
  });
  vm.runInContext(source, ctx);
  return {
    input, copy, message, attrs, listeners,
    type(value) { input.value = value; listeners['input:input'](); },
    submit() { navigated = null; listeners['form:submit']({ preventDefault() {} }); return navigated; },
    get navigated() { return navigated; },
  };
}

test('home.js routes username Instagram URLs and strips Chinese punctuation from WeChat links', () => {
  const page = makeHome();
  const {input, attrs} = page;

  input.value = 'https://www.instagram.com/natgeo/reel/CxYz12345/';
  assert.equal(page.submit(), '/instagram/#url=https%3A%2F%2Fwww.instagram.com%2Fp%2FCxYz12345%2F');

  input.value = 'https://mp.weixin.qq.com/s/AbCdEf123！';
  assert.equal(page.submit(), '/wechat/#url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2FAbCdEf123');

  input.value = 'https://user:pass@www.instagram.com/p/CxYz12345/';
  assert.equal(page.submit(), null);
  assert.equal(attrs.get('aria-invalid'), 'true');
});

test('IG home and photo page agree on canonical output, reject HTTP and drop tracking parameters', () => {
  const home = makeHome();
  const expected = 'https://www.instagram.com/p/ABC/';
  for (const raw of [expected, expected+'，', expected+'！', expected+'?igsh=token', 'https://m.instagram.com/reels/ABC/']) {
    home.type(raw);
    assert.deepEqual(extract(raw), [expected]);
    assert.equal(home.submit(), '/instagram/#'+new URLSearchParams({ url: expected }));
  }
  for (const raw of ['http://www.instagram.com/p/ABC/', 'https://www.instagram.com:8888/p/ABC/',
    'https://user@instagram.com/p/ABC/', 'https://www.instagram.com.example/p/ABC/']) {
    home.type(raw);
    assert.equal(home.submit(), null);
    assert.throws(() => extract(raw), { message: home.message.textContent });
  }
  home.type(expected+'，'+expected);
  assert.match(home.message.textContent,/合并重复/);
  assert.equal(home.submit(), '/instagram/#'+new URLSearchParams({url:expected}));
  assert.deepEqual(extract(home.input.value), [expected]);
});

test('WeChat handoff explains desktop requirements and supports copy with manual fallback', async () => {
  let copied;
  const clean = 'https://mp.weixin.qq.com/s/demo';
  const page = makeHome({writeText: async value => { copied = value; }});
  page.type(clean+'?source=example');
  assert.match(page.message.textContent, /电脑.*Chrome/);
  assert.equal(page.copy.hidden, false);
  await page.listeners['copy:click']();
  assert.equal(copied, clean);
  assert.equal(page.navigated, null);
  assert.match(page.message.textContent, /已复制/);
  page.type('https://www.instagram.com/p/ABC/');
  assert.equal(page.copy.hidden, true);
  const fallback = makeHome();
  fallback.type(clean);
  await fallback.listeners['copy:click']();
  assert.equal(fallback.input.selected, true);
  assert.match(fallback.message.textContent, /手动复制/);
});

test('stale clipboard result cannot replace feedback for another post', async () => {
  let resolve;
  const page = makeHome({writeText: () => new Promise(done => { resolve = done; })});
  page.type('https://mp.weixin.qq.com/s/demo');
  const pending = page.listeners['copy:click']();
  page.type('https://instagram.com/p/ABC/');
  resolve();
  await pending;
  assert.match(page.message.textContent, /1 个帖子/);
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

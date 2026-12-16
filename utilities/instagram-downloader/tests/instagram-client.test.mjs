import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {zipPhotos} from '../public/assets/photo-zip.js';

const source = (await readFile(new URL('../public/assets/instagram.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
const postURL = code => `https://www.instagram.com/p/${code}/`;
const post = code => ({ok: true, json: async () => ({code, url: postURL(code), photos: [{url: 'https://scontent.cdninstagram.com/a.jpg', index: 1, width: 800, height: 600}]})});

function client({fetcher, hash = '', draft = '', now = Date.now} = {}) {
  const elements = new Map(), cookies = new Map(), events = [];
  function element(tag) {
    return {
      tag, value: '', children: [], events: {}, textContent: '', disabled: false, hidden: false,
      classList: {toggle() {}}, setAttribute(key, value) { this[key] = value; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, fn) { this.events[name] = fn; },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element('div'));
    return elements.get(id);
  }
  get('links').value = draft;
  const location = new URL('https://host.example/instagram/' + hash);
  const window = {location, addEventListener() {}, history: {replaceState(_state, _name, next) { location.href = new URL(next, location).href; }}};
  const context = {
    document: {getElementById: get, createElement: element}, window, URL, URLSearchParams, AbortController,
    Date: class extends Date { static now = now; }, DOMException, setTimeout, clearTimeout, clearInterval, setInterval: () => 1,
    sessionStorage: {getItem: key => cookies.get(key), setItem: (key, value) => cookies.set(key, value)},
    analytics: {start: () => 'id', finish: (...args) => events.push(args)}, zipPhotos,
    fetch: fetcher || (() => { throw Error('unexpected network request'); }),
  };
  vm.runInNewContext(source, context);
  return {get, cookies, events, context, location, submit: () => get('link-form').events.submit({preventDefault() {}})};
}

test('cooldown stops even a busy response without stopBatch; only unfinished posts retry in order', async () => {
  let clock = Date.now(), busy = true;
  const calls = [];
  const c = client({now: () => clock, fetcher: async (_url, init) => {
    const code = JSON.parse(init.body).url.split('/')[4];
    calls.push(code);
    if (busy && code === 'B') return {ok: false, json: async () => ({error: '请求被限制', retryAfter: 3})};
    return post(code);
  }});
  c.get('links').value = ['A','B','C'].map(postURL).join('\n');
  await c.submit();
  assert.deepEqual(calls, ['A','B']);
  assert.equal(c.get('parse').disabled, true);
  assert.match(c.get('status').textContent, /1 个未尝试/);
  assert.ok(c.cookies.get('instagram-retry-until'));
  assert.equal(c.get('retry').disabled, true);
  await c.get('retry').events.click();
  assert.deepEqual(calls, ['A','B']);
  const first = c.get('posts').children[0].children[1].children[0].children[0];
  const checkbox = first.children.find(el => el.tag === 'input');
  checkbox.checked = false;
  busy = false; clock += 3100;
  await c.submit();
  assert.deepEqual(calls, ['A','B','B','C']);
  assert.equal(c.get('posts').children.length, 3);
  assert.equal(checkbox.checked, false);
  assert.match(c.get('summary').textContent, /共 3 张 · 已选 2 张/);
  assert.equal(c.get('retry').hidden, true);
});

test('stopping an inflight parse retains successful posts and a resumable queue', async () => {
  let entered, stalled = new Promise(resolve => { entered = resolve; });
  let first = true;
  const c = client({fetcher: async (_, init) => {
    const code = JSON.parse(init.body).url.split('/')[4];
    if (code === 'B' && first) {
      first = false; entered();
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true}));
    }
    return post(code);
  }});
  c.get('links').value = ['A', 'B'].map(postURL).join('\n');
  const work = c.submit();
  await stalled;
  c.get('cancel').events.click();
  await work;
  assert.match(c.get('status').textContent, /已停止/);
  assert.equal(c.get('download').disabled, false);
  assert.equal(c.get('retry').hidden, false);
  assert.equal(c.events.at(-1)[1], 'cancel');
  await c.get('retry').events.click();
  assert.match(c.get('summary').textContent, /共 2 张 · 已选 2 张/);
});

test('only explicit HTTPS post URLs populate an empty input, with no tracking query or automatic requests', () => {
  for (const [value, expected] of [
    ['https://m.instagram.com/reels/Good_1/?igsh=abc', postURL('Good_1')],
    ['https://other.example/p/A/', ''], ['https://u@instagram.com/p/A/', ''],
    ['https://instagram.com:8443/p/A/', ''], ['https://instagram.com/account/', ''],
  ]) {
    const hash = '#' + new URLSearchParams({url: value, tab: 'one'});
    const c = client({hash});
    assert.equal(c.get('links').value, expected);
    assert.equal(c.location.hash, '#tab=one');
    const old = client({hash, draft: 'my draft'});
    assert.equal(old.get('links').value, 'my draft');
    assert.equal(old.location.hash, '#tab=one');
  }
});

test('stopping ZIP creation before the next image prevents further blob reads', async () => {
  const controller = new AbortController();
  const first = {name: 'A/01.jpg', blob: {arrayBuffer: async () => { controller.abort(); return new ArrayBuffer(8); }}};
  const second = {name: 'A/02.jpg', blob: {arrayBuffer: () => assert.fail('unexpected blob read')}};
  await assert.rejects(zipPhotos([first, second], controller.signal), {name: 'AbortError'});
});

test('removing a post synchronizes counts, refreshing and a 503 preserve exclusions', async () => {
  let signature = 0, path = 'same';
  const c = client({fetcher: async (_, init) => {
    const code = JSON.parse(init.body).url.split('/')[4];
    if (signature < 0) return {ok:false, json:async () => ({error:'异常'})};
    const data = await post(code).json();
    data.photos[0].url = 'https://scontent.cdninstagram.com/' + path + '.jpg?sig=' + signature++;
    return Response.json(data);
  }});
  const first = () => c.get('posts').children[0].children[1].children[0].children[0].children[1];
  c.get('links').value = [postURL('A'),postURL('B')].join('\n');
  await c.submit();
  c.get('links').value = postURL('A');
  await c.submit();
  assert.equal(c.get('summary').textContent, '共 1 张 · 已选 1 张');
  assert.equal(c.get('download').textContent, '下载 ZIP（1）');
  first().checked = false;
  await c.submit();
  assert.equal(first().checked, false);
  assert.equal(c.get('download').disabled, true);
  signature = -1;
  await c.submit();
  assert.equal(first().checked, false);
  assert.match(c.get('posts').children[0].children[2].children[0].textContent, /已保留/);
  first().checked = true;
  signature = 10; path = 'different';
  await c.submit();
  assert.equal(first().checked, false);
  assert.match(c.get('posts').children[0].children[0].children[1].textContent, /重新核对/);
});

test('photo link form cannot disclose user input when scripts fail to initialize', async () => {
  const html = await readFile(new URL('../public/instagram/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button [^>]*id="parse"[^>]*disabled/);
  assert.doesNotMatch(html, /<textarea[^>]*name=/);
});

test('refresh one successful post while a sibling failed and another is deselected', async () => {
  const calls = [];
  const c = client({fetcher: async (_,init)=>{
    if (!init.body) return Response.json({code:'IMAGE_EXPIRED',error:'请重新读取'},{status:403});
    const code = JSON.parse(init.body).url.split('/')[4];
    calls.push(code);
    return code === 'B' ? Response.json({error:'读取失败'},{status:502}) : post(code);
  }});
  c.get('links').value = ['A','B','C'].map(postURL).join('\n');
  await c.submit();
  const [a,b,d] = c.get('posts').children;
  d.children[1].children[0].children[0].children[1].checked = false;
  await c.get('download').events.click();
  assert.match(c.get('download-status').textContent,/A 第 1 张/);
  const failed = b.children[0];
  await a.children[0].children.at(-1).events.click();
  assert.deepEqual(calls,['A','B','C','A']);
  assert.equal(b.children[0],failed);
  assert.equal(c.get('summary').textContent,'共 2 张 · 已选 1 张');
  assert.equal(c.get('retry').hidden,false);
});

const busyResponse = code => Response.json({code,retryAfter:3,stopBatch:true},{status:503,headers:{'Retry-After':'3'}});
test('busy waits for server deadline plus jitter and retries at most once; other denials never automatically retry',async()=>{
  for (const reason of ['BUSY','BACKEND_COOLDOWN','LOGIN_REQUIRED','UPSTREAM_DENIED']) {
    let count=0, clock=10000;
    const c=client({now:()=>clock,fetcher:async()=>{count++;return busyResponse(reason)}});
    const waits=[];
    c.context.setTimeout=(cb,ms)=>{waits.push(ms);clock+=ms;queueMicrotask(cb)};
    c.get('links').value=postURL('Busy');
    await c.submit();
    assert.equal(count,reason==='BUSY'?2:1);
    assert.equal(waits.length,reason==='BUSY'?1:0);
    if(waits.length) assert(waits[0]>=3000&&waits[0]<4000);
    assert.equal(c.get('retry').hidden,false);
  }
});

test('cancel during busy delay aborts the timer and makes no follow-up request', async () => {
  let entered, stalled=new Promise(resolve=>{entered=resolve}),count=0;
  const c=client({fetcher:async()=>{count++;return busyResponse('BUSY')}});
  c.context.setTimeout=()=>{entered();return 1};
  c.get('links').value=postURL('Busy');
  const work=c.submit();
  await stalled;
  c.get('cancel').events.click();
  await work;
  assert.equal(count,1);
  assert.equal(c.events.at(-1)[1],'cancel');
});

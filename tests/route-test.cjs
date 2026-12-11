const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

const script = fs.readFileSync('public/assets/network.js', 'utf8');
const ip = '203.0.113.8', other = '198.51.100.7';

function make(fetcher, store = new Map(), storage = {}) {
  const nodes = new Map();
  function element() {
    return {
      value: '', checked: false, textContent: '', style: {}, classList: { toggle() {} },
      children: [], setAttribute() {}, replaceChildren() { this.children = []; this.textContent = ''; },
      append(...children) { this.children.push(...children); }, addEventListener() {}, remove() {}, select() {},
    };
  }
  const doc = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    createElement: element, body: element(),
  };
  doc.getElementById('mode').value = 'quick';
  const context = vm.createContext({
    window: { addEventListener() {} }, document: doc,
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), ...storage },
    fetch: fetcher, performance, crypto, TextDecoder, Uint8Array, AbortController,
    DOMException, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(script, context);
  const events = [];
  context.window.toolboxAnalytics = { async begin() { events.push('start'); }, end(value) { events.push(value); } };
  return { context, store, nodes, events, eval: s => vm.runInContext(s, context), run: () => vm.runInContext('start()', context) };
}

function mock({ first = ip, last = first, missing = 0, upload = 'valid' } = {}) {
  let traces = 0;
  return async (url, opts) => {
    if (url.includes('/cdn-cgi/trace')) {
      traces++;
      return missing === traces ? new Response('', { status: 503 }) : new Response('ip=' + (traces === 1 ? first : last) + '\nloc=JP\ncolo=LAX\n');
    }
    const bytes = Number(new URL(url).searchParams.get('bytes'));
    if (url.includes('/__up')) {
      assert.equal(opts.body.byteLength, bytes);
      if (upload === 'failed') return new Response('', { status: 503 });
      return new Response('', { headers: { 'cf-meta-upload-bytes': String(upload === 'valid' ? bytes : bytes - 1) } });
    }
    return new Response(new Uint8Array(bytes));
  };
}

test('识别出口变化、IPv6 等价地址和缺失信息', () => {
  const t = make(mock()), classify = t.eval('classifyRoute');
  const a = { ip }, b = { ip: other };
  assert.equal(classify(a, a, null).code, 'no-baseline');
  assert.equal(classify(a, a, a).code, 'same-as-baseline');
  assert.equal(classify(a, a, b).code, 'different-from-baseline');
  assert.equal(classify(a, b, a).code, 'changed-during-test');
  assert.equal(classify(null, a, a).code, 'unverified');
  assert.equal(classify(a, null, a).code, 'unverified');
  assert.equal(classify(a, a, { ip: '2001:db8::1' }).code, 'ip-family-differs');
  assert(t.eval("sameIP('2001:db8:0:0:0:0:0:1','2001:db8::1')"));
  assert(!t.eval("validIP('999.1.1.1')"));
});

test('完整结果在用户明确确认后才能建立基准，历史保留当时的判断', async () => {
  const t = make(mock());
  await t.run();
  assert.deepEqual(t.events, ['start', 'complete']);
  assert.match(t.nodes.get('exit-region').textContent, /日本/);
  assert.equal(t.nodes.get('server-colo').textContent, 'LAX');
  t.eval('saveBaseline()');
  assert.equal(t.eval('baseline'), null);
  t.nodes.get('baseline-confirm').checked = true;
  t.eval('renderBaseline(); saveBaseline()');
  assert.equal(t.eval('baseline.ip'), ip);

  const restored = make(mock(), t.store);
  assert.equal(restored.eval('baseline.ip'), ip);
  await restored.run();
  assert.equal(restored.eval('history[0].route.code'), 'same-as-baseline');
  assert.equal(restored.eval('history[1].route.code'), 'no-baseline');
});

test('首末出口查询失败仍可独立测速，缺失或变化的出口不可建立基准', async () => {
  for (const options of [{ missing: 1 }, { missing: 2 }, { last: other }]) {
    const t = make(mock(options));
    await t.run();
    assert.equal(t.events.at(-1), 'complete');
    assert(t.eval('history[0].down') > 0);
    assert.equal(t.eval('history[0].route.code'), options.missing ? 'unverified' : 'changed-during-test');
    t.nodes.get('baseline-confirm').checked = true;
    t.eval('renderBaseline()');
    assert.equal(t.nodes.get('save-baseline').disabled, true);
  }
});

test('上传字节不符与并发请求失败均记为失败；仅主动停止记为取消', async () => {
  for (const upload of ['failed', 'mismatch']) {
    const t = make(mock({ upload }));
    await t.run();
    assert.equal(t.events.at(-1), 'failed');
    assert.equal(t.eval('history.length'), 0);
    assert.equal(t.nodes.get('start').disabled, false);
  }
  const t = make(async (url, opt) => new Promise((resolve, reject) => {
    opt.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  const running = t.run();
  t.eval('active.abort()');
  await running;
  assert.equal(t.events.at(-1), 'cancel');
  assert.equal(t.eval('history.length'), 0);
  assert.match(t.nodes.get('status').textContent, /已停止/);
});

test('省流量模式限制有效载荷为 8 MB，缺失的旧模式不会被标成标准', async () => {
  const key = 'vpn-speed-history-v1';
  const t = make(mock(), new Map([[key, JSON.stringify([{ date: '2024-01-02T03:04:00Z', ping: 38, down: 10, up: 5 }])]]));
  t.nodes.get('mode').value = 'light';
  await t.run();
  assert.equal(t.eval('history[0].bytes'), 8e6);
  assert.equal(t.eval('modeName(history[1])'), '未记录模式');
  assert.equal(t.nodes.get('comparison').hidden, false);
  assert.match(t.nodes.get('comparison-note').textContent, /未能匹配/);
  t.nodes.get('reference').value = '0';
  t.eval('compareHistory()');
  assert.match(t.nodes.get('comparison-result').textContent, /不同的记录/);
});

test('并行标签页完成的记录与写满本机后的临时记录均可保留', async () => {
  const store = new Map();
  const a = make(mock(), store), b = make(mock(), store);
  await Promise.all([a.run(), b.run()]);
  assert.equal(JSON.parse(store.get('vpn-speed-history-v1')).length, 2);
  const restricted = make(mock(), new Map(), { setItem() { throw Error('quota'); } });
  await restricted.run();
  await restricted.run();
  assert.equal(restricted.eval('history.length'), 2);
  assert.equal(restricted.events.at(-1), 'complete');
  assert.match(restricted.nodes.get('meta').textContent, /本地存储不可用/);
});

test('本机独立 HTML 版与线上源码一致，不含遥测脚本', () => {
  execFileSync(process.execPath, ['utilities/connection-speed/build.mjs', '--check']);
  assert.doesNotMatch(fs.readFileSync('utilities/connection-speed/index.html', 'utf8'), /src="\/assets\/analytics\.js/);
});

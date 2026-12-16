const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

const script = fs.readFileSync('public/assets/network.js', 'utf8');
const ip = '203.0.113.8', other = '198.51.100.7';

function make(fetcher, store = new Map(), storage = {}) {
  const nodes = new Map(), listeners = {};
  function element() {
    return {
      value: '', checked: false, textContent: '', style: {}, classList: { toggle() {} },
      children: [], setAttribute() {}, replaceChildren() { this.children = []; this.textContent = ''; },
      append(...children) { this.children.push(...children); }, remove() {}, select() {}, focus() {},
      on: {}, addEventListener(name, callback) { this.on[name] = callback; },
    };
  }
  const doc = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    createElement: element, body: element(),
  };
  doc.getElementById('mode').value = 'quick';
  const context = vm.createContext({
    window: { addEventListener(name, callback) { listeners[name] = callback; } }, document: doc,
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), ...storage },
    fetch: fetcher, performance, crypto, TextDecoder, Uint8Array, AbortController,
    DOMException, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(script, context);
  const events = [];
  context.window.toolboxAnalytics = { async begin() { events.push('start'); }, end(value) { events.push(value); } };
  return { context, store, nodes, events, listeners, eval: s => vm.runInContext(s, context), run: () => vm.runInContext('start()', context) };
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
  t.nodes.get('reference').value = t.nodes.get('candidate').value;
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

const speedKey = 'vpn-speed-history-v1';
function legacy(label, down) {
  return {
    date: '2026-01-02T03:04:05.000Z', label, down, up: 10, ping: 38, mode: 'light',
    colo: 'NRT', ip, endIdentity: { ip, colo: 'NRT' }, baseline: { ip: other },
  };
}

test('同毫秒记录手选后跨页插入、本页重测均保持原比较，超出 50 条时要求重选', async () => {
  const rows = [legacy('C', 100), legacy('B', 60), legacy('A', 10)];
  const store = new Map([[speedKey, JSON.stringify(rows)]]);
  const a = make(mock(), store), b = make(mock(), store);
  const reference = a.nodes.get('reference'), candidate = a.nodes.get('candidate');
  assert.equal(new Set(reference.children.map(o => o.value)).size, 3);
  assert.equal(store.get(speedKey), JSON.stringify(rows), '旧数据首次读取不触发写入');
  reference.value = reference.children[2].value;
  reference.on.change();
  const ids = [reference.value, candidate.value];
  function check() {
    assert.deepEqual([reference.value, candidate.value], ids);
    assert.equal(a.eval('selectedRecords().map(h => h.label).join()'), 'A,C');
    assert.equal(a.nodes.get('comparison-result').children[0].children[0].textContent, '+90 Mbps');
  }
  check();
  b.nodes.get('mode').value = a.nodes.get('mode').value = 'light';
  await b.run();
  a.listeners.storage({ key: speedKey });
  check();
  await a.run();
  check();
  const saved = JSON.parse(store.get(speedKey));
  assert.equal(new Set(saved.map(h => h.id)).size, 5);
  const newer = Array.from({ length: 46 }, (_, i) => ({ ...legacy('new', 20), id: 'new-' + i }));
  store.set(speedKey, JSON.stringify([...newer, ...saved].slice(0, 50)));
  a.listeners.storage({ key: speedKey });
  assert.equal(reference.value, '');
  assert.equal(candidate.value, ids[1]);
  assert.match(a.nodes.get('comparison-result').textContent, /重新选择/);
  assert.equal(a.nodes.get('copy').disabled, true);
  a.nodes.get('recent-pair').on.click();
  assert.equal(reference.value, 'new-1');
  assert.equal(candidate.value, 'new-0');
});

test('双侧出口和机房按该轮核验，跨线路但各自稳定时允许比较', () => {
  const limits = make(mock()).eval('comparisonLimits');
  const a = legacy('A', 10), b = legacy('B', 20);
  b.ip = b.endIdentity.ip = other;
  assert.equal(limits(a, b), '');
  a.endIdentity.ip = other;
  assert.match(limits(a, b), /参照记录测试中出口改变/);
  b.endIdentity = null;
  assert.match(limits(a, b), /对比记录结束出口未复核/);
  assert.match(limits(a, b), /机房/);
  b.endIdentity = { ip: other, colo: 'HKG' };
  b.mode = 'standard';
  assert.match(limits(a, b), /模式.*机房/);
});

test('摘要仅含所选两条和限制，完整导出保留全列并处理危险单元格，拒绝复制不报成功', async () => {
  const rows = [legacy('=secret', 91), legacy('B-secret', 60), legacy('A-secret', 10)];
  rows[2].endIdentity = null;
  const t = make(mock(), new Map([[speedKey, JSON.stringify(rows)]]));
  let text;
  t.context.navigator = { clipboard: { async writeText(value) { text = value; } } };
  const reference = t.nodes.get('reference');
  reference.value = reference.children[2].value;
  reference.on.change();
  await t.nodes.get('copy').on.click({ type: 'click' });
  assert.equal(text.split('\n').length, 3);
  assert.match(text, /参照\t省流量\t10\.0/);
  assert.match(text, /对比\t省流量\t91\.0/);
  assert.match(text, /结束出口未复核/);
  assert.doesNotMatch(text, /secret|2026|203\.0|198\.51|60\.0|基准|NRT/);
  await t.nodes.get('copy-all').on.click();
  assert.equal(text.split('\n').length, 4);
  assert(text.split('\n').every(row => row.split('\t').length === 13));
  assert(text.includes(ip) && text.includes(other) && text.includes("'=secret"));
  t.context.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  t.context.document.execCommand = () => false;
  await t.nodes.get('copy').on.click();
  assert.match(t.nodes.get('copy-status').textContent, /禁止自动复制/);
});

test('历史首读异常时只在本页暂存，恢复后追加，单条摘要与上传图例正确', async () => {
  const previous = JSON.stringify([legacy('A', 10)]);
  const store = new Map([[speedKey, previous]]);
  let blocked = true;
  const t = make(mock(), store, { getItem(key) {
    if (key === speedKey && blocked) throw Error('read failed');
    return store.get(key);
  } });
  t.nodes.get('mode').value = 'light';
  await t.run();
  assert.equal(store.get(speedKey), previous);
  assert.match(t.nodes.get('chart-label').textContent, /上传阶段已完成.*累计平均.*Mbps/);
  assert.match(t.nodes.get('copy').textContent, /本次摘要/);
  let text;
  t.context.navigator = { clipboard: { async writeText(value) { text = value; } } };
  await t.nodes.get('copy').on.click();
  assert.equal(text.split('\n').length, 2);
  assert.doesNotMatch(text, /203\.0|198\.51/);
  blocked = false;
  await t.run();
  assert.equal(JSON.parse(store.get(speedKey)).length, 3);
  assert.equal(t.eval('history[2].label'), 'A');
});

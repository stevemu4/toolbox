'use strict';

const $ = id => document.getElementById(id);
const API = 'https://speed.cloudflare.com';
const KEY = 'vpn-speed-history-v1';
const BASE_KEY = 'vpn-speed-baseline-v1';
const modes = {
  light: { name: '省流量', seconds: 4, down: 6e6, up: 2e6 },
  quick: { name: '快速', seconds: 6, down: 40e6, up: 16e6 },
  standard: { name: '标准', seconds: 12, down: 160e6, up: 64e6 },
};
let history = [];
let baseline = null;
let active = null;
let latestRecord = null;
let transferred = 0;
let graph = [];
let persistence = true;
let unsavedRecords = [];
let uploadPool = null;

function makeNonce() {
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

function validIP(ip) {
  if (typeof ip !== 'string') return false;
  if (ip.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(ip)) return false;
    try { return Boolean(new URL('http://[' + ip + ']/').hostname); } catch { return false; }
  }
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(n => Number(n) <= 255);
}

function normalizedIP(ip) {
  if (!validIP(ip)) return '';
  if (!ip.includes(':')) return ip.split('.').map(Number).join('.');
  return new URL('http://[' + ip + ']/').hostname;
}

function sameIP(a, b) { return validIP(a) && normalizedIP(a) === normalizedIP(b); }

function countryName(code) {
  if (code === 'T1') return '匿名网络（无地区）';
  if (!code || code === 'XX' || !/^[A-Z]{2}$/.test(code)) return '未知';
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) + ' (' + code + ')'; }
  catch { return code; }
}

function readHistory() {
  const values = JSON.parse(localStorage.getItem(KEY) || '[]');
  if (!Array.isArray(values)) return [];
  return values.filter(row => row && ['down', 'up', 'ping'].every(key => Number.isFinite(row[key]) && row[key] >= 0)).slice(0, 50);
}

function readBaseline() {
  try {
    const saved = JSON.parse(localStorage.getItem(BASE_KEY) || 'null');
    return saved && validIP(saved.ip) && Number.isFinite(Date.parse(saved.date)) ? saved : null;
  } catch { return null; }
}

function classifyRoute(before, after, base) {
  if (!validIP(before?.ip) || !validIP(after?.ip)) {
    return { code: 'unverified', title: '出口信息不完整', detail: '测速前后的出口信息未能完整取得，当前记录仅用于比较速度。' };
  }
  if (!sameIP(before.ip, after.ip)) {
    return { code: 'changed-during-test', title: '测试前后出口不同', detail: '本次测试跨越了不同出口。保持连接不变后重测，才能比较同一线路。' };
  }
  if (!base) return { code: 'no-baseline', title: '尚无直连基准', detail: '本次测速前后的出口一致。关闭 VPN 测一次并保存基准，再连接 VPN 对比。' };
  if (before.ip.includes(':') !== base.ip.includes(':')) {
    return { code: 'ip-family-differs', title: 'IP 协议不同', detail: '基准与本次分别使用 IPv4 和 IPv6。请在 VPN 客户端核对测速域名的连接记录。' };
  }
  if (sameIP(before.ip, base.ip)) {
    return { code: 'same-as-baseline', title: '出口与直连基准相同', detail: '测速可能仍走直连。请在 VPN 客户端检查该域名的分流规则与连接记录。' };
  }
  return { code: 'different-from-baseline', title: '出口与直连基准不同', detail: '更换网络或运营商分配新的 IP 也会改变出口。请在 VPN 连接记录中核实测速域名走代理。' };
}

function showRoute(route) {
  $('route-state').textContent = route.title;
  $('route-detail').textContent = route.detail;
}

function showIdentity(before, after, final = false) {
  if (!before && !after) {
    $('exit-ip').textContent = '—';
    $('exit-region').textContent = '—';
    $('server-colo').textContent = '—';
    return;
  }
  const range = (a, b) => a === b ? a : a + ' → ' + b;
  if (!final) {
    const only = before || after;
    $('exit-ip').textContent = only.ip;
    $('exit-region').textContent = countryName(only.region);
    $('server-colo').textContent = only.colo;
    return;
  }
  const startIP = before?.ip || '未取得';
  const endIP = after?.ip || '未复核';
  $('exit-ip').textContent = before && after && sameIP(before.ip, after.ip) ? before.ip : range(startIP, endIP);
  $('exit-region').textContent = range(before ? countryName(before.region) : '未取得', after ? countryName(after.region) : '未复核');
  $('server-colo').textContent = range(before?.colo || '未取得', after?.colo || '未复核');
}

function renderBaseline() {
  const canConfirm = !active && latestRecord && sameIP(latestRecord.ip, latestRecord.endIdentity?.ip);
  $('baseline-info').textContent = baseline
    ? '当前基准为 ' + baseline.ip + ' · ' + countryName(baseline.region) + ' · ' + new Date(baseline.date).toLocaleString('zh-CN')
    : '请先关闭 VPN，完成一次测速并确认，然后保存直连基准。';
  $('baseline-confirm').disabled = !canConfirm;
  $('save-baseline').disabled = !canConfirm || !$('baseline-confirm').checked;
}

function saveBaseline() {
  if ($('save-baseline').disabled) return;
  const data = { ip: latestRecord.ip, region: latestRecord.region, date: latestRecord.date };
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(data));
    baseline = data;
    $('baseline-confirm').checked = false;
    $('baseline-status').textContent = '已保存基准，下次测速时生效。';
    renderBaseline();
  } catch { $('baseline-status').textContent = '本地存储不可用，基准未保存。'; }
}

const fmt = n => Number.isFinite(n) ? n.toFixed(n >= 100 ? 0 : 1) : '—';
function modeName(h) { return modes[h.mode]?.name || '未记录模式'; }
function timeLabel(h) {
  return Number.isFinite(Date.parse(h.date))
    ? new Date(h.date).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    : '时间未知';
}

function node(tag, content, className) {
  const el = document.createElement(tag);
  if (content !== undefined) el.textContent = content;
  if (className) el.className = className;
  return el;
}

function historyEntry(h) {
  const entry = node('details', undefined, 'history-entry panel');
  const summary = node('summary');
  const title = node('span', h.label || '未备注线路', 'history-name');
  title.append(node('small', timeLabel(h) + ' · ' + modeName(h)));
  summary.append(title);
  for (const [label, value] of [['下载 Mbps', h.down], ['上传 Mbps', h.up], ['延迟 ms', h.ping]]) {
    const cell = node('span', fmt(value), 'history-number');
    cell.append(node('small', label));
    summary.append(cell);
  }
  const fields = node('dl', undefined, 'history-detail');
  for (const [label, value] of [
    ['开始出口 IP', h.ip || '未知'], ['结束出口 IP', h.endIdentity?.ip || '未复核'],
    ['出口估计地区', countryName(h.region)], ['测速机房', h.colo || '未知'],
    ['请求波动', Number.isFinite(h.jitter) ? fmt(h.jitter) + ' ms' : '未记录'],
    ['连接判断', h.route?.title || '旧记录 · 路径未验证'],
  ]) {
    const field = node('div');
    field.append(node('dt', label), node('dd', value));
    fields.append(field);
  }
  entry.append(summary, fields);
  return entry;
}

function compareHistory() {
  const base = history[Number($('reference').value)];
  const other = history[Number($('candidate').value)];
  const host = $('comparison-result');
  host.replaceChildren();
  $('comparison-note').textContent = '';
  if (!base || !other) return;
  if (base === other) {
    host.textContent = '请选择两条不同的记录。';
    return;
  }
  for (const [key, title, unit] of [['down', '下载', 'Mbps'], ['up', '上传', 'Mbps'], ['ping', '延迟', 'ms']]) {
    const diff = Number((other[key] - base[key]).toFixed(1));
    const cell = node('span', title);
    cell.append(node('strong', (diff > 0 ? '+' : '') + diff + ' ' + unit));
    host.append(cell);
  }
  const comparable = modes[base.mode] && base.mode === other.mode && base.colo && base.colo !== '未知' && base.colo === other.colo
    && (!base.endIdentity?.colo || base.endIdentity.colo === base.colo) && (!other.endIdentity?.colo || other.endIdentity.colo === other.colo);
  $('comparison-note').textContent = comparable
    ? '显示对比记录减去参照记录的差值。延迟下降表示响应更快。'
    : '差值为对比记录减去参照记录。测试模式或机房未能匹配，比较时请一并考虑。';
}

function render() {
  const host = $('history');
  host.replaceChildren();
  $('copy').disabled = !history.length;
  $('comparison').hidden = history.length < 2;
  if (!history.length) {
    host.append(node('div', '完成一次测速后，可在这里查看记录。积累两条即可比较。', 'empty'));
    return;
  }
  for (const h of history) host.append(historyEntry(h));
  if (history.length >= 2) {
    const refVal = $('reference').value;
    const candVal = $('candidate').value;
    const prevRef = refVal !== '' ? history[Number(refVal)]?.date : null;
    const prevCand = candVal !== '' ? history[Number(candVal)]?.date : null;
    const keepSelection = prevRef && prevCand && prevRef !== prevCand;
    for (const id of ['reference', 'candidate']) {
      const select = $(id);
      const savedDate = keepSelection ? (id === 'reference' ? prevRef : prevCand) : null;
      select.replaceChildren();
      history.forEach((h, i) => {
        const option = node('option', timeLabel(h) + ' · ' + (h.label || '未备注') + ' · ' + modeName(h));
        option.value = String(i);
        select.append(option);
      });
      const restoredIndex = savedDate ? history.findIndex(h => h.date === savedDate) : -1;
      select.value = restoredIndex >= 0 ? String(restoredIndex) : (id === 'reference' ? '1' : '0');
    }
    compareHistory();
  }
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function progress(n) {
  const amount = Math.max(0, Math.min(100, Math.round(n)));
  $('progress').value = amount;
  $('progress-value').textContent = amount + '%';
}

function plot(speed) {
  graph.push(speed);
  if (graph.length > 90) graph.shift();
  const max = Math.max(1, ...graph) * 1.15;
  if (graph.length === 1) {
    const y = (80 - graph[0] / max * 70).toFixed(1);
    $('trace').setAttribute('d', `M0.0 ${y} L6.0 ${y}`);
    return;
  }
  const points = graph.map((v, i) => (i ? 'L' : 'M') + (i * 900 / (graph.length - 1)).toFixed(1) + ' ' + (80 - v / max * 70).toFixed(1));
  $('trace').setAttribute('d', points.join(' '));
}

function traffic(n) {
  transferred += n;
  $('traffic').textContent = '已完成 ' + (transferred / 1e6).toFixed(1) + ' MB';
}

function metric(kind, mbps) {
  $(kind).textContent = fmt(mbps);
  $(kind + '-sub').textContent = fmt(mbps / 8) + ' MB/s';
}

async function request(path, signal, options = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; abort(); }, 20000);
  try {
    const start = performance.now();
    const response = await fetch(API + path, { ...options, cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw Error('测速服务返回 HTTP ' + response.status);
    const body = await response.arrayBuffer();
    return { response, body, ms: performance.now() - start };
  } catch (e) {
    if (timedOut) throw Error('请求超过 20 秒，请检查线路后重试');
    throw e;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function readIdentity(signal) {
  try {
    const result = await request('/cdn-cgi/trace?nonce=' + makeNonce(), signal);
    const fields = new URLSearchParams(new TextDecoder().decode(result.body).trim().replace(/\r?\n/g, '&'));
    return { ip: validIP(fields.get('ip')) ? fields.get('ip') : '未知', region: fields.get('loc') || '未知', colo: fields.get('colo') || '未知', date: new Date().toISOString() };
  } catch (e) {
    if (signal.aborted) throw e;
    return null;
  }
}

function randomData(n) {
  // Reuse a single pre-filled random buffer so upload timing is not skewed by main-thread CSPRNG work.
  if (!uploadPool || uploadPool.byteLength < n) {
    const size = Math.max(n, 256000);
    const next = new Uint8Array(size);
    const copied = uploadPool ? uploadPool.byteLength : 0;
    if (uploadPool) next.set(uploadPool, 0);
    for (let i = copied; i < size; i += 65536) crypto.getRandomValues(next.subarray(i, Math.min(i + 65536, size)));
    uploadPool = next;
  }
  return uploadPool.subarray(0, n);
}

async function bandwidth(kind, mode, ownerSignal) {
  const upload = kind === 'up';
  const cap = mode[kind];
  const phase = new AbortController();
  const abort = () => phase.abort();
  ownerSignal.addEventListener('abort', abort, { once: true });
  if (ownerSignal.aborted) abort();
  let phaseExpired = false;
  const phaseTimer = setTimeout(() => { phaseExpired = true; phase.abort(); }, Math.round(mode.seconds * 1000) + 2500);
  graph = [];
  $('trace').setAttribute('d', '');
  const start = performance.now();
  let allocated = 0, completed = 0, chunk = 256000;
  const elapsed = () => Math.max(.001, (performance.now() - start) / 1000);
  const average = () => completed * 8 / elapsed() / 1e6;
  function update() {
    if (completed) { metric(kind, average()); plot(average()); }
    progress((upload ? 55 : 10) + Math.min(1, Math.max(elapsed() / mode.seconds, completed / cap)) * 40);
  }
  async function worker() {
    while (!phase.signal.aborted && elapsed() < mode.seconds && allocated < cap) {
      const bytes = Math.min(chunk, cap - allocated);
      allocated += bytes;
      const path = upload ? '/__up?bytes=' + bytes : '/__down?bytes=' + bytes + '&nonce=' + makeNonce();
      const options = upload ? { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: randomData(bytes) } : {};
      let result;
      try {
        result = await request(path, phase.signal, options);
      } catch (e) {
        if (phaseExpired && !ownerSignal.aborted) break;
        throw e;
      }
      if (upload && Number(result.response.headers.get('cf-meta-upload-bytes')) !== bytes) {
        throw Error('服务端未确认完整上传，请重试');
      }
      if (!upload && result.body.byteLength !== bytes) throw Error('下载字节数不匹配，请重试');
      completed += bytes;
      traffic(bytes);
      chunk = Math.min(8e6, Math.max(256000, Math.round(bytes * 1200 / Math.max(1, result.ms))));
      update();
    }
  }
  const clock = setInterval(update, 500);
  const workers = [worker(), worker()];
  try {
    await Promise.all(workers);
    if (ownerSignal.aborted) throw new DOMException('已停止', 'AbortError');
    if (!completed) throw Error('没有完成有效传输');
    const result = average();
    metric(kind, result);
    return result;
  } catch (e) {
    // Cancel sibling requests without marking the entire run as user-cancelled.
    abort();
    await Promise.allSettled(workers);
    throw e;
  } finally {
    clearTimeout(phaseTimer);
    clearInterval(clock);
    ownerSignal.removeEventListener('abort', abort);
  }
}

function setRunning(running) {
  $('start').disabled = running;
  $('start').hidden = running;
  $('stop').hidden = !running;
  $('mode').disabled = running;
  $('label').disabled = running;
  renderBaseline();
}

async function remember(record) {
  function write() {
    try {
      const current = readHistory();
      history = [record, ...unsavedRecords, ...current].slice(0, 50);
    } catch { history = [record, ...history].slice(0, 50); }
    try {
      localStorage.setItem(KEY, JSON.stringify(history));
      persistence = true;
      unsavedRecords = [];
    } catch {
      persistence = false;
      unsavedRecords = [record, ...unsavedRecords].slice(0, 50);
    }
  }
  // Serialize the read/append/write cycle for concurrent runs from the same origin.
  if (globalThis.navigator?.locks) {
    try { await navigator.locks.request(KEY, write); return; } catch { /* Storage may be restricted. */ }
  }
  write();
}

async function start() {
  if (active) return;
  const controller = new AbortController();
  active = controller;
  const signal = controller.signal;
  const modeKey = $('mode').value;
  const mode = modes[modeKey];
  const label = $('label').value.trim();
  const testBaseline = readBaseline();
  let outcome = 'failed';
  let expired = false;
  const runTimer = setTimeout(() => { expired = true; controller.abort(); }, 90000);
  latestRecord = null;
  $('baseline-confirm').checked = false;
  $('baseline-status').textContent = '';
  const focusRunControls = document.activeElement === $('start');
  setRunning(true);
  if (focusRunControls) $('stop').focus();
  showIdentity(null, null);
  showRoute({ title: '正在查询出口', detail: '测速结束后将再查一次出口，与直连基准比较。' });
  progress(0);
  transferred = 0;
  traffic(0);
  $('trace').setAttribute('d', '');
  $('copy-status').textContent = '';
  for (const id of ['down', 'up', 'ping']) { $(id).textContent = '—'; $(id + '-sub').textContent = '等待测量'; }
  $('meta').textContent = '测速目标为 speed.cloudflare.com。';
  status('正在连接测速服务…');
  try {
    try { await window.toolboxAnalytics?.begin(); } catch { /* Measuring does not require analytics. */ }
    if (signal.aborted) throw new DOMException('测速已停止', 'AbortError');
    const before = await readIdentity(signal);
    showIdentity(before, null);
    status('1 / 3　测量请求延迟');
    const latencyRequest = () => request('/__down?bytes=0&nonce=' + makeNonce(), signal);
    await latencyRequest();
    const latencies = [];
    for (let i = 0; i < 5; i++) {
      latencies.push((await latencyRequest()).ms);
      progress((i + 1) * 2);
    }
    const ping = [...latencies].sort((a, b) => a - b)[2];
    const jitter = latencies.slice(1).reduce((sum, x, i) => sum + Math.abs(x - latencies[i]), 0) / 4;
    $('ping').textContent = fmt(ping);
    $('ping-sub').textContent = '波动 ' + fmt(jitter) + ' ms';
    status('2 / 3　正在测下载速度');
    const down = await bandwidth('down', mode, signal);
    status('3 / 3　正在测上传速度');
    const up = await bandwidth('up', mode, signal);
    status('正在复核出口…');
    const after = await readIdentity(signal);
    if (signal.aborted) throw new DOMException('测速已停止', 'AbortError');
    const route = classifyRoute(before, after, testBaseline);
    showRoute(route);
    showIdentity(before, after, true);
    const record = {
      date: new Date().toISOString(), mode: modeKey, label, down, up, ping, jitter,
      colo: before?.colo || '未知', ip: before?.ip || '未知', region: before?.region || '未知',
      bytes: transferred, endIdentity: after, route, baseline: testBaseline,
    };
    latestRecord = record;
    await remember(record);
    render();
    progress(100);
    outcome = 'complete';
    status(persistence ? '测速完成，已保存到本机' : '测速完成，请复制记录保存');
    $('meta').textContent = persistence ? '记录已加入下方测速记录。' : '本地存储不可用，关闭页面前请复制记录。';
  } catch (e) {
    if (signal.aborted && !expired) outcome = 'cancel';
    showRoute({ title: '本次测试未完成', detail: '已取得的出口信息仅对应查询当时的连接。' });
    if (outcome === 'cancel') status('测速已停止，未保存完整结果。');
    else status(expired ? '测速超过 90 秒，请检查线路后重试。' : '测速未完成：' + (e.message || '请检查网络连接'), true);
    $('meta').textContent = '当前数据为部分测量，未计入历史。已完成流量不含失败或中止的请求。';
  } finally {
    clearTimeout(runTimer);
    active = null;
    const returnFocus = document.activeElement === $('stop');
    setRunning(false);
    if (returnFocus) $('start').focus();
    $('start').textContent = '再测一次';
    try { window.toolboxAnalytics?.end(outcome); } catch { /* Keep controls available. */ }
  }
}

function exportCell(value) {
  const text = String(value ?? '').replace(/[\t\r\n]/g, ' ');
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}

async function copyHistory() {
  const rows = history.map(h => [
    h.date, h.mode, h.label, fmt(h.down), fmt(h.up), fmt(h.ping), h.colo, h.ip,
    h.endIdentity?.ip || '未复核', countryName(h.region), h.route?.title || '旧记录 · 路径未验证',
    h.baseline?.ip || '', h.baseline?.date || '',
  ].map(exportCell).join('\t'));
  const text = ['时间\t模式\t节点备注\t下载Mbps\t上传Mbps\t延迟ms\t测速机房\t开始出口IP\t结束出口IP\t出口国家地区估计\t连接判断\t基准IP\t基准日期', ...rows].join('\n');
  try {
    if (!navigator.clipboard?.writeText) throw Error('clipboard');
    await navigator.clipboard.writeText(text);
  } catch {
    const field = node('textarea');
    field.value = text;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw Error('copy');
    } catch {
      $('copy-status').textContent = '当前浏览器禁止自动复制，可展开记录后选中内容复制。';
      return;
    } finally { field.remove(); $('copy').focus(); }
  }
  $('copy-status').textContent = '已复制 ' + history.length + ' 条记录，可粘贴到表格或备忘录。';
}

function showMode() {
  const mode = modes[$('mode').value];
  $('mode-help').textContent = '下载最多 ' + mode.down / 1e6 + ' MB，上传最多 ' + mode.up / 1e6 + ' MB。';
}

$('settings').addEventListener('submit', event => { event.preventDefault(); start(); });
$('stop').addEventListener('click', () => active?.abort());
$('mode').addEventListener('change', showMode);
$('copy').addEventListener('click', copyHistory);
$('baseline-confirm').addEventListener('change', renderBaseline);
$('save-baseline').addEventListener('click', saveBaseline);
for (const id of ['reference', 'candidate']) $(id).addEventListener('change', compareHistory);
window.addEventListener('pagehide', () => active?.abort());
window.addEventListener('storage', e => {
  if (e.key === BASE_KEY || e.key === null) { baseline = readBaseline(); renderBaseline(); }
  if (e.key === KEY || e.key === null) {
    try { history = [...unsavedRecords, ...readHistory()].slice(0, 50); render(); } catch { /* Keep this tab usable. */ }
  }
});
try { history = readHistory(); } catch { persistence = false; }
baseline = readBaseline();
renderBaseline();
showMode();
render();
if (!persistence) $('copy-status').textContent = '本地历史暂不可用，测速后可复制记录保存。';

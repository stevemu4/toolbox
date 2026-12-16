'use strict';

/**
 * @typedef {{down:number, ping:number, bytes:number, date:string}} Domestic
 * @typedef {{ip: string, region: string, date: string}} Baseline
 * @typedef {Baseline & {colo: string}} Identity
 * @typedef {{code: string, title: string, detail: string}} RouteResult
 * @typedef {{id: string, date: string, mode?: string, label?: string, domestic?:Domestic|null, down: number,
 *   up: number, ping: number, jitter?: number, bytes?: number, ip?: string, colo?: string,
 *   region?: string, endIdentity?: Identity | null, route?: RouteResult, baseline?: Baseline | null}} SpeedRecord
 * @typedef {{name: string, down: number, up: number, seconds: number}} SpeedMode
 * @typedef {{begin: () => Promise<void>, end: (result: string) => void}} SpeedAnalytics
 * @typedef {{mode: HTMLSelectElement, target: HTMLSelectElement, 'cn-confirm':HTMLInputElement, 'cn-save':HTMLButtonElement, reference: HTMLSelectElement, candidate: HTMLSelectElement,
 *   progress: HTMLProgressElement, label: HTMLInputElement, 'baseline-confirm': HTMLInputElement,
 *   start: HTMLButtonElement, 'save-baseline': HTMLButtonElement, copy: HTMLButtonElement}} SpeedControls
 */

/** @template {string} K
 *  @param {K} id
 *  @returns {K extends keyof SpeedControls ? SpeedControls[K] : HTMLElement}
 */
function $(id) {
  const element = document.getElementById(id);
  if (!element) throw Error('缺少测速控件 ' + id);
  return /** @type {K extends keyof SpeedControls ? SpeedControls[K] : HTMLElement} */ (element);
}

const sides = /** @type {const} */ (['reference', 'candidate']);
const analytics = () => /** @type {Window & {toolboxAnalytics?: SpeedAnalytics}} */ (window).toolboxAnalytics;
const API = 'https://speed.cloudflare.com';
const KEY = 'vpn-speed-history-v1';
const BASE_KEY = 'vpn-speed-baseline-v1';
/** @type {Record<string, SpeedMode>} */
const modes = {
  light: { name: '省流量', seconds: 4, down: 6e6, up: 2e6 },
  quick: { name: '快速', seconds: 6, down: 40e6, up: 16e6 },
  standard: { name: '标准', seconds: 12, down: 160e6, up: 64e6 },
};
/** @type {SpeedRecord[]} */
let history = [];
/** @type {Baseline | null} */
let baseline = null;
/** @type {AbortController | null} */
let active = null;
/** @type {SpeedRecord | null} */
let latestRecord = null;
let transferred = 0;
/** @type {number[]} */
let graph = [];
let persistence = true;
/** @type {SpeedRecord[]} */
let unsavedRecords = [];
/** @type {Uint8Array<ArrayBuffer> | null} */
let uploadPool = null;
// No pin until the user chooses a pair. A pin that aged out must never silently
// fall back to another record at the same position.
/** @type {{ reference: string, candidate: string } | null} */
let pinnedPair = null;

const CN_KEY = 'toolbox-cn-direct-v1';
const CN_URL = 'https://cdn.npmmirror.com/packages/typescript/5.9.3/typescript-5.9.3.tgz';
/** @type {Domestic|null} */
let domestic = null;
let paired = false;

function readDomesticBase() {
  try {
    const data = JSON.parse(localStorage.getItem(CN_KEY) || 'null');
    if (data && Number.isFinite(data.down) && data.down > 0 && Number.isFinite(data.ping) &&
        Number.isFinite(Date.parse(data.date)) && [1e6,4e6].includes(data.bytes)) return /** @type {Domestic} */ (data);
  } catch { /* No persistent storage. */ }
  return null;
}

function renderDomestic() {
  const base = readDomesticBase();
  $('base-link').textContent=base?'查看或更新国内基准 ↓':'首次使用？先测直连基准 ↓';
  $('cn-info').textContent = base
    ? '上次直连 · ' + new Date(base.date).toLocaleString('zh-CN') + ' · ' + fmt(base.down) + ' Mbps · ' + fmt(base.ping) + ' ms · ' + base.bytes / 1e6 + ' MB。更换网络后请重测。'
    : '先关闭节点，测一次国内速度。再连上节点，选择「国内 + 海外」对照。';
  $('cn-ref').textContent = fmt(base?.down);
  $('cn-down').textContent = fmt(domestic?.down);
  $('cn-ping').textContent = fmt(domestic?.ping);
  let note = base ? '直连基准为历史读数。' : '未设置基准 · 关闭代理后可在下方测量。';
  if (base && domestic) {
    const delta = (domestic.down / base.down - 1) * 100;
    note = base.date === domestic.date ? '已保存本次直连读数。' :
      base.bytes !== domestic.bytes ? '样本大小不同，建议用相同模式复测。' :
      '当前国内下载较直连基准 ' + (delta > 0 ? '+' : '') + delta.toFixed(1) + '% · 请核对分流规则。';
  }
  $('cn-delta').textContent = note;
  $('cn-save').disabled = !!active || !$('cn-confirm').checked;
  $('cn-confirm').disabled = !!active;
}

/** @param {AbortSignal} signal @param {number} size */
async function domesticSample(signal, size) {
  const start = performance.now();
  const response = await fetch(CN_URL, {
    signal, cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
    headers:{Range:'bytes=0-' + (size-1)}
  });
  if (response.status !== 206 || Number(response.headers.get('content-length')) !== size) {
    await response.body?.cancel();
    throw Error('镜像未确认分段长度');
  }
  const bytes = (await response.arrayBuffer()).byteLength;
  if (bytes !== size) throw Error('国内下载不完整');
  return Math.max(.1, performance.now()-start);
}

/** @param {AbortSignal} owner @param {number} bytes */
async function measureDomestic(owner, bytes) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  owner.addEventListener('abort',cancel,{once:true});
  const timer = setTimeout(cancel,18000);
  try {
    owner.throwIfAborted();
    $('cn-state').textContent='测量延迟…';
    status('连接国内镜像…');
    const sample = () => domesticSample(controller.signal,1);
    await sample();
    const times = [];
    for (let i=0;i<3;i++) times.push(await sample());
    const ping = times.sort((a,b)=>a-b)[1];
    $('cn-ping').textContent=fmt(ping);
    $('cn-state').textContent='测量下载…';
    status('正在测国内下载…');
    const ms = await domesticSample(controller.signal,bytes);
    owner.throwIfAborted();
    traffic(bytes);
    $('cn-state').textContent='已完成 · '+bytes/1e6+' MB';
    return {down:bytes*8/ms/1000,ping,bytes,date:new Date().toISOString()};
  } finally {
    clearTimeout(timer);
    owner.removeEventListener('abort',cancel);
  }
}

function makeNonce() {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

/** @param {unknown} ip @returns {ip is string} */
function validIP(ip) {
  if (typeof ip !== 'string') return false;
  if (ip.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(ip)) return false;
    try { return Boolean(new URL('http://[' + ip + ']/').hostname); } catch { return false; }
  }
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(n => Number(n) <= 255);
}

/** @param {unknown} ip */
function normalizedIP(ip) {
  if (!validIP(ip)) return '';
  if (!ip.includes(':')) return ip.split('.').map(Number).join('.');
  return new URL('http://[' + ip + ']/').hostname;
}

/** @param {unknown} a @param {unknown} b */
function sameIP(a, b) { return validIP(a) && normalizedIP(a) === normalizedIP(b); }

/** @param {string|undefined} code */
function countryName(code) {
  if (code === 'T1') return '匿名网络（无地区）';
  if (!code || code === 'XX' || !/^[A-Z]{2}$/.test(code)) return '未知';
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) + ' (' + code + ')'; }
  catch { return code; }
}

/** @returns {SpeedRecord[]} */
function readHistory() {
  const values = JSON.parse(localStorage.getItem(KEY) || '[]');
  if (!Array.isArray(values)) throw Error('历史记录格式异常');
  /** @type {SpeedRecord[]} */
  const records = values.filter(row => row && ['down', 'up', 'ping'].every(key => Number.isFinite(row[key]) && row[key] >= 0)).slice(0, 50);
  // Pre-ID histories get deterministic per-date keys. Persist these only on the
  // next successful append. Keep the two records distinct even in one millisecond.
  const ids = new Set(records.map(row => row.id));
  const seen = new Set();
  for (const row of records) {
    if (typeof row.id !== 'string' || !row.id || seen.has(row.id)) {
      const prefix = ['legacy', Date.parse(row.date) || 0, row.down, row.up, row.ping].join('-') + '-';
      let n = 1;
      while (ids.has(prefix + n)) n++;
      row.id = prefix + n;
      ids.add(row.id);
    }
    seen.add(row.id);
  }
  return records;
}

/** @returns {Baseline | null} */
function readBaseline() {
  try {
    const saved = JSON.parse(localStorage.getItem(BASE_KEY) || 'null');
    return saved && validIP(saved.ip) && Number.isFinite(Date.parse(saved.date)) ? saved : null;
  } catch { return null; }
}

/** @param {Identity|null} before @param {Identity|null} after @param {Baseline|null} base */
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

/** @param {Pick<RouteResult,"title"|"detail">} route */
function showRoute(route) {
  $('route-state').textContent = route.title;
  $('route-detail').textContent = route.detail;
}

/** @param {Identity|null} before @param {Identity|null} after */
function showIdentity(before, after, final = false) {
  if (!before && !after) {
    $('exit-ip').textContent = '—';
    $('exit-region').textContent = '—';
    $('server-colo').textContent = '—';
    return;
  }
  /** @param {string} a @param {string} b */
  const range = (a, b) => a === b ? a : a + ' → ' + b;
  if (!final) {
    const only = before || after;
    if (!only) return;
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
  if ($('save-baseline').disabled || !latestRecord?.ip || !latestRecord.region) return;
  const data = { ip: latestRecord.ip, region: latestRecord.region, date: latestRecord.date };
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(data));
    baseline = data;
    $('baseline-confirm').checked = false;
    $('baseline-status').textContent = '已保存基准，下次测速时生效。';
    renderBaseline();
  } catch { $('baseline-status').textContent = '本地存储不可用，基准未保存。'; }
}

/** @param {number | undefined} n */
const fmt = n => n !== undefined && Number.isFinite(n) ? n.toFixed(n >= 100 ? 0 : 1) : '—';
/** @param {SpeedRecord} h */
function modeName(h) { return modes[h.mode || '']?.name || '未记录模式'; }
/** @param {SpeedRecord} h */
function timeLabel(h) {
  return Number.isFinite(Date.parse(h.date))
    ? new Date(h.date).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    : '时间未知';
}

/** @template {keyof HTMLElementTagNameMap} K
 *  @param {K} tag
 *  @param {string} [content]
 *  @param {string} [className]
 */
function node(tag, content, className) {
  const el = document.createElement(tag);
  if (content !== undefined) el.textContent = content;
  if (className) el.className = className;
  return el;
}

/** @param {SpeedRecord} h */
function historyEntry(h) {
  const entry = node('details', undefined, 'history-entry panel');
  const summary = node('summary');
  const title = node('span', h.label || '未备注线路', 'history-name');
  title.append(node('small', timeLabel(h) + ' · ' + modeName(h) + (h.domestic ? ' · 国内 ↓ ' + fmt(h.domestic.down) + ' Mbps' : '')));
  summary.append(title);
  for (const [label, value] of /** @type {const} */ ([['海外下载 Mbps', h.down], ['海外上传 Mbps', h.up], ['海外延迟 ms', h.ping]])) {
    const cell = node('span', fmt(value), 'history-number');
    cell.append(node('small', label));
    summary.append(cell);
  }
  const fields = node('dl', undefined, 'history-detail');
  for (const [label, value] of [
    ['国内下载', h.domestic ? fmt(h.domestic.down)+' Mbps' : '未记录'], ['国内延迟',h.domestic ? fmt(h.domestic.ping)+' ms' : '未记录'],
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

function selectedRecords() {
  if (history.length < 2) return history;
  return sides.map(id => history.find(row => row.id === $(id).value));
}

/** @param {SpeedRecord} base @param {SpeedRecord} other */
function comparisonLimits(base, other) {
  const warnings = [];
  for (const [side, h] of /** @type {const} */ ([['参照', base], ['对比', other]])) {
    if (!validIP(h.ip)) warnings.push(side + '记录开始出口未取得');
    if (!validIP(h.endIdentity?.ip)) warnings.push(side + '记录结束出口未复核');
    else if (validIP(h.ip) && !sameIP(h.ip, h.endIdentity.ip)) warnings.push(side + '记录测试中出口改变');
  }
  if (!base.mode || !Object.prototype.hasOwnProperty.call(modes, base.mode) || base.mode !== other.mode) warnings.push('测试模式未能匹配');
  const sameColo = base.colo && base.colo !== '未知' && base.colo === other.colo
    && base.endIdentity?.colo === base.colo && other.endIdentity?.colo === other.colo;
  if (!sameColo) warnings.push('测速机房未能匹配或未复核');
  return warnings.join('，');
}

function compareHistory() {
  const [base, other] = selectedRecords();
  const host = $('comparison-result');
  host.replaceChildren();
  $('comparison-note').textContent = '';
  for (const [id, row] of /** @type {const} */ ([['reference', base], ['candidate', other]])) {
    $(id + '-summary').textContent = row
      ? [row.label || '未备注', modeName(row), row.colo || '机房未知', '↓ ' + fmt(row.down) + ' Mbps'].join(' · ')
      : '';
  }
  $('copy-status').textContent = '';
  $('copy').disabled = !base || !other || base === other;
  $('recent-pair').hidden = !pinnedPair;
  if (!base || !other) {
    host.textContent = '所选记录已不在最近 50 条中，请重新选择。';
    return;
  }
  if (base === other) {
    host.textContent = '请选择两条不同的记录。';
    return;
  }
  for (const [key, title, unit] of /** @type {const} */ ([['down', '海外下载', 'Mbps'], ['up', '海外上传', 'Mbps'], ['ping', '海外延迟', 'ms']])) {
    const diff = Number((other[key] - base[key]).toFixed(1));
    const cell = node('span', title);
    cell.append(node('strong', (diff > 0 ? '+' : '') + diff + ' ' + unit));
    host.append(cell);
  }
  if (other.domestic && base.domestic && other.domestic.bytes === base.domestic.bytes) {
    const cell = node('span','国内下载');
    const diff = other.domestic.down - base.domestic.down;
    cell.append(node('strong', (diff>0?'+':'')+diff.toFixed(1)+' Mbps'));
    host.append(cell);
  }
  const limits = comparisonLimits(base, other);
  $('comparison-note').textContent = limits
    ? '差值为对比记录减去参照记录。' + limits + '，仅供参考。'
    : '显示对比记录减去参照记录的差值。延迟下降表示响应更快。';
  $('comparison-note').classList.toggle('caution', Boolean(limits));
}

function renderComparison() {
  for (const id of sides) {
    const select = $(id);
    const choice = pinnedPair ? pinnedPair[id] : history[id === 'reference' ? 1 : 0].id;
    select.replaceChildren();
    const missing = !history.some(row => row.id === choice);
    if (missing) {
      const prompt = node('option', '请重新选择');
      prompt.value = '';
      prompt.disabled = true;
      select.append(prompt);
    }
    history.forEach((h, i) => {
      const option = node('option', (i + 1) + '. ' + timeLabel(h) + ' · ' + (h.label || '未备注'));
      option.value = h.id;
      select.append(option);
    });
    select.value = missing ? '' : choice;
  }
  compareHistory();
}

function render() {
  const host = $('history');
  host.replaceChildren();
  $('copy-status').textContent = '';
  $('copy').disabled = !history.length;
  $('copy').textContent = history.length >= 2 ? '复制所选两条摘要' : '复制本次摘要';
  $('share-row').hidden = !history.length;
  $('copy-all').textContent = '复制全部 ' + history.length + ' 条完整记录';
  $('comparison').hidden = history.length < 2;
  if (history.length < 2 && pinnedPair) {
    pinnedPair = null;
    $('copy-status').textContent = '所选记录已不在当前历史中，待有两条记录后再比较。';
  }
  if (!history.length) {
    host.append(node('div', '完成一次测速后，可在这里查看记录。积累两条即可比较。', 'empty'));
    return;
  }
  for (const h of history) host.append(historyEntry(h));
  if (history.length >= 2) renderComparison();
}

/** @param {string} message */
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

/** @param {number} n */
function progress(n) {
  const amount = Math.max(0, Math.min(100, Math.round(paired ? 20 + .8*n : n)));
  $('progress').value = amount;
  $('progress-value').textContent = amount + '%';
}

/** @param {number} speed */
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

/** @param {number} n */
function traffic(n) {
  transferred += n;
  $('traffic').textContent = '已完成 ' + (transferred / 1e6).toFixed(1) + ' MB';
}

/** @param {string} kind @param {number} mbps */
function metric(kind, mbps) {
  $(kind).textContent = fmt(mbps);
  $(kind + '-sub').textContent = fmt(mbps / 8) + ' MB/s';
}

/** @param {string} path @param {AbortSignal} signal @param {RequestInit} [options] */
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

/** @param {AbortSignal} signal */
async function readIdentity(signal) {
  try {
    const result = await request('/cdn-cgi/trace?nonce=' + makeNonce(), signal);
    const fields = new URLSearchParams(new TextDecoder().decode(result.body).trim().replace(/\r?\n/g, '&'));
    const ip = fields.get('ip');
    return { ip: validIP(ip) ? ip : '未知', region: fields.get('loc') || '未知', colo: fields.get('colo') || '未知', date: new Date().toISOString() };
  } catch (e) {
    if (signal.aborted) throw e;
    return null;
  }
}

/** @param {number} n */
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

/** @param {'down'|'up'} kind @param {SpeedMode} mode @param {AbortSignal} ownerSignal */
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
  $('chart-label').textContent = (upload ? '上传' : '下载') + ' · 本阶段累计平均速率（Mbps）';
  $('chart-detail').hidden = false;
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

/** @param {boolean} running */
function setRunning(running) {
  $('start').disabled = running;
  $('start').hidden = running;
  $('stop').hidden = !running;
  $('mode').disabled = running;
  $('target').disabled = running;
  renderDomestic();
  $('label').disabled = running;
  renderBaseline();
}

/** @param {SpeedRecord} record */
async function remember(record) {
  function write() {
    try {
      const current = readHistory();
      history = [record, ...unsavedRecords, ...current].slice(0, 50);
    } catch {
      // A broken read is not an empty history. Preserve the existing store.
      history = [record, ...history].slice(0, 50);
      persistence = false;
      unsavedRecords = [record, ...unsavedRecords].slice(0, 50);
      return;
    }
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

async function start(saveDirect = false) {
  if (active || (saveDirect && !$('cn-confirm').checked)) return;
  const target = saveDirect ? 'cn' : $('target').value || 'global';
  const cnOnly = target==='cn';
  const baseFocus=saveDirect && document.activeElement===$('cn-save');
  domestic = null;
  paired = false;
  $('cn-confirm').checked=false;
  $('cn-note').textContent=saveDirect?'正在测量国内直连基准…':'';
  $('domestic').hidden=target==='global';
  $('international').hidden=cnOnly;
  $('cn-state').textContent='等待开始';
  $('cf-state').textContent='等待开始';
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
  if (focusRunControls||baseFocus) $('stop').focus();
  showIdentity(null, null);
  showRoute(cnOnly ? {title:'本次仅测国内', detail:'本次未请求海外出口信息。'} : { title: '等待查询出口', detail: '海外测速结束后将再查一次出口，与直连基准比较。' });
  progress(0);
  transferred = 0;
  traffic(0);
  $('chart-label').textContent = '等待传输采样';
  $('chart-detail').hidden = true;
  $('trace').setAttribute('d', '');
  $('copy-status').textContent = '';
  for (const id of ['down', 'up', 'ping']) { $(id).textContent = '—'; $(id + '-sub').textContent = '等待测量'; }
  $('meta').textContent = '测试按当前分流规则进行。国内镜像仅测下载与延迟。';
  status('正在连接测速服务…');
  try {
    try { await analytics()?.begin(); } catch { /* Measuring does not require analytics. */ }
    if (signal.aborted) throw new DOMException('测速已停止', 'AbortError');
    if (target !== 'global') {
      try {
        domestic = await measureDomestic(signal,modeKey==='light'?1e6:4e6);
      } catch(error) {
        $('cn-state').textContent=signal.aborted?'已停止':'镜像暂不可用';
        if (signal.aborted || cnOnly) throw error;
      }
      if (cnOnly && domestic) {
        outcome='complete';
        progress(100);
        if (saveDirect) {
          try {
            localStorage.setItem(CN_KEY, JSON.stringify(domestic));
            $('cn-note').textContent='已更新直连基准。现在可以连接节点再次测速。';
          } catch { $('cn-note').textContent='本机存储不可用，未保存直连基准。'; }
        }
        renderDomestic();
        status('国内测速完成');
        $('meta').textContent = saveDirect ? $('cn-note').textContent : '本次为国内镜像下载，仅展示当前读数。';
        return;
      }
      renderDomestic();
      paired=true;
      progress(0);
    }
    $('cf-state').textContent='查询出口…';
    status('连接海外测速服务…');
    const before = await readIdentity(signal);
    $('cf-state').textContent=before?.colo || '机房未知';
    showIdentity(before, null);
    status('1 / 3　测量请求延迟');
    const latencyRequest = () => request('/__down?bytes=0&nonce=' + makeNonce(), signal);
    await latencyRequest();
    /** @type {number[]} */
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
      id: makeNonce(), date: new Date().toISOString(), mode: modeKey, label, down, up, ping, jitter,
      colo: before?.colo || '未知', ip: before?.ip || '未知', region: before?.region || '未知',
      domestic, bytes: transferred, endIdentity: after, route, baseline: testBaseline,
    };
    latestRecord = record;
    await remember(record);
    render();
    progress(100);
    outcome = 'complete';
    $('chart-label').textContent = '上传阶段已完成 · 累计平均速率（Mbps）';
    $('cf-state').textContent=$('server-colo').textContent;
    status(persistence ? (paired && !domestic ? '国内测速失败，海外结果已保存' : '测速完成，已保存到本机') : '测速完成，请复制记录保存');
    $('meta').textContent = !persistence ? '本地存储不可用，关闭页面前请复制记录。' : paired && !domestic ? '国内镜像未返回有效数据，可选择仅国内重试。' : '海外速度仅代表本次接入的 Cloudflare 机房。';
  } catch (e) {
    if (signal.aborted && !expired) outcome = 'cancel';
    if (!cnOnly) $('cf-state').textContent=signal.aborted?'已中止':'未完成';
    if(saveDirect)$('cn-note').textContent='基准测量未完成，之前的基准已保留。';
    if (!cnOnly) showRoute({ title: '本次测试未完成', detail: '已取得的出口信息仅对应查询当时的连接。' });
    if (outcome === 'cancel') status('测速已停止，未保存完整结果。');
    else status(expired ? '测速超过 90 秒，请检查线路后重试。' : '测速未完成：' + (e instanceof Error && e.message || '请检查网络连接'), true);
    $('meta').textContent = cnOnly ? '未更新直连基准。请检查国内镜像连接后重试。' : '当前数据为部分测量，未计入历史。已完成流量不含失败或中止的请求。';
  } finally {
    clearTimeout(runTimer);
    active = null;
    paired=false;
    const returnFocus = document.activeElement === $('stop');
    setRunning(false);
    if (returnFocus) (baseFocus ? $('cn-confirm') : $('start')).focus();
    $('start').textContent = saveDirect ? '开始测速' : '再测一次';
    try { analytics()?.end(outcome); } catch { /* Keep controls available. */ }
  }
}

/** @param {unknown} value */
function exportCell(value) {
  const text = String(value ?? '').replace(/[\t\r\n]/g, ' ');
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}

function fullHistoryText() {
  const rows = history.map(h => [
    h.date, h.mode, h.label, fmt(h.down), fmt(h.up), fmt(h.ping), h.colo, h.ip,
    h.endIdentity?.ip || '未复核', countryName(h.region), h.route?.title || '旧记录 · 路径未验证',
    h.baseline?.ip || '', h.baseline?.date || '', fmt(h.domestic?.down), fmt(h.domestic?.ping), h.domestic?.bytes ?? '',
  ].map(exportCell).join('\t'));
  return ['时间\t模式\t节点备注\t海外下载Mbps\t海外上传Mbps\t海外延迟ms\t测速机房\t开始出口IP\t结束出口IP\t出口国家地区估计\t连接判断\t基准IP\t基准日期\t国内下载Mbps\t国内延迟ms\t国内字节', ...rows].join('\n');
}

/** @param {SpeedRecord[]} records */
function summaryText(records) {
  const limits = records.length === 2 ? comparisonLimits(records[0], records[1]) : '';
  const rows = records.map((h, i) => [
    records.length === 1 ? '本次' : i ? '对比' : '参照',
    modeName(h), fmt(h.down), fmt(h.up), fmt(h.ping), fmt(h.domestic?.down), fmt(h.domestic?.ping),
    limits || (validIP(h.ip) && sameIP(h.ip, h.endIdentity?.ip) ? '前后出口一致' : '前后出口不同或未复核'),
  ].map(exportCell).join('\t'));
  return ['测速摘要\t模式\t海外下载Mbps\t海外上传Mbps\t海外延迟ms\t国内下载Mbps\t国内延迟ms\t比较说明', ...rows].join('\n');
}

async function copyHistory(full = false) {
  const records = full ? history : selectedRecords().filter(h => h !== undefined);
  if (!records.length) return;
  if (!full && history.length >= 2 && (records.length !== 2 || records[0] === records[1])) return;
  const text = full ? fullHistoryText() : summaryText(records);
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
    } finally { field.remove(); $(full ? 'copy-all' : 'copy').focus(); }
  }
  $('copy-status').textContent = '已复制 ' + records.length + (full ? ' 条完整记录，包含 IP 和备注。' : ' 条摘要，已隐藏 IP、直连基准、备注和时间。');
}

function showMode() {
  const mode = modes[$('mode').value];
  const target = $('target').value || 'global';
  const cn = $('mode').value === 'light' ? 1 : 4;
  const amount = (target==='global'?0:cn) + (target==='cn'?0:(mode.down+mode.up)/1e6);
  $('mode-help').textContent = mode.name+' · 最多 '+amount+' MB，另计请求开销。';
  $('cn-save').textContent = '测量并保存国内基准 · '+cn+' MB';
  if (!active) {
    $('domestic').hidden=target==='global';
    $('international').hidden=target==='cn';
  }
}

$('settings').addEventListener('submit', event => { event.preventDefault(); start(); });
$('stop').addEventListener('click', () => active?.abort());
$('mode').addEventListener('change', showMode);
$('target').addEventListener('change', showMode);
$('cn-confirm').addEventListener('change',renderDomestic);
$('cn-save').addEventListener('click',()=>start(true));
window.addEventListener('storage',e=>{if(e.key===CN_KEY||e.key===null)renderDomestic()});
renderDomestic();
$('copy').addEventListener('click', () => copyHistory());
$('copy-all').addEventListener('click', () => copyHistory(true));
$('baseline-confirm').addEventListener('change', renderBaseline);
$('save-baseline').addEventListener('click', saveBaseline);
for (const id of sides) $(id).addEventListener('change', () => {
  pinnedPair = { reference: $('reference').value, candidate: $('candidate').value };
  compareHistory();
});
$('recent-pair').addEventListener('click', () => {
  pinnedPair = null;
  renderComparison();
  $('reference').focus();
});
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

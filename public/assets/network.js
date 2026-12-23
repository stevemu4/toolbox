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
 * @typedef {{'ai-run':HTMLButtonElement, 'ai-progress':HTMLProgressElement, 'ai-udp':HTMLInputElement, 'ai-clear':HTMLButtonElement, mode: HTMLSelectElement, target: HTMLSelectElement, 'cn-confirm':HTMLInputElement, 'cn-save':HTMLButtonElement, reference: HTMLSelectElement, candidate: HTMLSelectElement,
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
  $('ai-run').disabled = running;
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

// Browser-only diagnostics. Never forward probes through the toolbox backend.
(() => {
  const key = 'toolbox-ai-checks-v1';
  const names = ['Claude', 'Anthropic API', 'Gemini'];
  const urls = ['https://claude.ai/cdn-cgi/trace', 'https://api.anthropic.com/cdn-cgi/trace', 'https://gemini.google.com/', API + '/cdn-cgi/trace'];
  const servers = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];
  /** @typedef {{phase:string, round:number, target:number, state:string, ms:number, ip?:string, region?:string}} Sample */
  /** @typedef {{date:string,label:string,rate:string,detail:string,signature:string}} Check */
  /** @type {Check[]} */
  let recent = [];
  let csv = '';

  /** @param {AbortSignal} signal @param {number} ms */
  function wait(signal, ms) {
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve(null);
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, {once:true});
      if (signal.aborted) finish();
    });
  }

  /** @param {AbortSignal} owner @param {number} target @param {string} phase @param {number} round @param {number} limit
   * @returns {Promise<Sample>} */
  async function probe(owner, target, phase, round, limit) {
    owner.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    owner.addEventListener('abort', abort, {once:true});
    const timer = setTimeout(abort, limit);
    const start = performance.now();
    const elapsed = () => Math.max(1, Math.round(performance.now()-start));
    const base = {target, phase, round};
    try {
      const gemini = target === 2;
      const response = await fetch(urls[target] + '?nonce=' + makeNonce(), {
        method:gemini ? 'HEAD' : 'GET', mode:gemini ? 'no-cors' : 'cors',
        // Browsers require follow for opaque HEAD probes. No credentials on any hop.
        redirect:gemini ? 'follow' : 'error',
        credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer', signal:controller.signal,
      });
      const ms = elapsed();
      if (gemini && response.type === 'opaque') return {...base, ms, state:'收到响应'};
      if (!response.ok) return {...base, ms, state:'HTTP ' + response.status};
      if (gemini) return {...base, ms, state:'收到响应'};
      const body = await response.text();
      const ip = /^ip=([a-f0-9:.]+)\r?$/im.exec(body)?.[1];
      const region = /^loc=([A-Z]{2})\r?$/m.exec(body)?.[1];
      if (!validIP(ip)) return {...base, ms, state:'无法验证'};
      return {...base, ms, state:'收到响应', ip:normalizedIP(ip), region};
    } catch {
      owner.throwIfAborted();
      return {...base, ms:elapsed(), state:controller.signal.aborted ? '超时' : '失败或受限'};
    } finally {
      clearTimeout(timer);
      owner.removeEventListener('abort', abort);
    }
  }

  // One ICE gather per endpoint. No media capture, no peer or signaling service.
  /** @param {AbortSignal} signal @param {number} server @param {number} round @returns {Promise<Sample>} */
  function gather(signal, server, round) {
    signal.throwIfAborted();
    const start = performance.now();
    return new Promise(resolve => {
      /** @type {RTCPeerConnection | undefined} */
      let pc;
      let done = false;
      const abort = () => finish('停止');
      const timer = setTimeout(() => finish('超时'), 3800);
      /** @param {string} state @param {string} [ip] */
      function finish(state, ip) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        pc?.close();
        resolve({target:4+server, round, phase:'UDP', state, ip, ms:Math.round(performance.now()-start)});
      }
      signal.addEventListener('abort', abort, {once:true});
      try {
        const peer = pc = new RTCPeerConnection({iceServers:[{urls:servers[server]}]});
        peer.onicecandidate = ({candidate:c}) => {
          if (!c) return finish('无可见地址');
          if (c.type === 'srflx' && c.protocol === 'udp' && validIP(c.address)) finish('收到响应', normalizedIP(c.address));
        };
        peer.createDataChannel('probe');
        peer.createOffer().then(offer => done ? undefined : peer.setLocalDescription(offer))
          .catch(() => finish('浏览器受限'));
      } catch { finish('浏览器受限'); }
    });
  }

  /** @param {Sample} s */
  const ok = s => s.state === '收到响应';
  /** @param {Sample[]} list */
  const count = list => list.filter(ok).length;
  /** @param {Sample[]} list */
  const ratio = list => count(list) + '/' + list.length;
  /** @param {Sample[]} list */
  function middle(list) {
    const t = list.filter(ok).map(s => s.ms).sort((a,b) => a-b);
    const n = t.length;
    return n ? Math.round((t[(n-1)>>1]+t[n>>1])/2) + ' ms' : '—';
  }
  /** @param {Sample[]} list */
  function percent(list) {
    return list.length ? Number((100*count(list)/list.length).toFixed(1)) + '%' : '—';
  }
  /** @param {Sample[]} concurrent @param {Sample[]} serial */
  function draw(concurrent, serial) {
    $('ai-progress').value = concurrent.length + serial.length;
    $('ai-total').textContent = '并发响应 ' + ratio(concurrent) + ' · 串行 ' + ratio(serial);
    $('ai-cards').replaceChildren(...names.map((name, i) => {
      const group = concurrent.filter(s => s.target === i);
      const seq = serial.filter(s => s.target === i);
      const card = node('div', undefined, 'ai-card');
      const strip = node('div', undefined, 'ai-strip');
      strip.setAttribute('aria-hidden','true');
      for (let j=0; j<12; j++) {
        const sample = group[j];
        const bar = node('span', '', !sample ? '' : ok(sample) ? 'received' : 'missed');
        if (sample) bar.title = '第 ' + (j+1) + ' 轮 · ' + sample.state + ' · ' + sample.ms + ' ms';
        strip.append(bar);
      }
      const timeouts = group.filter(s => s.state === '超时').length;
      card.append(node('h3',name), node('strong',percent(group)), strip,
        node('p', '并发响应 ' + ratio(group) + ' · 中位 ' + middle(group)),
        node('p','超时 ' + timeouts + ' · 其他失败 ' + (group.length-count(group)-timeouts) + ' · 串行 ' + ratio(seq)));
      return card;
    }));
  }

  function loadChecks() {
    try {
      const data = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(data)) recent = data.filter(x => x && ['date','label','detail','rate','signature'].every(k => typeof x[k] === 'string')).slice(0,10);
    } catch { /* The current session remains usable. */ }
  }
  function showChecks() {
    $('ai-log').hidden = !recent.length;
    $('ai-history').replaceChildren(...recent.map(x => {
      const row = node('div', undefined, 'ai-history-row');
      row.append(node('span', x.date + (x.label ? ' · ' + x.label : '')), node('b', x.rate), node('small', x.detail));
      return row;
    }));
  }
  /** @param {string} ip */
  async function signature(ip) {
    if (!ip || !globalThis.crypto?.subtle) return '';
    try {
      let salt = localStorage.getItem(key+'-salt');
      if (!salt) {
        salt = makeNonce();
        localStorage.setItem(key+'-salt',salt);
      }
      const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt + '|' + ip));
      return Array.from(new Uint8Array(hash).slice(0,12), n => n.toString(16).padStart(2,'0')).join('');
    } catch { return ''; }
  }

  /** @param {Sample[]} rows */
  function prepareCsv(rows) {
    const labels = [...names, 'Cloudflare HTTPS', 'Google STUN', 'Cloudflare STUN'];
    const reference = rows.find(s => s.ip)?.ip;
    csv = '\ufeff阶段,轮次,目标,结果,耗时毫秒,出口地区,与首个可读出口一致\r\n' +
      rows.map(s => [s.phase,s.round,labels[s.target],s.state,s.ms,s.region||'',s.ip ? (s.ip===reference?'是':'否') : '未核实'].join(',')).join('\r\n');
    $('ai-csv').hidden = false;
  }
  /** @param {AbortSignal} signal */
  async function check(signal) {
    /** @type {Sample[]} */
    const concurrent = [];
    /** @type {Sample[]} */
    const serial = [];
    /** @type {Sample[]} */
    const repeated = [];
    /** @type {Sample[]} */
    const stun = [];
    const useUDP = $('ai-udp').checked;
    $('ai-status').textContent = '正在核对初始出口…';
    const before = await probe(signal,3,'出口',1,5000);
    for (let i=1;i<=12;i++) {
      $('ai-status').textContent = '并发检测 · ' + i + '/12';
      const tasks = names.map((_,k) => probe(signal,k,'并发',i,4000));
      if (useUDP && i%3===0) tasks.push(gather(signal,0,i/3),gather(signal,1,i/3));
      const samples = await Promise.all(tasks);
      signal.throwIfAborted();
      concurrent.push(...samples.slice(0,3));
      stun.push(...samples.slice(3));
      draw(concurrent, serial);
      if (i<12) await wait(signal,1300);
    }
    const order = [0,2,1,2,1,0,1,0,2];
    for (const [i,k] of order.entries()) {
      $('ai-status').textContent = '串行复测 · ' + (i+1) + '/9';
      serial.push(await probe(signal,k,'串行',i+1,12000));
      draw(concurrent,serial);
      if (i<8) await wait(signal,500);
    }
    for (let i=1;i<=3;i++) {
      $('ai-status').textContent = '连续访问 · ' + i + '/3';
      repeated.push(...await Promise.all([0,2].map(k => probe(signal,k,'连续',i,4000))));
      if (i<3) await wait(signal,3000);
    }
    $('ai-status').textContent = '正在复核出口…';
    const after = await probe(signal,3,'出口',2,5000);
    const web = [before,...concurrent,...serial,...repeated,after];
    const rows = web.concat(stun);
    const ipSet = new Set(rows.filter(s => s.ip).map(s => s.ip));
    const addresses = web.filter(s => s.ip);
    const complete = [0,1].every(k => addresses.some(s => s.target===k)) && !!before.ip && !!after.ip;
    const udpComplete = [4,5].every(k => stun.some(s => s.target===k && s.ip));
    const region = countryName(addresses[0]?.region);
    const route = ipSet.size > 1 ? '观察到不同出口' : !complete ? 'HTTPS 出口证据不足' :
      useUDP && !udpComplete ? 'HTTPS 一致 · UDP 未核实' : (useUDP ? '已读 HTTPS 与 UDP 出口一致' : '已读 HTTPS 出口一致');
    const sig = await signature(complete && ipSet.size===1 ? before.ip || '' : '');
    signal.throwIfAborted();
    $('ai-route').classList.toggle('warn',ipSet.size>1);
    $('ai-route').textContent = route + (ipSet.size===1 && addresses.length ? ' · ' + region : '');
    const udpSummary = useUDP ? 'UDP 取址 ' + ratio(stun) + '（Google ' + ratio(stun.filter(s=>s.target===4)) +
      ' · Cloudflare ' + ratio(stun.filter(s=>s.target===5)) + '）' : '未选 UDP';
    $('ai-stun').textContent = udpSummary;
    $('ai-detail').textContent = 'HTTPS 读取 ' + addresses.length + ' 次 · Gemini 出口不可读。' +
      (ipSet.size>1 ? '请核对分流、双栈和代理设置。' : '') +
      (useUDP && count(stun)<stun.length ? '未返回地址可能与超时或浏览器限制有关，不能据此计算丢包率。' : '');
    $('ai-repeat').textContent = '连续访问 · Claude ' + ratio(repeated.filter(s=>s.target===0)) + ' · Gemini ' + ratio(repeated.filter(s=>s.target===2));
    prepareCsv(rows);
    loadChecks();
    const previous = recent[0];
    const rate = percent(concurrent);
    const detail = names.map((name,i) => {
      const group = concurrent.filter(s=>s.target===i);
      return name + ' ' + ratio(group) + ' / ' + middle(group);
    }).join(' · ') + ' · 串行 ' + ratio(serial) + ' · ' + udpSummary + ' · ' + route;
    const comparison = previous ? '上次并发响应率 ' + previous.rate + ' → 本次 ' + rate +
      (sig && previous.signature ? (sig===previous.signature ? ' · 出口未变' : ' · 出口已变化') : ' · 跨次出口未核实') : '首次检测 · 下次可对照';
    $('ai-delta').textContent = comparison;
    recent.unshift({date:new Date().toLocaleString('zh-CN',{hour12:false}),label:$('label').value.trim().slice(0,60),detail,rate,signature:sig});
    recent = recent.slice(0,10);
    try { localStorage.setItem(key,JSON.stringify(recent)); }
    catch { $('ai-delta').textContent += ' · 仅本页可见'; }
    showChecks();
    $('ai-status').textContent = '检测完成 · 并发响应率 ' + rate;
  }

  $('ai-run').addEventListener('click', async () => {
    if (active) return;
    const controller = active = new AbortController();
    $('start').disabled = $('label').disabled = $('ai-udp').disabled = $('ai-clear').disabled = true;
    renderDomestic();
    $('ai-run').hidden = true;
    $('ai-stop').hidden = false;
    $('ai-stop').focus({preventScroll:true});
    $('ai-csv').hidden = true;
    $('ai-results').hidden = false;
    for (const id of ['ai-route','ai-stun','ai-detail','ai-repeat','ai-delta']) $(id).textContent = '';
    draw([],[]);
    try {
      await check(controller.signal);
    } catch {
      const cancelled = controller.signal.aborted;
      controller.abort();
      $('ai-status').textContent = (cancelled ? '已停止' : '检测中断') + ' · 未保存本次结果';
    } finally {
      active = null;
      const focused = document.activeElement === $('ai-stop');
      $('ai-run').hidden = false;
      $('ai-run').textContent = '再次检测';
      $('ai-stop').hidden = true;
      $('start').disabled = $('label').disabled = $('ai-udp').disabled = $('ai-clear').disabled = false;
      renderDomestic();
      if (focused) $('ai-run').focus({preventScroll:true});
    }
  });
  $('ai-stop').addEventListener('click', () => active?.abort());
  $('ai-csv').addEventListener('click', () => {
    const link = node('a');
    link.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    link.download = 'AI-connection-' + Date.now() + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),10000);
  });
  $('ai-clear').addEventListener('click', () => {
    if (!window.confirm('清除本机的 AI 检测记录？普通测速历史会保留。')) return;
    try {
      localStorage.removeItem(key);
      localStorage.removeItem(key+'-salt');
      recent = [];
      showChecks();
      $('ai-delta').textContent = '';
      $('ai-status').textContent = '已清除检测记录';
    } catch { $('ai-status').textContent = '未能清除，请检查浏览器存储权限'; }
  });
  loadChecks();
  showChecks();
})();

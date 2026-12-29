// ============================================================================
// DOM Helpers & Storage
// ============================================================================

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

/** @param {string} tag @param {Record<string, string | number>} [attrs] */
function svgEl(tag, attrs = {}) {
  const el = typeof document.createElementNS === 'function'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof el.setAttribute === 'function') el.setAttribute(k, String(v));
  }
  return el;
}

/** @param {SpeedRecord} h */
function modeName(h) { return modes[h.mode || '']?.name || '未记录模式'; }

/** @param {SpeedRecord} h */
function timeLabel(h) {
  return Number.isFinite(Date.parse(h.date))
    ? new Date(h.date).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    : '时间未知';
}

function readDomesticBase() {
  try {
    const data = JSON.parse(localStorage.getItem(CN_KEY) || 'null');
    if (data && Number.isFinite(data.down) && data.down > 0 && Number.isFinite(data.ping) &&
        Number.isFinite(Date.parse(data.date)) && [1e6, 4e6].includes(data.bytes)) return /** @type {Domestic} */ (data);
  } catch { /* No persistent storage. */ }
  return null;
}

/** @returns {SpeedRecord[]} */
function readHistory() {
  const values = JSON.parse(localStorage.getItem(KEY) || '[]');
  if (!Array.isArray(values)) throw Error('历史记录格式异常');
  /** @type {SpeedRecord[]} */
  const records = values.filter(row => row && ['down', 'up', 'ping'].every(key => Number.isFinite(row[key]) && row[key] >= 0)).slice(0, 50);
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

function loadAiHistory() {
  try {
    const data = JSON.parse(localStorage.getItem(AI_KEY) || '[]');
    if (!Array.isArray(data)) return;
    aiHistory = data.filter(x => x && typeof x.date === 'string' && typeof x.rate === 'string' && typeof x.detail === 'string').slice(0, 30).map(x => ({
      isoDate: typeof x.isoDate === 'string' ? x.isoDate : '',
      date: x.date,
      label: typeof x.label === 'string' ? x.label : '',
      profile: typeof x.profile === 'string' ? x.profile : '历史',
      scope:typeof x.scope==='string' && x.scope.startsWith('v3|') ? x.scope : '',
      services:Array.isArray(x.services)?x.services.filter((/** @type {any} */ item)=>item && typeof item.id==='string' && Number.isFinite(item.n) && Number.isFinite(item.ok) && (item.ms===null || Number.isFinite(item.ms))):[],
      verifiedRate: typeof x.scope==='string' && x.scope.startsWith('v3|') && typeof x.verifiedRate === 'string' ? x.verifiedRate : '—',
      reachableRate: typeof x.reachableRate === 'string' ? x.reachableRate : x.rate,
      rate: x.rate,
      p50: Number.isFinite(x.p50) ? x.p50 : null,
      p95: Number.isFinite(x.p95) ? x.p95 : null,
      jitter: Number.isFinite(x.jitter) ? x.jitter : null,
      maxConsecFail: Number.isFinite(x.maxConsecFail) ? x.maxConsecFail : 0,
      egressConsistent: typeof x.egressConsistent === 'boolean' ? x.egressConsistent : null,
      region: typeof x.region === 'string' ? x.region : '',
      detail: x.detail,
      signature: typeof x.signature === 'string' ? x.signature : '',
      bgDisturbed: Boolean(x.bgDisturbed),
      confidence: typeof x.confidence === 'string' ? x.confidence : '—',
    }));
  } catch { /* Current session remains usable. */ }
}

function loadNodePresets() {
  try {
    const saved = JSON.parse(localStorage.getItem(PRESET_KEY) || 'null');
    if (Array.isArray(saved) && saved.every(x => typeof x === 'string')) {
      nodePresets = saved.filter(Boolean).slice(0, 10);
    }
  } catch { /* Keep defaults. */ }
}

function renderNodePresets() {
  const host = optEl('node-presets');
  if (!host) return;
  host.replaceChildren();
  const current = $('label').value.trim();
  const forget=optEl('forget-label');
  if(forget)forget.hidden=!nodePresets.includes(current);
  for (const preset of nodePresets) {
    const btn = node('button', preset, 'chip-btn' + (current === preset ? ' active' : ''));
    btn.type = 'button';
    btn.disabled = !!active;
    btn.addEventListener('click', () => {
      if (active) return;
      $('label').value = preset;
      renderNodePresets();
    });
    host.append(btn);
  }
}

// ============================================================================
// Route, Identity, Domestic, and History Rendering
// ============================================================================

/** @param {Identity|null} before @param {Identity|null} after @param {Baseline|null} base */
function classifyRoute(before, after, base) {
  if (!validIP(before?.ip) || !validIP(after?.ip)) {
    return { code: 'unverified', title: '出口信息不完整', detail: '测速前后的出口信息未能完整取得，当前记录仅用于比较速度。' };
  }
  if(before.ip.includes(':')!==after.ip.includes(':')){
    return {code:'ip-family-differs',title:'起止地址族不同',detail:'分别读到 IPv4 和 IPv6，无法判断出口是否改变。'};
  }
  if (!sameIP(before.ip, after.ip)) {
    return { code: 'changed-during-test', title: '测试前后出口不同', detail: '本次测试跨越了不同出口。保持连接不变后重测，才能比较同一线路。' };
  }
  if (!base) return { code: 'no-baseline', title: '尚无直连基准', detail: '本次测速前后的出口一致。仅凭起止地址无法确认这条线路是否直连。' };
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

/** @type {{before: Identity|null, after: Identity|null, final: boolean}} */
let lastDisplayedIdentity = { before: null, after: null, final: false };

/** @param {Identity|null} before @param {Identity|null} after */
function showIdentity(before, after, final = false) {
  lastDisplayedIdentity = { before, after, final };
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
    $('exit-ip').textContent = formatDisplayIP(only.ip);
    $('exit-region').textContent = countryName(only.region);
    $('server-colo').textContent = only.colo;
    return;
  }
  const startIP = before?.ip ? formatDisplayIP(before.ip) : '未取得';
  const endIP = after?.ip ? formatDisplayIP(after.ip) : '未复核';
  $('exit-ip').textContent = before && after && sameIP(before.ip, after.ip) ? formatDisplayIP(before.ip) : range(startIP, endIP);
  $('exit-region').textContent = range(before ? countryName(before.region) : '未取得', after ? countryName(after.region) : '未复核');
  $('server-colo').textContent = range(before?.colo || '未取得', after?.colo || '未复核');
}

function renderDomestic() {
  const base = readDomesticBase();
  $('base-link').textContent = base ? '查看或更新国内基准 ↓' : '首次使用？先测直连基准 ↓';
  $('cn-info').textContent = base
    ? '上次直连 · ' + new Date(base.date).toLocaleString('zh-CN') + ' · ' + fmt(base.down) + ' Mbps · ' + fmt(base.ping) + ' ms · ' + base.bytes / 1e6 + ' MB。更换网络后请重测。'
    : '先关闭节点，测一次国内速度。再连上节点，选择「国内 + 海外」对照。';
  $('cn-ref').textContent = fmt(base?.down);
  $('cn-down').textContent = fmt(domestic?.down);
  $('cn-ping').textContent = fmt(domestic?.ping);
  let note = base ? '直连基准为历史读数。' : '未设置基准 · 仍可正常测速。';
  if (base && domestic) {
    const delta = (domestic.down / base.down - 1) * 100;
    note = base.date === domestic.date ? '已保存本次直连读数。' :
      base.bytes !== domestic.bytes ? '样本大小不同，建议用相同模式复测。' :
      '当前国内下载较直连基准 ' + (delta > 0 ? '+' : '') + delta.toFixed(1) + '% · 请核对分流规则。';
    if (domestic.coldPing !== undefined) {
      note += '（首轮 ' + fmt(domestic.coldPing) + ' ms' + (domestic.protocol ? ' · ' + domestic.protocol : '') + '）';
    }
  }
  $('cn-delta').textContent = note;
  $('cn-save').disabled = !!active || !$('cn-confirm').checked;
  $('cn-confirm').disabled = !!active;
}

function renderBaseline() {
  const canConfirm = !active && latestRecord && sameIP(latestRecord.ip, latestRecord.endIdentity?.ip);
  $('baseline-info').textContent = baseline
    ? '当前基准为 ' + formatDisplayIP(baseline.ip) + ' · ' + countryName(baseline.region) + ' · ' + new Date(baseline.date).toLocaleString('zh-CN')
    : '直连基准仅供手动对比，日常测速可跳过。';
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

/** @param {SpeedRecord} h */
function historyEntry(h) {
  const entry = node('details', undefined, 'history-entry panel');
  const summary = node('summary');
  const bloatTag = h.bufferbloat && h.bufferbloat.grade !== '—' ? ' · Bloat ' + h.bufferbloat.grade : '';
  const title = node('span', h.label || '未备注线路', 'history-name');
  title.append(node('small', timeLabel(h) + ' · ' + modeName(h) + bloatTag + (h.domestic ? ' · 国内 ↓ ' + fmt(h.domestic.down) + ' Mbps' : '')));
  summary.append(title);
  for (const [label, value] of /** @type {const} */ ([['海外下载 Mbps', h.down], ['海外上传 Mbps', h.up], ['海外延迟 ms', h.ping]])) {
    const cell = node('span', fmt(value), 'history-number');
    cell.append(node('small', label));
    summary.append(cell);
  }
  const fields = node('dl', undefined, 'history-detail');
  const bloatVal = h.bufferbloat && h.bufferbloat.delta !== null
    ? h.bufferbloat.grade + '（+' + Math.round(h.bufferbloat.delta) + ' ms · ↓' + fmt(h.bufferbloat.downLoadedP50) + ' / ↑' + fmt(h.bufferbloat.upLoadedP50) + ' ms）'
    : '未记录';
  for (const [label, value] of [
    ['国内下载', h.domestic ? fmt(h.domestic.down) + ' Mbps' : '未记录'],
    ['国内延迟', h.domestic ? fmt(h.domestic.ping) + ' ms' : '未记录'],
    ['空载 P95 / 波动', (h.p95 !== undefined ? fmt(h.p95) + ' ms' : '未记录') + ' / ' + (Number.isFinite(h.jitter) ? fmt(h.jitter) + ' ms' : '未记录')],
    ['Bufferbloat', bloatVal],
    ['首轮 / 协议', (h.coldPing !== undefined && h.coldPing !== null ? fmt(h.coldPing) + ' ms' : '未记录') + (h.protocol ? ' · ' + h.protocol : '')],
    ['开始出口 IP', formatDisplayIP(h.ip || '未知')],
    ['结束出口 IP', formatDisplayIP(h.endIdentity?.ip || '未复核')],
    ['出口估计地区 / 机房', countryName(h.region) + ' · ' + (h.colo || '未知')],
    ['连接判断', (h.route?.title || '旧记录 · 路径未验证') + (h.bgDisturbed ? '（切屏干扰）' : '')],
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
  if (base.bgDisturbed || other.bgDisturbed) warnings.push('含切屏干扰记录');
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
    const cell = node('span', '国内下载');
    const diff = other.domestic.down - base.domestic.down;
    cell.append(node('strong', (diff > 0 ? '+' : '') + diff.toFixed(1) + ' Mbps'));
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

function renderServiceTrend(){
  const el=optEl('service-trend');
  if(!el)return;
  const ref=aiHistory[0];
  const rows=matchingAI(aiHistory);
  el.replaceChildren();
  if(!ref?.services?.length || !ref.label || ref.bgDisturbed){
    el.textContent='填写线路备注并完成前台 AI 检测后，可按服务查看同线路趋势。';return;
  }
  const today=new Date();today.setHours(0,0,0,0);
  const cutoff=(/** @type {number} */ days)=>new Date(today.getFullYear(),today.getMonth(),today.getDate()-days).getTime();
  const keys=['检测目标','本次响应','本次 P50','较昨日','近 7 天','近 30 天'];
  const table=node('table',undefined,'data-table');
  const head=node('tr');head.append(...keys.map(k=>node('th',k)));table.append(head);
  for(const entry of ref.services){
    const t=AI_TARGETS.find(t=>t.id===entry.id);
    if(!t)continue;
    /** @param {number} days @param {number} end */
    const period=(days,end)=>{
      const values=rows.filter(x=>Date.parse(x.isoDate)>=cutoff(days)&& Date.parse(x.isoDate)<cutoff(end))
        .map(x=>x.services?.find(m=>m.id===entry.id)?.ms).filter(/** @returns {x is number} */ x=>typeof x==='number');
      return {ms:values.length?summarizeLatencies(values).p50:null,n:values.length};
    };
    const yesterday=period(1,0).ms;
    const delta=entry.ms!==null && yesterday!==null ? Math.round(entry.ms-yesterday):null;
    const format=(/** @type {number} */ n)=>{const a=period(n,-1);return a.n?fmt(a.ms)+' ms · '+a.n+' 次':'—';};
    const tr=node('tr');
    tr.append(...[t.name,entry.ok+'/'+entry.n+(t.layer==='opaque-web'?' 跨域':' 符合预期'),entry.ms===null?'—':fmt(entry.ms)+' ms',
      delta===null?'—':(delta>0?'+':'')+delta+' ms',format(6),format(29)].map(x=>node('td',x)));
    table.append(tr);
  }
  el.append(node('p',ref.label+' · '+ref.profile+' · 仅统计同设置、前台完成的最近 30 次记录。各时段取每次中位数的中位值。'),table);
}

let compareColumn=5, compareAscending=false;
function renderTrends() {
  const panel = optEl('trend-panel');
  if (!panel) return;
  renderServiceTrend();
  const hasData = history.length > 0 || aiHistory.length > 0;
  panel.hidden = !hasData;
  if (!hasData) return;

  const deltaEl = optEl('trend-day-delta');
  if (deltaEl) deltaEl.textContent = compareTodayVsYesterday(history, aiHistory);

  const tbody = optEl('node-compare-body');
  if (tbody) {
    tbody.replaceChildren();
    const rows = buildNodeComparison(matchingSpeed(history,false).filter(x=>x.label), matchingAI(aiHistory,false).filter(x=>x.label))
      .sort((a,b)=>{
        const order=compareAscending?1:-1;
        if(!compareColumn)return order*a.label.localeCompare(b.label,'zh-CN');
        const x=[a.count,a.medianDown,a.medianPing,a.medianBloat,a.avgAiRate][compareColumn-1];
        const y=[b.count,b.medianDown,b.medianPing,b.medianBloat,b.avgAiRate][compareColumn-1];
        if(x==null || y==null)return Number(x==null)-Number(y==null);
        return (x-y)*order || (a.medianPing??Infinity)-(b.medianPing??Infinity);
      });
    if(!rows.length){
      const tr=node('tr'), cell=node('td','填写线路备注后，这里会按线路汇总结果。');
      cell.colSpan=6;tr.append(cell);tbody.append(tr);
    }
    for (const r of rows) {
      const tr = node('tr');
      tr.append(
        node('td', r.label),
        node('td', String(r.count)),
        node('td', r.medianDown !== null ? fmt(r.medianDown) + ' Mbps' : '—'),
        node('td', r.medianPing !== null ? fmt(r.medianPing) + ' ms' : '—'),
        node('td', r.medianBloat !== null ? '+' + Math.round(r.medianBloat) + ' ms' : '—'),
        node('td', r.avgAiRate !== null ? r.avgAiRate.toFixed(1) + '%' : '—'),
      );
      tbody.append(tr);
    }
  }

  const bucketHost = optEl('time-bucket-grid');
  if (bucketHost) {
    bucketHost.replaceChildren();
    for (const b of buildTimeBuckets(matchingSpeed(history), matchingAI(aiHistory))) {
      const card = node('div', undefined, 'bucket-card');
      card.append(
        node('span', b.label),
        node('strong', b.medianPing !== null ? fmt(b.medianPing) + ' ms' : (b.avgRate !== null ? b.avgRate.toFixed(1) + '%' : '暂无')),
        node('small', b.count ? '样本 ' + b.count + ' 次' + (b.avgRate !== null && b.medianPing !== null ? ' · AI ' + b.avgRate.toFixed(0) + '%' : '') : '积累记录后展示'),
      );
      bucketHost.append(card);
    }
  }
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
  } else {
    for (const h of history) host.append(historyEntry(h));
    if (history.length >= 2) renderComparison();
  }
  renderTrends();
}

/** @param {boolean} bgDisturbed */
function renderVerdict(bgDisturbed = false) {
  const panel = optEl('verdict-panel');
  if (!panel) return;
  if (!latestRecord && !latestAiSummary) {
    panel.hidden = true;
    return;
  }
  const dayDeltaText = compareTodayVsYesterday(latestRecord?history:[],latestAiSummary?aiHistory:[]);
  const diag = evaluateDiagnosis({ speed: latestRecord, ai: latestAiSummary, bgDisturbed, dayDeltaText });
  panel.hidden = false;

  const summaryEl = optEl('verdict-summary');
  if (summaryEl) summaryEl.textContent = diag.summary;

  const confEl = optEl('verdict-confidence');
  if (confEl) {
    confEl.textContent = '样本置信度：' + diag.confidence.level;
    confEl.className = 'pill ' + diag.confidence.tone;
  }
  const updEl = optEl('verdict-updated');
  if (updEl) updEl.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });

  const bgEl = optEl('bg-warning');
  if (bgEl) {
    bgEl.hidden = !bgDisturbed;
    if (bgDisturbed) bgEl.textContent = '⚠ 检测到测试期间发生切屏或浏览器后台挂起，延迟和超时统计可能失真，建议保持前台重新检测。';
  }

  const cardsEl = optEl('verdict-cards');
  if (cardsEl) {
    cardsEl.replaceChildren(...diag.cards.map(c => {
      const el = node('div', undefined, 'v-card ' + c.tone);
      el.append(node('span', c.title), node('strong', c.status), node('small', c.sub));
      return el;
    }));
  }

  const qaEl = optEl('verdict-answers');
  if (qaEl) {
    qaEl.replaceChildren(...diag.qa.map(item => {
      const row = node('div', undefined, 'verdict-qa-item');
      row.append(node('b', item.q), node('span', item.a));
      return row;
    }));
  }

  const rulesEl = optEl('verdict-rule-detail');
  if (rulesEl) {
    rulesEl.replaceChildren(...diag.rules.map(line => node('p', line)));
  }
}

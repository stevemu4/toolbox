// ============================================================================
// Unified Activity Lock & Speed Test Engine (with Bufferbloat & Timing)
// ============================================================================

/** @param {string} message */
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

/** @param {number} n */
function progress(n) {
  const amount = Math.max(0, Math.min(100, Math.round(paired ? 20 + .8 * n : n)));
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

/** Unified lock across Speed, AI, and One-Click Suite. @param {'speed'|'ai'|'suite'|null} kind */
function setRunning(kind) {
  const running = Boolean(kind);
  activeKind = typeof kind === 'string' ? kind : (kind ? 'speed' : null);
  if(typeof document.querySelectorAll==='function'){
    $('quick-follow').hidden=activeKind!=='ai';
    $('fast-ai').hidden=activeKind==='ai';
    $('suite-links').hidden=activeKind!=='suite';
    document.body.classList.toggle('probing',activeKind==='ai');
    document.body.classList.toggle('testing',running);
    if(activeKind==='speed'||activeKind==='suite')$('measurement').setAttribute('open','');
    if(running){
      $(activeKind==='ai'?'ai-verdict':'speed-verdict').append($('verdict-panel'));
      $(activeKind==='ai'?'diagnosis-details':'diagnosis-grid').append($('verdict-cards'));
    }
  }
  $('start').disabled = running;
  $('start').hidden = activeKind === 'speed';
  $('stop').hidden = activeKind !== 'speed';
  $('mode').disabled = running;
  $('target').disabled = running;
  $('label').disabled = running;
  $('ai-run').disabled = running;
  const launch=optEl('fast-ai');
  if(launch) /** @type {HTMLButtonElement} */(launch).disabled=running;
  $('ai-run').hidden = activeKind === 'ai';
  const aiStop = optEl('ai-stop');
  if (aiStop) aiStop.hidden = activeKind !== 'ai';
  for (const id of ['ai-profile', 'ai-ipstack', 'ai-udp', 'ai-dns', 'ai-clear', 'suite-quick', 'suite-deep', 'node-preset-add']) {
    const el = /** @type {HTMLButtonElement | HTMLInputElement | HTMLSelectElement | null} */ (optEl(id));
    if (el) el.disabled = running;
  }
  const suiteQuick = optEl('suite-quick');
  const suiteDeep = optEl('suite-deep');
  const suiteStop = optEl('suite-stop');
  if (suiteQuick) suiteQuick.hidden = activeKind === 'suite';
  if (suiteDeep) suiteDeep.hidden = activeKind === 'suite';
  if (suiteStop) suiteStop.hidden = activeKind !== 'suite';
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('#ai-target-picks input').forEach(el => {
      (/** @type {HTMLInputElement} */ (el)).disabled = running;
    });
  }
  renderDomestic();
  renderBaseline();
  renderNodePresets();
}

/** @param {AbortSignal} signal @param {number} size */
async function domesticSample(signal, size) {
  const start = performance.now();
  const response = await fetch(CN_URL, {
    signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    headers: { Range: 'bytes=0-' + (size - 1) },
  });
  if (response.status !== 206 || Number(response.headers.get('content-length')) !== size) {
    await response.body?.cancel();
    throw Error('镜像未确认分段长度');
  }
  const bytes = (await response.arrayBuffer()).byteLength;
  if (bytes !== size) throw Error('国内下载不完整');
  const ms = Math.max(.1, performance.now() - start);
  const timing = extractResourceTiming(CN_URL, response.headers.get('server-timing'));
  return { ms, timing };
}

/** Preserves exact 5-request domestic sequence (1 cold + 3 warm + 1 download) while retaining cold latency & protocol.
 * @param {AbortSignal} owner @param {number} bytes */
async function measureDomestic(owner, bytes) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  owner.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 18000);
  try {
    owner.throwIfAborted();
    $('cn-state').textContent = '测量延迟…';
    status('连接国内镜像…');
    const sample = () => domesticSample(controller.signal, 1);
    const cold = await sample();
    const times = [];
    for (let i = 0; i < 3; i++) times.push((await sample()).ms);
    const ping = [...times].sort((a, b) => a - b)[1];
    $('cn-ping').textContent = fmt(ping);
    $('cn-state').textContent = '测量下载…';
    status('正在测国内下载…');
    const dl = await domesticSample(controller.signal, bytes);
    owner.throwIfAborted();
    traffic(bytes);
    const protocol = dl.timing.protocol || cold.timing.protocol || '';
    $('cn-state').textContent = '已完成 · ' + bytes / 1e6 + ' MB' + (protocol ? ' · ' + protocol : '');
    return { down: bytes * 8 / dl.ms / 1000, ping, coldPing: cold.ms, bytes, date: new Date().toISOString(), protocol };
  } finally {
    clearTimeout(timer);
    owner.removeEventListener('abort', cancel);
  }
}

/** @param {string} path @param {AbortSignal} signal @param {RequestInit} [options] */
async function request(path, signal, options = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; abort(); }, 20000);
  const fullUrl = API + path;
  try {
    const start = performance.now();
    const response = await fetch(fullUrl, { ...options, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!response.ok) throw Error('测速服务返回 HTTP ' + response.status);
    const body = await response.arrayBuffer();
    const ms = performance.now() - start;
    const timing = extractResourceTiming(fullUrl, response.headers.get('server-timing'));
    return { response, body, ms, timing };
  } catch (e) {
    if (timedOut) throw Error('请求超过 20 秒，请检查线路后重试');
    throw e;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

/** @param {AbortSignal} signal @returns {Promise<Identity|null>} */
async function readIdentity(signal) {
  try {
    const result = await request('/cdn-cgi/trace?nonce=' + makeNonce(), signal);
    const parsed = parseTraceBody(new TextDecoder().decode(result.body));
    return {
      ip: parsed.ip || '未知',
      region: parsed.region || '未知',
      colo: parsed.colo || '未知',
      http: parsed.http || '',
      tls: parsed.tls || '',
      date: new Date().toISOString(),
    };
  } catch (e) {
    if (signal.aborted) throw e;
    return null;
  }
}

/** @param {number} n */
function randomData(n) {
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

/** Concurrent lightweight loaded-latency probe during download/upload (bytes=0, zero effect on transferred bytes).
 * @param {AbortSignal} phaseSignal @param {number[]} outSamples */
async function runLoadedLatencyLoop(phaseSignal, outSamples) {
  while (!phaseSignal.aborted) {
    try {
      const start = performance.now();
      const res = await fetch(API + '/__down?bytes=0&nonce=' + makeNonce(), {
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: phaseSignal,
      });
      if (res.ok) {
        await res.arrayBuffer();
        if (!phaseSignal.aborted) outSamples.push(Math.max(.1, performance.now() - start));
      }
    } catch {
      if (phaseSignal.aborted) break;
    }
    await new Promise(resolve => {
      const done = () => { clearTimeout(t); phaseSignal.removeEventListener('abort', done); resolve(null); };
      const t = setTimeout(done, 450);
      phaseSignal.addEventListener('abort', done, { once: true });
      if (phaseSignal.aborted) done();
    });
  }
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
  /** @type {number[]} */
  const loadedSamples = [];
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
  const loadedLoop = runLoadedLatencyLoop(phase.signal, loadedSamples);
  const workers = [worker(), worker()];
  try {
    await Promise.all(workers);
    phase.abort();
    await loadedLoop.catch(() => {});
    if (ownerSignal.aborted) throw new DOMException('已停止', 'AbortError');
    if (!completed) throw Error('没有完成有效传输');
    const result = average();
    metric(kind, result);
    return { mbps: result, loadedSamples };
  } catch (e) {
    abort();
    await Promise.allSettled([...workers, loadedLoop]);
    throw e;
  } finally {
    clearTimeout(phaseTimer);
    clearInterval(clock);
    ownerSignal.removeEventListener('abort', abort);
  }
}

/** @param {SpeedRecord} record */
async function remember(record) {
  function write() {
    try {
      const current = readHistory();
      history = [record, ...unsavedRecords, ...current].slice(0, 50);
    } catch {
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
  if (globalThis.navigator?.locks) {
    try { await navigator.locks.request(KEY, write); return; } catch { /* Storage may be restricted. */ }
  }
  write();
}

/** @param {boolean} [saveDirect] @param {AbortController | null} [suiteController] */
async function start(saveDirect = false, suiteController = null) {
  if (!suiteController && (active || (saveDirect && !$('cn-confirm').checked))) return null;
  const target = saveDirect ? 'cn' : $('target').value || 'global';
  const cnOnly = target === 'cn';
  const baseFocus = !suiteController && saveDirect && document.activeElement === $('cn-save');
  domestic = null;
  paired = false;
  $('cn-confirm').checked = false;
  $('cn-note').textContent = saveDirect ? '正在测量国内直连基准…' : '';
  $('domestic').hidden = target === 'global';
  $('international').hidden = cnOnly;
  $('cn-state').textContent = '等待开始';
  $('cf-state').textContent = '等待开始';
  const advPanel = optEl('cf-advanced');
  if (advPanel) advPanel.hidden = true;

  const controller = suiteController || new AbortController();
  if (!suiteController) {
    active = controller;
    resetBgWatch();
  }
  const signal = controller.signal;
  const modeKey = $('mode').value;
  const mode = modes[modeKey];
  const label = $('label').value.trim();
  const testBaseline = readBaseline();
  let outcome = 'failed';
  let expired = false;
  const runTimer = suiteController ? null : setTimeout(() => { expired = true; controller.abort(); }, 95000);
  latestRecord=null; latestAiSummary=null; $('verdict-panel').hidden=true;
  if(!suiteController) $('suite-status').hidden=true;
  $('baseline-confirm').checked = false;
  $('baseline-status').textContent = '';
  const focusRunControls = !suiteController && document.activeElement === $('start');
  if (!suiteController) {
    setRunning('speed');
    if (focusRunControls || baseFocus) $('stop').focus();
  }
  showIdentity(null, null);
  showRoute(cnOnly ? { title: '本次仅测国内', detail: '本次未请求海外出口信息。' } : { title: '等待查询出口', detail: '海外测速结束后将再查一次出口，与直连基准比较。' });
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
        domestic = await measureDomestic(signal, modeKey === 'light' ? 1e6 : 4e6);
      } catch (error) {
        $('cn-state').textContent = signal.aborted ? '已停止' : '镜像暂不可用';
        if (signal.aborted || cnOnly) throw error;
      }
      if (cnOnly && domestic) {
        outcome = 'complete';
        progress(100);
        if (saveDirect) {
          try {
            localStorage.setItem(CN_KEY, JSON.stringify(domestic));
            $('cn-note').textContent = '已更新直连基准。现在可以连接节点再次测速。';
          } catch { $('cn-note').textContent = '本机存储不可用，未保存直连基准。'; }
        }
        renderDomestic();
        status('国内测速完成');
        $('meta').textContent = saveDirect ? $('cn-note').textContent : '本次为国内镜像下载，仅展示当前读数。';
        return null;
      }
      renderDomestic();
      paired = true;
      progress(0);
    }
    $('cf-state').textContent = '查询出口…';
    status('连接海外测速服务…');
    const before = await readIdentity(signal);
    $('cf-state').textContent = before?.colo || '机房未知';
    showIdentity(before, null);

    status('1 / 3　测量空载延迟（首轮与后续）');
    const latencyRequest = () => request('/__down?bytes=0&nonce=' + makeNonce(), signal);
    const coldRes = await latencyRequest();
    /** @type {number[]} */
    const latencies = [];
    /** @type {number[]} */
    const serverProcs = [];
    let observedProto = coldRes.timing.protocol || before?.http || '';
    if (coldRes.timing.serverProcMs !== null) serverProcs.push(coldRes.timing.serverProcMs);
    const pingCount = modeKey === 'standard' ? 10 : 7;
    for (let i = 0; i < pingCount; i++) {
      const r = await latencyRequest();
      latencies.push(r.ms);
      if (r.timing.serverProcMs !== null) serverProcs.push(r.timing.serverProcMs);
      if (!observedProto && r.timing.protocol) observedProto = r.timing.protocol;
      progress(((i + 1) / pingCount) * 10);
    }
    const idleStats = summarizeLatencies(latencies, coldRes.ms);
    const ping = idleStats.p50;
    const jitter = idleStats.jitter;
    const medianServerProc = serverProcs.length ? percentile([...serverProcs].sort((a, b) => a - b), 50) : null;
    $('ping').textContent = fmt(ping);
    $('ping-sub').textContent = 'P95 ' + fmt(idleStats.p95) + ' · 波动 ' + fmt(jitter) + ' ms';

    status('2 / 3　正在测下载速度与下行负载延迟');
    const downRes = await bandwidth('down', mode, signal);
    status('3 / 3　正在测上传速度与上行负载延迟');
    const upRes = await bandwidth('up', mode, signal);

    const downLoadedP50 = downRes.loadedSamples.length >= 2 ? percentile([...downRes.loadedSamples].sort((a, b) => a - b), 50) : (downRes.loadedSamples[0] ?? null);
    const upLoadedP50 = upRes.loadedSamples.length >= 2 ? percentile([...upRes.loadedSamples].sort((a, b) => a - b), 50) : (upRes.loadedSamples[0] ?? null);
    const downBloat = downLoadedP50 !== null ? Math.max(0, downLoadedP50 - ping) : null;
    const upBloat = upLoadedP50 !== null ? Math.max(0, upLoadedP50 - ping) : null;
    const worstLoaded = downLoadedP50 !== null && upLoadedP50 !== null
      ? Math.max(downLoadedP50, upLoadedP50)
      : (downLoadedP50 ?? upLoadedP50);
    const enoughLoad = downRes.loadedSamples.length>=3 && upRes.loadedSamples.length>=3;
    const bloatGrade = gradeBufferbloat(ping, enoughLoad?worstLoaded:null);
    /** @type {BufferbloatReport} */
    const bufferbloat = {
      downLoadedP50, upLoadedP50, downBloat, upBloat,
      delta: bloatGrade.delta, grade: bloatGrade.grade, label: bloatGrade.label, tone: bloatGrade.tone,
    };

    if (advPanel) {
      advPanel.hidden = false;
      const p95El = optEl('cf-p95');
      const loadEl = optEl('cf-loaded');
      const bloatEl = optEl('cf-bloat');
      const protoEl = optEl('cf-proto');
      if (p95El) p95El.textContent = fmt(ping) + ' / ' + fmt(idleStats.p95) + ' ms（Max ' + fmt(idleStats.max) + '）';
      if (loadEl) loadEl.textContent = '↓ '+fmt(downLoadedP50)+' ms ('+downRes.loadedSamples.length+' 次) / ↑ '+fmt(upLoadedP50)+' ms ('+upRes.loadedSamples.length+' 次)';
      if (bloatEl) bloatEl.textContent = bloatGrade.grade + ' · ' + (bloatGrade.delta !== null ? '+' + Math.round(bloatGrade.delta) + ' ms（' + bloatGrade.label + '）' : '样本不足');
      if (protoEl) protoEl.textContent = '首轮 ' + fmt(coldRes.ms) + ' ms · ' + (observedProto || '协议未知') + (medianServerProc !== null ? ' · 服务端 ' + fmt(medianServerProc) + ' ms' : '');
    }

    status('正在复核出口…');
    const after = await readIdentity(signal);
    if (signal.aborted) throw new DOMException('测速已停止', 'AbortError');
    const bgState = suiteController ? { disturbed: bgHiddenCount > 0 || bgHiddenMs > 300 } : stopBgWatch();
    const route = classifyRoute(before, after, testBaseline);
    showRoute(route);
    showIdentity(before, after, true);
    /** @type {SpeedRecord} */
    const record = {
      id: makeNonce(), date: new Date().toISOString(), mode: modeKey, label, scope:'v3|'+target,idleCount:latencies.length,
      down: downRes.mbps, up: upRes.mbps, ping, p90: idleStats.p90, p95: idleStats.p95,
      maxPing: idleStats.max, coldPing: coldRes.ms, jitter,
      bufferbloat, protocol: observedProto, serverProcMs: medianServerProc,
      bgDisturbed: bgState.disturbed,
      colo: before?.colo || '未知', ip: before?.ip || '未知', region: before?.region || '未知',
      domestic, bytes: transferred, endIdentity: after, route, baseline: testBaseline,
    };
    latestRecord = record;
    await remember(record);
    render();
    progress(100);
    outcome = 'complete';
    $('chart-label').textContent = '上传阶段已完成 · 累计平均速率（Mbps）';
    $('cf-state').textContent = $('server-colo').textContent + (observedProto ? ' · ' + observedProto : '');
    status(persistence ? (paired && !domestic ? '国内测速失败，海外结果已保存' : '测速完成，已保存到本机') : '测速完成，请复制记录保存');
    $('meta').textContent = !persistence ? '本地存储不可用，关闭页面前请复制记录。' : paired && !domestic ? '国内镜像未返回有效数据，可选择仅国内重试。' : '海外速度仅代表本次接入的 Cloudflare 机房；Bufferbloat 反映满载队列膨胀。';
    if (!suiteController) renderVerdict(bgState.disturbed);
    return record;
  } catch (e) {
    if (!suiteController) stopBgWatch();
    if (signal.aborted && !expired) outcome = 'cancel';
    if (!cnOnly) $('cf-state').textContent = signal.aborted ? '已中止' : '未完成';
    if (saveDirect) $('cn-note').textContent = '基准测量未完成，之前的基准已保留。';
    if (!cnOnly) showRoute({ title: '本次测试未完成', detail: '已取得的出口信息仅对应查询当时的连接。' });
    if (outcome === 'cancel') status('测速已停止，未保存完整结果。');
    else status(expired ? '测速超过 95 秒，请检查线路后重试。' : '测速未完成：' + (e instanceof Error && e.message || '请检查网络连接'), true);
    $('meta').textContent = cnOnly ? '未更新直连基准。请检查国内镜像连接后重试。' : '当前数据为部分测量，未计入历史。已完成流量不含失败或中止的请求。';
    if (suiteController) throw e;
    return null;
  } finally {
    if (runTimer !== null) clearTimeout(runTimer);
    paired = false;
    if (!suiteController) {
      active = null;
      const returnFocus = document.activeElement === $('stop');
      setRunning(null);
      if (returnFocus) (baseFocus ? $('cn-confirm') : $('start')).focus();
      $('start').textContent = saveDirect ? '开始测速' : '再测一次';
    }
    try { analytics()?.end(outcome); } catch { /* Keep controls available. */ }
  }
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
  const amount = (target === 'global' ? 0 : cn) + (target === 'cn' ? 0 : (mode.down + mode.up) / 1e6);
  $('mode-help').textContent = mode.name + ' · 最多 ' + amount + ' MB，另计请求开销。';
  $('cn-save').textContent = '测量并保存国内基准 · ' + cn + ' MB';
  if (!active) {
    $('domestic').hidden = target === 'global';
    $('international').hidden = target === 'cn';
  }
}

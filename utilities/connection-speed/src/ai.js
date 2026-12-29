// ============================================================================
// AI 8-Service Diagnostic, Multi-Source Privacy & Visualization Engine
// ============================================================================

/** @type {AiSample[]} */
let lastAiRows = [];
/** @type {any} */
let lastAiReportObj = null;
/** @type {Array<{domain:string, layer:string, ip:string, region:string, colo:string, proto:string, tls:string, consistent:boolean|null}>} */
let lastEgressTableRows = [];
/** @type {{ipStack: IpStackResult|null, webrtc: WebRtcResult|null, dns: DnsProbeResult|null}} */
let lastPrivacyResults = { ipStack: null, webrtc: null, dns: null };

/** @param {AbortSignal} signal @param {number} ms */
function sleep(signal, ms) {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve(null);
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** @param {AbortSignal} owner @param {AiTargetDef} target @param {string} phase @param {number} round @param {number} limit @param {boolean} [isCold]
 * @returns {Promise<AiSample>} */
async function probeAiTarget(owner, target, phase, round, limit, isCold = false) {
  owner.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  owner.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, limit);
  const start = performance.now();
  const elapsed = () => Math.max(1, Math.round(performance.now() - start));
  const sep = target.url.includes('?') ? '&' : '?';
  // Model-list APIs may reject unknown query fields. fetch already uses no-store.
  const fullUrl = target.layer==='api-gateway'?target.url:target.url + sep + 'nonce=' + makeNonce();
  const hiddenBefore = bgHiddenCount;
  try {
    if (target.family === 'anthropic') recordClaudeRequest();
    const response = await fetch(fullUrl, {
      method: target.method,
      mode: target.mode,
      redirect: target.mode === 'no-cors' ? 'follow' : 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    const ms = elapsed();
    const bodyText = response.type === 'opaque' || target.method === 'HEAD' ? '' : await response.text();
    const classified = classifyHttpProbe(target, {
      type: response.type,
      status: response.status,
      ok: response.ok,
      contentType: response.headers.get('content-type') || '',
      cfMitigated: response.headers.get('cf-mitigated'),
    }, bodyText);
    const timing = extractResourceTiming(fullUrl, response.headers.get('server-timing'));
    return {
      phase, round, targetId: target.id, targetName: target.name, family: target.family, layer: target.layer,
      code: classified.code, state: classified.state, verified: classified.verified, reachable: classified.reachable,
      severity: classified.severity, ms, cold: isCold, detail: classified.detail,
      ip: classified.ip, region: classified.region, colo: classified.colo, http: classified.http, tls: classified.tls,
      timing, bgHidden: bgHiddenCount > hiddenBefore,
    };
  } catch {
    owner.throwIfAborted();
    const timedOut = controller.signal.aborted;
    return {
      phase, round, targetId: target.id, targetName: target.name, family: target.family, layer: target.layer,
      code: timedOut ? 'timeout' : 'network-error',
      state: timedOut ? '请求超时' : '连接失败或拦截',
      verified: false, reachable: false, severity: 'danger', ms: elapsed(), cold: isCold,
      detail: timedOut ? '超过 ' + (limit / 1000).toFixed(0) + ' 秒未收到响应头。' : 'DNS/TLS/代理连接失败、重定向拒绝或浏览器拦截。',
      bgHidden: bgHiddenCount > hiddenBefore,
    };
  } finally {
    clearTimeout(timer);
    owner.removeEventListener('abort', abort);
  }
}

/** Probe a plain-text trace URL for egress IP/region/colo/protocol.
 * @param {AbortSignal} owner @param {string} id @param {string} name @param {string} url @param {string} phase @param {number} round @param {number} limit
 * @returns {Promise<AiSample>} */
async function probeTraceUrl(owner, id, name, url, phase, round, limit) {
  return probeAiTarget(owner, {
    id, name, family: 'infra', url, layer: 'edge-trace', layerLabel: '边缘 Trace', method: 'GET', mode: 'cors',
  }, phase, round, limit, round === 1);
}

/** Opt-in #1: Multi-source IPv4 & IPv6 cross-check. @param {AbortSignal} owner @returns {Promise<IpStackResult>} */
async function runIpStackProbe(owner) {
  /** @param {string} provider @param {string} url @param {boolean} isTrace */
  async function checkOne(provider, url, isTrace) {
    owner.throwIfAborted();
    const c = new AbortController();
    const cancel = () => c.abort();
    owner.addEventListener('abort', cancel, { once: true });
    const t = setTimeout(cancel, 5000);
    const s = performance.now();
    try {
      const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'nonce=' + makeNonce(), {
        method: 'GET', mode: 'cors', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: c.signal,
      });
      const ms = Math.max(1, Math.round(performance.now() - s));
      if (!res.ok) return { provider, ok: false, ip: '', ms, error: 'HTTP ' + res.status };
      const text = (await res.text()).trim();
      const ip = isTrace ? parseTraceBody(text).ip : (validIP(text) ? normalizedIP(text) : '');
      if (!ip) return { provider, ok: false, ip: '', ms, error: '未返回有效 IP' };
      return { provider, ok: true, ip, ms };
    } catch {
      owner.throwIfAborted();
      return { provider, ok: false, ip: '', ms: Math.max(1, Math.round(performance.now() - s)), error: c.signal.aborted ? '超时' : '不可达' };
    } finally {
      clearTimeout(t);
      owner.removeEventListener('abort', cancel);
    }
  }

  const [cf1111, icanV4, identV4, icanV6, identV6] = await Promise.all([
    checkOne('Cloudflare 1.1.1.1 (直连 IPv4)', 'https://1.1.1.1/cdn-cgi/trace', true),
    checkOne('icanhazip IPv4', 'https://ipv4.icanhazip.com/', false),
    checkOne('ident.me IPv4 (独立源)', 'https://v4.ident.me/', false),
    checkOne('icanhazip IPv6', 'https://ipv6.icanhazip.com/', false),
    checkOne('ident.me IPv6 (独立源)', 'https://v6.ident.me/', false),
  ]);
  const ipv4 = [cf1111, icanV4, identV4].filter(x=>!x.ip.includes(":"));
  const ipv6 = [icanV6, identV6].filter(x=>!x.ok || x.ip.includes(":"));
  const v4Set = new Set(ipv4.filter(x => x.ok).map(x => x.ip));
  const v6Ips = Array.from(new Set(ipv6.filter(x => x.ok).map(x => x.ip)));
  return {
    ipv4, ipv6,
    v4Consistent: ipv4.filter(x=>x.ok).length<2 ? null : v4Set.size === 1,
    v6Exposed: v6Ips.length > 0,
    v6Ips,
  };
}

/** Opt-in #2: Full ICE gathering WebRTC/STUN probe (collects ALL srflx v4/v6 & host mDNS vs private LAN).
 * @param {AbortSignal} signal @param {string} serverUrl @param {string} label @param {number} round
 * @returns {Promise<{label:string, round:number, ms:number, state:string, srflxV4:string[], srflxV6:string[], hostMdns:number, hostPrivate:boolean, relayCount:number}>} */
function gatherAllCandidates(signal, serverUrl, label, round) {
  signal.throwIfAborted();
  const start = performance.now();
  return new Promise(resolve => {
    /** @type {RTCPeerConnection | undefined} */
    let pc;
    let done = false;
    /** @type {Set<string>} */
    const srflxV4 = new Set();
    /** @type {Set<string>} */
    const srflxV6 = new Set();
    let hostMdns = 0;
    let hostPrivate = false;
    let relayCount = 0;
    const abort = () => finish('停止');
    const timer = setTimeout(() => finish('超时'), 4800);
    /** @param {string} reason */
    function finish(reason) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (pc) {
        try { pc.close(); } catch { /* ignore */ }
        openPeers.delete(pc);
      }
      const v4 = Array.from(srflxV4);
      const v6 = Array.from(srflxV6);
      const hasPublic = v4.length > 0 || v6.length > 0;
      const state = hasPublic ? '获取到公网 UDP 候选' : reason;
      resolve({
        label, round, ms: Math.max(1, Math.round(performance.now() - start)),
        state, srflxV4: v4, srflxV6: v6, hostMdns, hostPrivate, relayCount,
      });
    }
    signal.addEventListener('abort', abort, { once: true });
    try {
      const PeerCtor = globalThis.RTCPeerConnection;
      if (typeof PeerCtor !== 'function') return finish('浏览器不支持 WebRTC');
      const peer = pc = new PeerCtor({ iceServers: [{ urls: serverUrl }] });
      openPeers.add(peer);
      peer.onicecandidate = ({ candidate: c }) => {
        if (!c) return finish('无可见公网地址');
        const addr = c.address || (typeof c.candidate === 'string' ? c.candidate.split(' ')[4] : '') || '';
        const type = c.type || '';
        const proto = String(c.protocol || c.candidate?.split(' ')[2] || '').toLowerCase();
        if (type === 'host') {
          if (addr.endsWith('.local')) hostMdns++;
          else if (validIP(addr) && isPrivateIP(addr)) hostPrivate = true;
        } else if (type === 'srflx' && proto === 'udp' && validIP(addr) && !isPrivateIP(addr)) {
          const norm = normalizedIP(addr);
          if (norm.includes(':')) srflxV6.add(norm);
          else srflxV4.add(norm);
        } else if (type === 'relay') {
          relayCount++;
        }
      };
      peer.createDataChannel('probe');
      peer.createOffer()
        .then(offer => done ? undefined : peer.setLocalDescription(offer))
        .catch(() => finish('浏览器受限'));
    } catch {
      finish('浏览器受限');
    }
  });
}

/** @param {AbortSignal} signal @param {number} roundsPerServer @returns {Promise<WebRtcResult>} */
async function runWebRtcProbe(signal, roundsPerServer) {
  const servers = [
    { name: 'Google STUN', url: 'stun:stun.l.google.com:19302' },
    { name: 'Cloudflare STUN', url: 'stun:stun.cloudflare.com:3478' },
  ];
  /** @type {Set<string>} */
  const srflxV4 = new Set();
  /** @type {Set<string>} */
  const srflxV6 = new Set();
  /** @type {string[]} */
  const states = [];
  /** @type {AiSample[]} */
  const samples = [];
  let googleOk = 0, cfOk = 0, hostMdnsCount = 0, hostPrivateExposed = false, relayCount = 0;

  for (let r = 1; r <= roundsPerServer; r++) {
    signal.throwIfAborted();
    const pair = await Promise.all(servers.map(s => gatherAllCandidates(signal, s.url, s.name, r)));
    for (const item of pair) {
      const ok = item.srflxV4.length > 0 || item.srflxV6.length > 0;
      if (ok && item.label.includes('Google')) googleOk++;
      if (ok && item.label.includes('Cloudflare')) cfOk++;
      item.srflxV4.forEach(ip => srflxV4.add(ip));
      item.srflxV6.forEach(ip => srflxV6.add(ip));
      hostMdnsCount += item.hostMdns;
      if (item.hostPrivate) hostPrivateExposed = true;
      relayCount += item.relayCount;
      states.push(item.state);
      samples.push({
        phase: 'UDP', round: r, targetId: item.label.includes('Google') ? 'stun-google' : 'stun-cf',
        targetName: item.label, family: 'infra', layer: 'stun-udp',
        code: ok ? 'cors-ok' : (item.state === '超时' ? 'timeout' : 'unverifiable'),
        state: item.state, verified: ok, reachable: ok, severity: ok ? 'ok' : 'muted',
        ms: item.ms, ip: item.srflxV4[0] || item.srflxV6[0] || undefined,
      });
    }
    if (r < roundsPerServer) await sleep(signal, 350);
  }
  return {
    rounds: roundsPerServer, googleOk, cfOk,
    srflxV4: Array.from(srflxV4), srflxV6: Array.from(srflxV6),
    hostMdnsCount, hostPrivateExposed, relayCount, states, samples,
  };
}

/** Opt-in #3: DNS / EDNS resolver path probe via edns.ip-api.com. @param {AbortSignal} owner @param {string} exitCountryCode @returns {Promise<DnsProbeResult>} */
async function runDnsProbe(owner, exitCountryCode) {
  const c = new AbortController();
  const cancel = () => c.abort();
  owner.addEventListener('abort', cancel, { once: true });
  const t = setTimeout(cancel, 6500);
  const s = performance.now();
  try {
    const res = await fetch('https://edns.ip-api.com/json?nonce=' + makeNonce(), {
      method: 'GET', mode: 'cors', redirect: 'follow', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: c.signal,
    });
    const ms = Math.max(1, Math.round(performance.now() - s));
    if (!res.ok) return { tested: true, ok: false, dnsGeo: '', ednsGeo: '', hasEdns: false, matchesExitRegion: null, ms, detail: 'DNS 探测服务返回 HTTP ' + res.status + '，无法判断解析路径。' };
    const data = await res.json();
    const rawGeo = String(data?.dns?.geo || '');
    if(!rawGeo || /[0-9]{1,3}\.|:/.test(rawGeo)) throw Error('unrecognized geo');
    const dnsGeo = rawGeo.slice(0,80);
    const ednsGeo = String(data?.edns?.geo || '').replace(/[0-9.:]+/g,'').slice(0,80);
    const hasEdns = Boolean(data?.edns?.ip);
    let matchesExitRegion = null;
    if (exitCountryCode && /^[A-Z]{2}$/.test(exitCountryCode)) {
      try {
        const enName = new Intl.DisplayNames(['en'], { type: 'region' }).of(exitCountryCode) || '';
        if (enName && dnsGeo !== '未知') {
          matchesExitRegion = dnsGeo.toLowerCase().includes(enName.toLowerCase());
        }
      } catch { /* ignore */ }
    }
    const detail = matchesExitRegion === false
      ? '解析器显示为 ' + dnsGeo + (hasEdns ? '（含 EDNS 子网：' + ednsGeo + '）' : '') + '，与海外出口地区不同。可能是本地 DNS/ECS 暴露，也可能是分流规则将该检测域名划为直连；请结合 Shadowrocket 日志核实各 AI 域名解析。'
      : '解析器显示为 ' + dnsGeo + (hasEdns ? '（含 EDNS 子网：' + ednsGeo + '）' : '（未见客户端 EDNS 子网）') + '。仅代表此检测服务返回的信息，不能直接替代各 AI 域名的客户端 DNS 日志。';
    return { tested: true, ok: true, dnsGeo, ednsGeo, hasEdns, matchesExitRegion, ms, detail };
  } catch {
    owner.throwIfAborted();
    return { tested: true, ok: false, dnsGeo: '', ednsGeo: '', hasEdns: false, matchesExitRegion: null, ms: Math.max(1, Math.round(performance.now() - s)), detail: 'DNS 探测超时或受限，无法判断解析器路径（切勿据此认为无泄露）。' };
  } finally {
    clearTimeout(t);
    owner.removeEventListener('abort', cancel);
  }
}

let roundIndex=1;
/** @param {number} requested */
function showRound(requested){
  if(!chartData || !document.querySelector)return;
  const {samples,count,drift}=chartData;
  roundIndex=Math.max(1,Math.min(count,requested));
  const rows=samples.filter(r=>r.round===roundIndex);
  const hits=rows.map(r=>r.targetName+' '+((r.verified||r.code==='opaque-reachable')?fmt(r.ms)+' ms':r.state));
  const output=$('round-info');
  output.replaceChildren(node('strong','第 '+roundIndex+' 轮'+(drift.has(roundIndex)?' · 出口变化':'')),node('span',hits.join('  /  ')||'等待采样'));
  const x=64+(roundIndex-1)*($('ai-chart').clientWidth-82)/Math.max(1,count-1);
  const cursor=document.querySelector('#ai-chart .round-cursor');
  cursor?.setAttribute('x1',String(x));cursor?.setAttribute('x2',String(x));
  for(const [id,off] of [['prev-round',roundIndex===1],['next-round',roundIndex===count]]){
    $(String(id)).setAttribute('aria-disabled',String(off));
  }
}

/** @type {{samples:AiSample[],count:number,drift:Set<number>}|null} */
let chartData=null;
/** Render native SVG latency curve & anomaly markers across rounds.
 * @param {AiSample[]} concurrent @param {number} totalRounds @param {Set<number>} driftRounds */
function renderAiChart(concurrent, totalRounds, driftRounds) {
  const box = optEl('ai-chart-box');
  const host = optEl('ai-chart');
  const noteEl = optEl('ai-chart-note');
  if (!box || !host) return;
  if (!concurrent.length) {
    box.hidden = true;
    host.replaceChildren();
    return;
  }
  box.hidden = false;
  chartData={samples:concurrent,count:totalRounds,drift:driftRounds};
  const W = host.clientWidth || 640, H = W<500?180:218, padL = 64, padR = 18, padT = 16, padB = 30;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const rounds = Math.max(2, totalRounds);
  const maxMs = Math.ceil(Math.max(50, ...concurrent.map(s => s.ms)) * 1.12 / 20) * 20;
  const xOf = (/** @type {number} */ r) => padL + ((r - 1) / (rounds - 1)) * plotW;
  const yOf = (/** @type {number} */ ms) => padT + plotH - (Math.min(ms, maxMs) / maxMs) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '每轮延迟变化曲线图', 'aria-describedby':'ai-chart-note' });
  // Gridlines & Y labels
  for (const frac of [0, 0.5, 1]) {
    const val = Math.round(maxMs * frac);
    const y = yOf(val);
    svg.append(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1), stroke: 'var(--border)', 'stroke-dasharray': frac ? '3 4' : '' }));
    const label = svgEl('text', { x: padL - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', fill: 'var(--sub)', 'font-size': 12 });
    label.textContent = val + 'ms';
    svg.append(label);
  }
  // X labels
  for (let r = 1; r <= rounds; r++) {
    const stride=Math.max(1,Math.ceil(36*(rounds-1)/Math.max(1,plotW)));
    if (r!==1 && r!==rounds && ((r-1)%stride || rounds-r<stride))continue;
    const x = xOf(r);
    const label = svgEl('text', { x: x.toFixed(1), y: H - 6, 'text-anchor': 'middle', fill: 'var(--sub)', 'font-size': 12 });
    label.textContent = 'R' + r;
    svg.append(label);
  }
  // Egress drift vertical markers
  for (const r of driftRounds) {
    const x = xOf(r);
    svg.append(svgEl('line', { x1: x.toFixed(1), y1: padT, x2: x.toFixed(1), y2: padT + plotH, stroke: 'var(--bad)', 'stroke-width': 1.5, 'stroke-dasharray': '4 2' }));
  }

  // Family curves (median per round)
  const families = [
    { key:'anthropic',color:'var(--curve)',label:'Anthropic',symbol:'●',dash:'' },
    { key:'openai',color:'var(--pass)',label:'OpenAI',symbol:'■',dash:'7 4' },
    { key:'google',color:'var(--blue)',label:'Google / Gemini',symbol:'◆',dash:'3 4' },
  ];
  const legend=box.querySelector?.('.ai-chart-legend');
  legend?.replaceChildren();
  const values=[];
  for (const fam of families) {
    if(!concurrent.some(s=>s.family===fam.key))continue;
    legend?.append(node('span',fam.symbol+' '+fam.label,'legend-'+fam.key));
    const series=[];
    /** @type {string[]} */
    const pts = [];
    for (let r = 1; r <= rounds; r++) {
      const vals = concurrent.filter(s => s.family === fam.key && s.round === r && (s.verified||s.code==='opaque-reachable')).map(s => s.ms).sort((a, b) => a - b);
      if (vals.length) {
        const med = percentile(vals, 50);
        const x=xOf(r),y=yOf(med);
        series.push('第'+r+'轮 '+fmt(med)+' ms');
        svg.append(fam.key==='anthropic'?svgEl('circle',{cx:x,cy:y,r:4,fill:fam.color}):
          svgEl('rect',{x:x-3.5,y:y-3.5,width:7,height:7,fill:fam.color,transform:'rotate('+(fam.key==='google'?45:0)+' '+x+' '+y+')'}));
        pts.push(xOf(r).toFixed(1) + ',' + yOf(med).toFixed(1));
      }
    }
    values.push(fam.label+' '+(series.join('，')||'暂无有效样本'));
    if (pts.length >= 2) {
      svg.append(svgEl('polyline', { fill: 'none', stroke: fam.color, 'stroke-width': 2.2, 'stroke-linejoin': 'round','stroke-dasharray':fam.dash||'none', points: pts.join(' ') }));
    }
  }

  // Anomaly markers (failures / timeouts / severe spikes)
  let anomalyCount = 0;
  for (const s of concurrent) {
    if (s.severity === 'danger') {
      anomalyCount++;
      const cx = xOf(s.round).toFixed(1);
      const cy = yOf(s.ms).toFixed(1);
      svg.append(svgEl('circle', { cx, cy, r: 4.5, fill: 'var(--bad)', stroke: 'var(--bg-cell)', 'stroke-width': 1.5 }));
    }
  }
  if(anomalyCount||driftRounds.size)legend?.append(node('span','异常或出口变化','danger'));
  svg.setAttribute('aria-label','各轮有效延迟中位数。'+values.join('。'));
  svg.append(svgEl('line',{class:'round-cursor',y1:padT,y2:H-padB,stroke:'var(--sub)','stroke-dasharray':'3 4','stroke-width':1}));
  host.replaceChildren(svg);
  showRound(roundIndex);
  if (noteEl) {
    noteEl.textContent = '各服务商按轮次显示有效耗时中位数。Claude 系列仅在奇数轮采样，跨域响应只代表收到数据· 共标记 ' + anomalyCount + ' 个异常/超时点' + (driftRounds.size ? ' · 红色虚线为出口 IP 变化轮次' : '') + '。';
  }
}

/** @param {AiTargetDef[]} targets @param {AiSample[]} concurrent @param {AiSample[]} serial @param {AiSample[]} heartbeat @param {number} rounds */
function renderAiCards(targets, concurrent, serial, heartbeat, rounds) {
  const host = $('ai-cards');
  host.replaceChildren(...targets.map(t => {
    const group = concurrent.filter(s => s.targetId === t.id);
    const seq = serial.filter(s => s.targetId === t.id);
    const hb = heartbeat.filter(s => s.targetId === t.id);
    const card = node('div', undefined, 'ai-card');

    const head = node('div', undefined, 'ai-card-head');
    const tagCls = t.layer === 'api-gateway' ? 'layer-tag gw' : t.layer === 'opaque-web' ? 'layer-tag opaque' : 'layer-tag';
    head.append(node('h3', t.name), node('span', t.layerLabel, tagCls));

    const verifiedOk = group.filter(s => s.verified).length;
    const reachableOk = group.filter(s => s.reachable).length;
    const timeouts = group.filter(s => s.code === 'timeout').length;
    const failures = group.filter(s => s.severity === 'danger').length;
    const maxStreak = maxConsecutiveFailures(group, s => s.severity === 'danger');
    const validTimes = group.filter(s => s.verified||s.code==='opaque-reachable').map(s => s.ms);
    const coldMs = group[0]?.verified||group[0]?.code==='opaque-reachable' ? group[0].ms : null;
    const stats = summarizeLatencies(validTimes, coldMs);

    const headlinePct = group.length
      ? (t.layer === 'opaque-web'
        ? Number((100 * reachableOk / group.length).toFixed(1)) + '%'
        : Number((100 * verifiedOk / group.length).toFixed(1)) + '%')
      : '—';

    let pillText = '等待中', pillTone = 'muted';
    if (group.length) {
      const geo = group.find(s => s.code === 'geo-blocked');
      const chal = group.find(s => s.code === 'challenge');
      const rl = group.find(s => s.code === 'rate-limited');
      if (geo) { pillText = '地区受限'; pillTone = 'danger'; }
      else if (chal) { pillText = '出现验证页/拦截'; pillTone = 'danger'; }
      else if (rl) { pillText = '触发限流 (429)'; pillTone = 'danger'; }
      else if (t.layer === 'opaque-web') {
        pillText = reachableOk === group.length ? '仅网络可达 · 跨域受限' : reachableOk > 0 ? '部分可达 · 跨域受限' : '不可达 / 超时';
        pillTone = reachableOk > 0 ? 'warn' : 'danger';
      } else if (verifiedOk === group.length) {
        pillText = t.layer==='api-gateway'?group[0].state:'边缘 HTTPS 正常';
        pillTone = 'ok';
      } else if (verifiedOk > 0) {
        pillText = '波动 · 部分失败';
        pillTone = 'warn';
      } else {
        pillText = timeouts === group.length ? '全部超时' : group.find(s=>!s.verified)?.state||'未验证';
        pillTone = 'danger';
      }
    }

    const strip = node('div', undefined, 'ai-strip');
    strip.setAttribute('aria-hidden', 'true');
    for (let j = 0; j < (t.family === 'anthropic' ? rounds / 2 : rounds); j++) {
      const s = group[j];
      const cls = !s ? '' : s.verified ? 'received' : s.code === 'opaque-reachable' ? 'opaque' : 'missed';
      const bar = node('span', '', cls);
      if (s) bar.title = '第 ' + s.round + ' 轮 · ' + s.state + ' · ' + s.ms + ' ms' + (s.cold ? '（首轮）' : '');
      strip.append(bar);
    }

    const count=t.layer==='opaque-web'?reachableOk:verifiedOk;
    const metricName=t.layer==='opaque-web'?'网络可达':'响应符合预期';
    const brief=optEl('brief-'+t.id);
    if(brief){
      brief.textContent=group.length?(t.layer==='opaque-web'?'可达 ':'验证 ')+count+'/'+group.length:'等待中';
      brief.className='service-state '+pillTone;
    }
    const detail=node('details');
    const before=host.querySelector?.('[data-service="'+t.id+'"] details');
    if(before?.hasAttribute('open'))detail.open=true;
    card.setAttribute('data-service',t.id);
    card.append(head,node('strong',group.length?metricName+' '+count+'/'+group.length:'等待响应'),
      node('span', pillText, 'state-pill ' + pillTone),strip,detail);
    detail.append(node('summary',(t.layer==='opaque-web'?'可达率 ':'符合率 ')+headlinePct+' · 详情'),
      node('p', (t.layer === 'opaque-web' ? '跨域可达 ' + reachableOk : '已验证 ' + verifiedOk) + '/' + group.length + ' · P50 ' + fmt(stats.p50) + ' / P95 ' + fmt(stats.p95) + ' ms'),
      node('p','首轮 '+fmt(stats.coldMs)+' · 后续中位 '+fmt(stats.warmP50)+' ms'),
      node('p','收到响应 '+reachableOk+'/'+group.length+' · 最慢有效响应 '+fmt(stats.max)+' ms'),
      node('p', '相邻差 ' + fmt(stats.count>1?stats.jitter:null) + ' ms · 超时 ' + timeouts + ' · 异常 ' + Math.max(0, failures - timeouts)),
      node('p', '最长连续异常 ' + maxStreak + (seq.length ? ' · 串行 ' + seq.filter(s => s.verified || s.code === 'opaque-reachable').length + '/' + seq.length : '') + (hb.length ? ' · 复测 ' + hb.filter(s => s.verified || s.code === 'opaque-reachable').length + '/' + hb.length : '')),
    );
    return card;
  }));
}

function renderEgressAndPrivacyTables() {
  const wrap = optEl('ai-egress-wrap');
  const tbody = optEl('ai-egress-body');
  if (wrap && tbody) {
    wrap.hidden = !lastEgressTableRows.length;
    tbody.replaceChildren(...lastEgressTableRows.map(r => {
      const tr = node('tr');
      tr.append(
        node('td', r.domain),
        node('td', r.layer),
        node('td', formatDisplayIP(r.ip)),
        node('td', r.region + (r.colo ? ' / ' + r.colo : '')),
        node('td', (r.proto || '—') + (r.tls ? ' · ' + r.tls : '')),
        node('td', r.consistent === null ? '未核实' : r.consistent ? '一致' : '不一致 ⚠'),
      );
      return tr;
    }));
  }

  const pGrid = optEl('ai-privacy-grid');
  if (pGrid) {
    const { ipStack, webrtc, dns } = lastPrivacyResults;
    const any = Boolean(ipStack || webrtc || dns);
    pGrid.hidden = !any;
    pGrid.replaceChildren();
    if (ipStack) {
      const c = node('div', undefined, 'priv-card');
      const v4Ips = Array.from(new Set(ipStack.ipv4.filter(x => x.ok).map(x => formatDisplayIP(x.ip))));
      const v4Status = ipStack.v4Consistent === true ? '多源 IPv4 一致' : ipStack.v4Consistent === false ? '多源 IPv4 分歧 ⚠' : 'IPv4 探测未完成';
      const v6Status = ipStack.v6Exposed ? '检测到 IPv6 出口（' + ipStack.v6Ips.map(x => formatDisplayIP(x)).join(', ') + '）' : '未观测到 IPv6 连通（结果可能受浏览器或网络限制）';
      c.append(node('h4', '多源 IPv4 / IPv6（主动勾选）'), node('strong', v4Status), node('p', 'IPv4：' + (v4Ips.length ? v4Ips.join(' / ') : '未获取') + '。' + v6Status + '。'));
      pGrid.append(c);
    }
    if (webrtc) {
      const c = node('div', undefined, 'priv-card');
      const pubV4 = webrtc.srflxV4.map(x => formatDisplayIP(x));
      const pubV6 = webrtc.srflxV6.map(x => formatDisplayIP(x));
      const hostNote = webrtc.hostPrivateExposed ? '检测到明文局域网私有 IP' : webrtc.hostMdnsCount > 0 ? '局域网候选已由 mDNS (.local) 隐藏' : '未观测到 host 候选';
      const title = (pubV4.length || pubV6.length) ? '获取到公网 UDP 候选' : '未获取到公网 UDP 地址';
      c.append(node('h4', 'WebRTC / STUN UDP（主动勾选）'), node('strong', title), node('p', '公网 IPv4：' + (pubV4.length ? pubV4.join(', ') : '无') + '；IPv6：' + (pubV6.length ? pubV6.join(', ') : '无') + '。' + hostNote + '。未取址不代表无泄露或 UDP 丢包率。'));
      pGrid.append(c);
    }
    if (dns) {
      const c = node('div', undefined, 'priv-card');
      const title = !dns.ok ? 'DNS 探测未完成（无法判断）' : dns.matchesExitRegion === false ? 'DNS 地区与海外出口不同 ⚠' : 'DNS 解析路径已观测';
      c.append(node('h4', 'DNS / EDNS 探测（主动勾选）'), node('strong', title), node('p', dns.detail));
      pGrid.append(c);
    }
  }
}

function renderAiHistory() {
  const log = optEl('ai-log');
  const host = optEl('ai-history');
  if (!log || !host) return;
  log.hidden = !aiHistory.length;
  host.replaceChildren(...aiHistory.map(x => {
    const row = node('div', undefined, 'ai-history-row');
    row.append(
      node('span', x.date + (x.label ? ' · ' + x.label : '') + (x.profile ? ' [' + x.profile + ']' : '')),
      node('b', (x.scope?x.verifiedRate:'旧版响应率 '+x.rate) + (x.p50 !== null ? ' · P50 ' + Math.round(x.p50) + 'ms' : '')),
      node('small', x.detail + (x.bgDisturbed ? ' · ⚠ 后台干扰' : '')),
    );
    return row;
  }));
  renderTrends();
}

/** @param {string} ip */
async function egressSignature(ip) {
  if (!ip || !globalThis.crypto?.subtle) return '';
  try {
    let salt = localStorage.getItem(AI_KEY + '-salt');
    if (!salt) {
      salt = makeNonce();
      localStorage.setItem(AI_KEY + '-salt', salt);
    }
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '|' + ip));
    return Array.from(new Uint8Array(hash).slice(0, 12), n => n.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}

/** @param {string} filename @param {string} content @param {string} mime */
function downloadTextFile(filename, content, mime) {
  const link = node('a');
  link.href = URL.createObjectURL(new Blob([content], { type: mime }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/** @param {AiSample[]} samples */
function cloudflareStats(samples) {
  const valid = samples.filter(s=>s.verified).map(s=>s.ms);
  const stats = summarizeLatencies(valid);
  return {
    total:samples.length, ok:valid.length, timeouts:samples.filter(s=>s.code==='timeout').length,
    p50:valid.length ? Math.round(stats.p50) : null,
    p95:valid.length ? Math.round(stats.p95) : null,
    jitter:valid.length>1 ? Math.round(stats.jitter) : null
  };
}

/** @param {AiSample[]} rows @param {number} planned */
function showCloudflare(rows, planned) {
  const box=$('cf-stability');
  box.hidden=!planned;
  if (!planned) return;
  const stats=cloudflareStats(rows);
  $('cf-samples').textContent=stats.ok+'/'+stats.total+' 次有效 · 超时 '+stats.timeouts+' 次';
  $('cf-latency').textContent='P50 '+fmt(stats.p50)+' ms · P95 '+fmt(stats.p95)+' ms · 相邻差 '+fmt(stats.jitter)+' ms';
  const strip=$('cf-strip');
  strip.replaceChildren();
  for(let i=0;i<planned;i++){
    const item=rows[i];
    const bar=node('span','',!item?'':item.verified?'received':'missed');
    if(item)bar.title=item.phase+' '+item.round+' · '+item.state+' · '+item.ms+' ms';
    strip.append(bar);
  }
}

/** Core AI + Privacy diagnostic execution.
 * @param {AbortSignal} signal @param {{profile?: 'quick'|'deep', suiteMode?: boolean, acknowledged?: number}} [opts] */
async function runAiDiagnostics(signal, opts = {}) {
  if(!opts.suiteMode) {latestRecord=null; $('suite-status').hidden=true;}
  if(opts.suiteMode)startPresentation();
  lastEgressTableRows=[];
  lastPrivacyResults={ipStack:null,webrtc:null,dns:null};
  latestAiSummary=null;
  $('verdict-panel').hidden=true;
  $('ai-egress-wrap').hidden=true;
  $('ai-privacy-grid').hidden=true;
  $('ai-chart-box').hidden=true;roundIndex=1;chartData=null;
  for(const id of ['ai-route','ai-stun','ai-detail','ai-repeat','ai-delta','ai-total','ai-cards']) $(id).textContent='';
  const profileEl = /** @type {HTMLSelectElement|null} */ (optEl('ai-profile'));
  const profile = opts.profile || (profileEl?.value === 'quick' ? 'quick' : 'deep');
  const rounds = profile === 'quick' ? 6 : 12;
  const doSerial = profile === 'deep';
  const doHeartbeat = profile === 'deep';
  const gapMs = profile === 'quick' ? 750 : 1000;

  const targets = AI_TARGETS.filter(t => selectedTargetIds.has(t.id));
  const activeTargets = targets;
  if (!activeTargets.length) throw Error('请先选择检测目标');
  const useReference=activeTargets.some(t=>t.family==='anthropic');
  const otherTargets=activeTargets.filter(t=>t.family!=='anthropic');

  const useIpStack = Boolean((/** @type {HTMLInputElement|null} */ (optEl('ai-ipstack')))?.checked);
  const useUdp = Boolean((/** @type {HTMLInputElement|null} */ (optEl('ai-udp')))?.checked);
  const useDns = Boolean((/** @type {HTMLInputElement|null} */ (optEl('ai-dns')))?.checked);

  const serialCount = doSerial ? activeTargets.length * 2 : 0;
  const heartbeatRounds = doHeartbeat ? 6 : 0;
  const heartbeatTargets = activeTargets.filter(t => ['openai-api', 'gemini-api'].includes(t.id));
  const cfCount=useReference ? rounds + heartbeatRounds : 0;
  const aiCount=rounds/2*(activeTargets.length+otherTargets.length);
  const totalSteps=aiCount+cfCount+serialCount+heartbeatRounds*heartbeatTargets.length+2+
    Number(activeTargets.some(t=>t.id==='openai-api'));
  /** @type {AiSample[]} */
  const reference=[];
  showCloudflare(reference,cfCount);
  /** @param {number} round @param {number} limit @param {boolean} periodic */
  const sampleReference=async (round,limit,periodic)=>{
    if(!useReference)return;
    const sample=await probeTraceUrl(signal,'cf-reference','Cloudflare 稳定性',API+'/cdn-cgi/trace',
      periodic?'基准周期':'基准采样',round,limit);
    reference.push(sample);
    showCloudflare(reference,cfCount);
  };
  let completedSteps = 0;

  const prog = $('ai-progress');
  prog.max = Math.max(1, totalSteps);
  prog.value = 0;
  $('ai-results').hidden = false;
  renderAiCards(targets, [], [], [], rounds);
  for (const id of ['ai-csv', 'ai-md', 'ai-json']) {
    const b = optEl(id);
    if (b) b.hidden = true;
  }

  /** @type {AiSample[]} */
  const concurrent = [];
  /** @type {AiSample[]} */
  const serial = [];
  /** @type {AiSample[]} */
  const heartbeat = [];
  /** @type {AiSample[]} */
  const extraTraces = [];
  /** @type {Set<number>} */
  const driftRounds = new Set();

  $('ai-status').textContent = '正在核对初始海外出口…';
  const before = await probeTraceUrl(signal, 'cf-start', 'Cloudflare 起始出口', API + '/cdn-cgi/trace', '出口', 1, 5000);
  completedSteps++;
  prog.value = completedSteps;

  // If OpenAI API is selected, also read api.openai.com/cdn-cgi/trace once to verify its egress IP/colo
  if (activeTargets.some(t => t.id === 'openai-api')) {
    extraTraces.push(await probeTraceUrl(signal, 'openai-trace', 'OpenAI API 出口 Trace', 'https://api.openai.com/cdn-cgi/trace', '出口', 1, 5000));
  }

  if(activeTargets.some(t=>t.id==='openai-api')) prog.value=++completedSteps;
  let refIp = before.ip || '';
  for (let i = 1; i <= rounds; i++) {
    const limit = i === 1 ? 6000 : 4000;
    $('ai-status').textContent = '并发检测 · 第 ' + i + '/' + rounds + ' 轮' + (i === 1 ? '（首轮 6s 时限）' : '');
    signal.throwIfAborted();
    // A different tab may have started a test while the suite measured bandwidth.
    if(i===1 && useReference && opts.acknowledged!==undefined && lastClaudeRequest()>opts.acknowledged &&
       !(await confirmClaudeRepeat())) throw new DOMException('稍后再测','AbortError');
    signal.throwIfAborted();
    const scheduled=i%2 ? activeTargets : otherTargets;
    const [batch]=await Promise.all([
      Promise.all(scheduled.map(t=>probeAiTarget(signal,t,'并发',i,limit,i===1))),
      sampleReference(i,limit,false)
    ]);
    signal.throwIfAborted();
    for (const s of batch) {
      if (s.ip) {
        if (!refIp) refIp = s.ip;
        else if (s.ip.includes(':')===refIp.includes(':') && !sameIP(s.ip, refIp)) driftRounds.add(i);
      }
    }
    concurrent.push(...batch);
    completedSteps += batch.length + Number(useReference);
    prog.value = Math.min(prog.max, completedSteps);
    renderAiCards(activeTargets, concurrent, serial, heartbeat, rounds);
    renderAiChart(concurrent, rounds, driftRounds);
    const vOk = concurrent.filter(s => s.verified).length;
    const vTot = concurrent.filter(s => s.layer !== 'opaque-web').length;
    const oOk = concurrent.filter(s => s.code === 'opaque-reachable').length;
    const oTot = concurrent.filter(s => s.layer === 'opaque-web').length;
    $('ai-total').textContent = '收到响应 '+concurrent.filter(s=>s.reachable).length+'/'+concurrent.length+(vTot?' · 可读目标符合预期 '+vOk+'/'+vTot:'');
    if (i < rounds) await sleep(signal, gapMs);
  }

  if (doSerial) {
    let idx = 0;
    for (let rep = 1; rep <= 2; rep++) {
      for (const t of activeTargets) {
        idx++;
        $('ai-status').textContent = '串行复测（10s 时限）· ' + idx + '/' + serialCount;
        const s = await probeAiTarget(signal, t, '串行', rep, 10000, false);
        serial.push(s);
        completedSteps++;
        prog.value = Math.min(prog.max, completedSteps);
        renderAiCards(activeTargets, concurrent, serial, heartbeat, rounds);
        if (idx < serialCount) await sleep(signal, 350);
      }
    }
  }

  if (doHeartbeat && (heartbeatTargets.length || useReference)) {
    for (let r = 1; r <= heartbeatRounds; r++) {
      $('ai-status').textContent = (useReference?'Cloudflare 稳定性与周期复测':'周期复测')+' · '+r+'/'+heartbeatRounds;
      const [hbBatch]=await Promise.all([
        Promise.all(heartbeatTargets.map(t=>probeAiTarget(signal,t,'周期复测',r,5000,false))),
        sampleReference(r,5000,true)
      ]);
      signal.throwIfAborted();
      heartbeat.push(...hbBatch);
      completedSteps += hbBatch.length + Number(useReference);
      prog.value = Math.min(prog.max, completedSteps);
      renderAiCards(activeTargets, concurrent, serial, heartbeat, rounds);
      if (r < heartbeatRounds) await sleep(signal, 4500);
    }
  }

  /** @type {IpStackResult | null} */
  let ipStack = null;
  /** @type {WebRtcResult | null} */
  let webrtc = null;
  /** @type {DnsProbeResult | null} */
  let dns = null;

  if (useIpStack) {
    $('ai-status').textContent = '正在执行多源 IPv4 / IPv6 交叉核验…';
    ipStack = await runIpStackProbe(signal);
  }
  if (useUdp) {
    $('ai-status').textContent = '正在收集 WebRTC / STUN UDP 候选…';
    webrtc = await runWebRtcProbe(signal, profile === 'quick' ? 2 : 4);
  }

  $('ai-status').textContent = '正在复核结束出口…';
  const after = await probeTraceUrl(signal, 'cf-end', 'Cloudflare 结束出口', API + '/cdn-cgi/trace', '出口', 2, 5000);
  completedSteps++;
  prog.value = prog.max;

  const webSamples = [before, ...extraTraces, ...concurrent, ...serial, ...heartbeat, ...reference, after];
  const allRows = webrtc ? webSamples.concat(webrtc.samples) : webSamples;
  const firstCountry = webSamples.find(s => s.region)?.region || '';

  if (useDns) {
    $('ai-status').textContent = '正在执行 DNS / EDNS 解析路径探测…';
    dns = await runDnsProbe(signal, firstCountry);
  }

  // Aggregate egress consistency across all readable HTTPS domains (+ opt-in sources)
  /** @type {Set<string>} */
  const httpsIpSet = new Set();
  /** @type {Set<string>} */
  const allIpSet = new Set();
  /** @type {Set<string>} */
  const protoSet = new Set();
  for (const s of webSamples) {
    if (s.ip) { httpsIpSet.add(s.ip); allIpSet.add(s.ip); }
    const p = s.timing?.protocol || s.http;
    if (p) protoSet.add(p);
  }
  const extraIps=ipStack?[...ipStack.ipv4,...ipStack.ipv6].filter(x=>x.ok && x.ip).map(x=>x.ip):[];
  const udpIps=webrtc?[...webrtc.srflxV4,...webrtc.srflxV6]:[];
  for(const ip of [...extraIps,...udpIps]) allIpSet.add(ip);
  const refExit = before.ip || Array.from(httpsIpSet)[0] || '';
  const traces=activeTargets.filter(t=>t.layer==='edge-trace');
  const egressComplete=Boolean(before.ip && after.ip && before.ip.includes(':')===after.ip.includes(':') &&
    traces.length && traces.every(t=>concurrent.some(s=>s.targetId===t.id && s.ip)));
  const exits=checkExits([...httpsIpSet,...extraIps],udpIps,useUdp,egressComplete);
  const egressConsistent=exits.consistent;
  const regionDisplay = countryName(firstCountry);

  // Build per-domain egress matrix
  const domainSpecs = [
    { id: 'cf-start', domain: 'speed.cloudflare.com (起始)', layer: '边缘 Trace' },
    { id: 'claude-web', domain: 'claude.ai', layer: '边缘 Trace' },
    { id: 'anthropic-api', domain: 'api.anthropic.com', layer: '边缘 Trace' },
    { id: 'chatgpt-web', domain: 'chatgpt.com', layer: '边缘 Trace' },
    { id: 'openai-trace', domain: 'api.openai.com', layer: '边缘 Trace + 网关' },
    { id: 'codex-auth', domain: 'auth.openai.com', layer: '鉴权 Trace' },
    { id:'cf-reference', domain:'speed.cloudflare.com (稳定性)', layer:'边缘 Trace' },
    { id: 'cf-end', domain: 'speed.cloudflare.com (结束)', layer: '边缘 Trace' },
  ];
  lastEgressTableRows = [];
  for (const spec of domainSpecs) {
    const seenIps = new Set();
    for(const sample of webSamples){
    if(sample.targetId!==spec.id || !sample.ip || seenIps.has(sample.ip))continue;
    seenIps.add(sample.ip);
    lastEgressTableRows.push({
      domain: spec.domain,
      layer: spec.layer,
      ip: sample.ip || '未知',
      region: countryName(sample.region),
      colo: sample.colo || '',
      proto: sample.timing?.protocol || sample.http || '',
      tls: sample.tls || '',
      consistent:refExit && sample.ip && sample.ip.includes(":")===refExit.includes(":")?sameIP(sample.ip,refExit):null,
    });
  }
  }
  lastPrivacyResults = { ipStack, webrtc, dns };
  renderEgressAndPrivacyTables();

  const routeText=exits.text;
  $('ai-route').classList.toggle('warn',egressConsistent!==true);
  $('ai-route').textContent=routeText+(egressConsistent && firstCountry?' · '+regionDisplay:'');

  const udpSummary = useUdp && webrtc
    ? 'UDP 取址 ' + (webrtc.googleOk + webrtc.cfOk) + '/' + (webrtc.rounds * 2) + '（Google ' + webrtc.googleOk + '/' + webrtc.rounds + ' · Cloudflare ' + webrtc.cfOk + '/' + webrtc.rounds + '）'
    : '未选 UDP';
  $('ai-stun').textContent = udpSummary;

  const httpsReads = webSamples.filter(s => s.ip).length;
  $('ai-detail').textContent = '已读取 HTTPS 出口 ' + httpsReads + ' 次（覆盖 ' + lastEgressTableRows.length + ' 个端点）；Gemini 网页 / AI Studio 出口不可读。' +
    (egressConsistent===false?'出口差异可能来自分流或负载均衡，请结合客户端日志核对。':'') +
    (useUdp && webrtc && (webrtc.googleOk + webrtc.cfOk) < webrtc.rounds * 2 ? ' UDP 未返回地址可能源于浏览器隐私策略或代理限制，不能换算为丢包率。' : '');

  const cf=useReference?cloudflareStats(reference):null;
  const hbOk = heartbeat.filter(s => s.verified || s.code === 'opaque-reachable').length;
  $('ai-repeat').textContent = doHeartbeat
    ? (heartbeat.length?'周期复测 '+hbOk+'/'+heartbeat.length+' 次符合预期（间隔 4.5s） · ':'')+'串行复测 ' + serial.filter(s => s.verified || s.code === 'opaque-reachable').length + '/' + serial.length
    : '快速模式未执行串行复测与周期复测（切换「完整深度」可开启）。';

  // Stats for verified vs opaque
  const verifiedList = concurrent.filter(s => s.layer !== 'opaque-web');
  const opaqueList = concurrent.filter(s => s.layer === 'opaque-web');
  const verifiedOk = verifiedList.filter(s => s.verified).length;
  const opaqueOk = opaqueList.filter(s => s.code === 'opaque-reachable').length;
  const timeouts = concurrent.filter(s => s.code === 'timeout').length;
  const verifiedRateStr = verifiedList.length ? Number((100 * verifiedOk / verifiedList.length).toFixed(1)) + '%' : '—';
  const reachableRateStr = concurrent.length ? Number((100 * concurrent.filter(s => s.reachable).length / concurrent.length).toFixed(1)) + '%' : '—';

  const valid=concurrent.filter(s=>s.verified || s.code==='opaque-reachable');
  const medians=activeTargets.map(t=>summarizeLatencies(valid.filter(s=>s.targetId===t.id).map(s=>s.ms)).p50);
  const overallStats=summarizeLatencies(medians);

  const maxConsecFail = Math.max(0, ...activeTargets.map(t => maxConsecutiveFailures(concurrent.filter(s => s.targetId === t.id), s => s.severity === 'danger')));

  /** @type {Record<string, {verifiedOk:number, verifiedTotal:number, opaqueOk:number, opaqueTotal:number, failures:number, geoOrChallenge:number, p50:number|null}>} */
  const families = {
    anthropic: { verifiedOk: 0, verifiedTotal: 0, opaqueOk: 0, opaqueTotal: 0, failures: 0, geoOrChallenge: 0, p50: null },
    openai: { verifiedOk: 0, verifiedTotal: 0, opaqueOk: 0, opaqueTotal: 0, failures: 0, geoOrChallenge: 0, p50: null },
    google: { verifiedOk: 0, verifiedTotal: 0, opaqueOk: 0, opaqueTotal: 0, failures: 0, geoOrChallenge: 0, p50: null },
  };
  for (const fam of Object.keys(families)) {
    const fList = concurrent.filter(s => s.family === fam);
    const fv = fList.filter(s => s.layer !== 'opaque-web');
    const fo = fList.filter(s => s.layer === 'opaque-web');
    const times = fList.filter(s => s.reachable).map(s => s.ms).sort((a, b) => a - b);
    families[fam] = {
      verifiedOk: fv.filter(s => s.verified).length,
      verifiedTotal: fv.length,
      opaqueOk: fo.filter(s => s.code === 'opaque-reachable').length,
      opaqueTotal: fo.length,
      failures: fList.filter(s => s.severity === 'danger').length,
      geoOrChallenge: fList.filter(s => s.code === 'geo-blocked' || s.code === 'challenge').length,
      p50: times.length ? percentile(times, 50) : null,
    };
  }

  const bgState = opts.suiteMode ? { disturbed: bgHiddenCount > 0 || bgHiddenMs > 300 } : stopBgWatch();
  latestAiSummary = {
    verifiedOk, verifiedTotal: verifiedList.length, opaqueOk, opaqueTotal: opaqueList.length,
    timeouts, totalProbes: concurrent.length, maxConsecFail,
    maxUnanswered:Math.max(...activeTargets.map(t=>maxConsecutiveFailures(concurrent.filter(s=>s.targetId===t.id),s=>!s.reachable))),
    unreadable:concurrent.filter(s=>!s.reachable).length,
    httpErrors:verifiedList.filter(s=>s.reachable&&!s.verified).length,
    p50:medians.every(Number.isFinite)?overallStats.p50:null,
    jitter: targetVariation(concurrent),quick:profile==='quick',
    p95:valid.length?Math.max(...activeTargets.map(t=>summarizeLatencies(valid.filter(s=>s.targetId===t.id).map(s=>s.ms)).p95).filter(Number.isFinite)):null,

    egressIps: Array.from(allIpSet),
    egressConsistent, region: regionDisplay, families,
    heartbeatOk: hbOk, heartbeatTotal: heartbeat.length, cf,
    ipStack, webrtc, dns, protocols: Array.from(protoSet),
  };

  const scope='v3|'+(useReference?'cf-low-1|':'')+(opts.suiteMode?'suite':'ai')+'|'+activeTargets.map(t=>t.id).join(',')+'|'+[useIpStack,useDns,useUdp].map(Number).join('');
  const runLabel=$('label').value.trim().slice(0,60);
  const runProfile=profile==='quick'?'快速':'深度';

  const targetSummaries = activeTargets.map(t => {
    const g = concurrent.filter(s => s.targetId === t.id);
    const okCount = t.layer === 'opaque-web' ? g.filter(s => s.reachable).length : g.filter(s => s.verified).length;
    const ts = summarizeLatencies(g.filter(s=>s.verified||s.code==='opaque-reachable').map(s=>s.ms), g[0]?.verified||g[0]?.code==='opaque-reachable' ? g[0].ms : null);
    return {
      id: t.id, name: t.name, layerLabel: t.layerLabel,
      headline:g.find(s=>!s.verified && s.code!=='opaque-reachable')?.state || (t.layer==='opaque-web'?'仅网络可达（跨域受限）':g[0]?.state||'未测'),
      ratio: okCount + '/' + g.length,received:g.filter(s=>s.reachable).length,total:g.length,
      timeout:g.filter(s=>s.code==='timeout').length,unexpected:g.filter(s=>s.reachable&&!s.verified&&s.code!=='opaque-reachable').length,
      p50: fmt(ts.p50), p95: fmt(ts.p95), jitter: fmt(ts.count>1?ts.jitter:null), cold: fmt(ts.coldMs),
      maxConsecFail: maxConsecutiveFailures(g, s => s.severity === 'danger'),
    };
  });

  lastAiRows = allRows;
  lastAiReportObj = {
    cloudflare:cf,
    profile: profile === 'quick' ? '快速 6 轮' : '完整深度 12 轮+串行+复测',
    bgDisturbed: bgState.disturbed,
    diagnosis:null,
    speed: latestRecord,
    egressConsistent,
    egressCount: allIpSet.size,
    region: regionDisplay,
    protocols: Array.from(protoSet),
    privacySanitized: {
      ipStackTested: Boolean(ipStack),
      v4Consistent: ipStack?.v4Consistent ?? null,
      v6Exposed: ipStack?.v6Exposed ?? null,
      webrtcTested: Boolean(webrtc),
      webrtcPublicFound: webrtc ? (webrtc.srflxV4.length + webrtc.srflxV6.length) > 0 : null,
      webrtcHostPrivateExposed: webrtc?.hostPrivateExposed ?? null,
      dnsTested: Boolean(dns),

      dnsMatchesExit: dns?.matchesExitRegion ?? null,
    },
    targets: targetSummaries,
  };

  const sig=await egressSignature(egressConsistent===true && allIpSet.size===1?refExit:'');
  signal.throwIfAborted();
  loadAiHistory();
  const previous=runLabel?aiHistory.find(x=>x.scope===scope && x.label===runLabel && x.profile===runProfile && !x.bgDisturbed):null;
  $('ai-delta').textContent=previous && !bgState.disturbed
    ? (sig && previous.signature ? (sig===previous.signature?'与同线路上次可读出口一致':'同线路可读出口有变化'):'跨次出口未核实')
    : '暂无同线路同设置的有效对照';
  const detailStr = (verifiedList.length?'符合预期 '+verifiedOk+'/'+verifiedList.length:'无可读目标') +
    (opaqueList.length ? ' · 跨域可达 ' + opaqueOk + '/' + opaqueList.length : '') +
    (cf?' · Cloudflare '+cf.ok+'/'+cf.total:'')+
    ' · 目标中位值 ' + fmt(latestAiSummary.p50) + ' / 最高 P95 ' + fmt(latestAiSummary.p95) + ' ms · ' + udpSummary + ' · ' + routeText;
  const nowDate = new Date();
  aiHistory.unshift({
    isoDate: nowDate.toISOString(),
    date: nowDate.toLocaleString('zh-CN', { hour12: false }),
    label:runLabel,profile:runProfile,scope,
    services:activeTargets.map(t=>{
      const g=valid.filter(s=>s.targetId===t.id);
      return {id:t.id,ok:g.length,n:concurrent.filter(s=>s.targetId===t.id).length,ms:g.length?summarizeLatencies(g.map(s=>s.ms)).p50:null};
    }),
    verifiedRate: verifiedRateStr,
    reachableRate: reachableRateStr,
    rate: verifiedRateStr !== '—' ? verifiedRateStr : reachableRateStr,
    p50: latestAiSummary.p50,
    p95: latestAiSummary.p95,
    jitter: latestAiSummary.jitter,
    maxConsecFail,
    egressConsistent,
    region: regionDisplay,
    detail: detailStr,
    signature: sig,
    bgDisturbed: bgState.disturbed,
    confidence:'—',
  });
  aiHistory = aiHistory.slice(0, 30);
  const dayDeltaText=compareTodayVsYesterday(latestRecord?history:[],aiHistory);
  const diagnosis=evaluateDiagnosis({speed:latestRecord,ai:latestAiSummary,bgDisturbed:bgState.disturbed,dayDeltaText});
  aiHistory[0].confidence=diagnosis.confidence.level;
  lastAiReportObj.diagnosis=diagnosis;
  for (const id of ['ai-csv','ai-md','ai-json']) $(id).hidden=false;
  try { localStorage.setItem(AI_KEY, JSON.stringify(aiHistory)); }
  catch { $('ai-delta').textContent += ' · 仅本页可见'; }

  renderAiHistory();
  $('latest-ai').hidden=false;
  $('show-exits').hidden=false;
  renderVerdict(bgState.disturbed);
  $('ai-status').textContent = '检测完成 · ' + (verifiedList.length?'符合预期 '+verifiedRateStr:'无可读目标')  + (opaqueList.length ? '（跨域受限可达 ' + opaqueOk + '/' + opaqueList.length + '）' : '');
}

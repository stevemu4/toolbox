// ============================================================================
// Pure Diagnostic & Statistical Core (unit-tested directly via __networkDiag)
// ============================================================================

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
  return new URL('http://[' + ip + ']/').hostname.slice(1,-1);
}

/** @param {unknown} a @param {unknown} b */
function sameIP(a, b) { return validIP(a) && normalizedIP(a) === normalizedIP(b); }

/** @param {string} ip */
function isPrivateIP(ip) {
  const n = normalizedIP(ip);
  if (!n) return false;
  if (n.includes(':')) {
    const clean = n.replace(/^\[|\]$/g, '').toLowerCase();
    return clean === '::1' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd');
  }
  const p = n.split('.').map(Number);
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

/** @param {string | undefined} ip @param {boolean} [masked] */
function formatDisplayIP(ip, masked = privacyMaskOn) {
  if (!ip || ip === '—' || ip === '未知' || ip === '未取得' || ip === '未复核') return ip || '—';
  if (!masked) return ip;
  if (!validIP(ip)) return '已遮罩';
  if (ip.includes(':')) return '••••:••••:••• (IPv6 已遮罩)';
  const parts = ip.split('.');
  return parts[0] + '.•••.•••.' + parts[3];
}

/** @param {string|undefined} code */
function countryName(code) {
  if (code === 'T1') return '匿名网络（无地区）';
  if (!code || code === 'XX' || !/^[A-Z]{2}$/.test(code)) return '未知';
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) + ' (' + code + ')'; }
  catch { return code; }
}

/** @param {number[]} sortedAsc @param {number} p */
function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return NaN;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (Math.max(0, Math.min(100, p)) / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

/** @param {number[]} series */
function meanJitter(series) {
  if (series.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < series.length; i++) sum += Math.abs(series[i] - series[i - 1]);
  return sum / (series.length - 1);
}

/** @param {number[]} series @param {number|null} [coldMs] @returns {LatencySummary} */
function summarizeLatencies(series, coldMs = null) {
  const valid = series.filter(x => Number.isFinite(x) && x >= 0);
  if (!valid.length) {
    return { p50: NaN, p90: NaN, p95: NaN, max: NaN, min: NaN, jitter: NaN, coldMs, warmP50: null, count: 0 };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const warmSeries = coldMs !== null ? valid.slice(1) : valid;
  const warmSorted = [...warmSeries].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
    min: sorted[0],
    jitter: meanJitter(valid),
    coldMs,
    warmP50: warmSorted.length ? percentile(warmSorted, 50) : null,
    count: valid.length,
  };
}

/** @template T @param {T[]} items @param {(item: T) => boolean} isFailure */
function maxConsecutiveFailures(items, isFailure) {
  let maxStreak = 0, cur = 0;
  for (const item of items) {
    if (isFailure(item)) { cur++; if (cur > maxStreak) maxStreak = cur; }
    else cur = 0;
  }
  return maxStreak;
}

/** @param {number|null} idleP50 @param {number|null} loadedP50 @returns {BloatResult} */
function gradeBufferbloat(idleP50, loadedP50) {
  if (idleP50 === null || loadedP50 === null || !Number.isFinite(idleP50) || !Number.isFinite(loadedP50)) {
    return { delta: null, grade: '—', label: '未测', tone: 'muted' };
  }
  const delta = Math.max(0, loadedP50 - idleP50);
  if (delta < 10) return { delta, grade: 'A+', label: '极低膨胀', tone: 'ok' };
  if (delta < 30) return { delta, grade: 'A', label: '优秀', tone: 'ok' };
  if (delta < 60) return { delta, grade: 'B', label: '良好', tone: 'ok' };
  if (delta < 150) return { delta, grade: 'C', label: '中度膨胀', tone: 'warn' };
  if (delta < 300) return { delta, grade: 'D', label: '明显膨胀', tone: 'warn' };
  return { delta, grade: 'F', label: '严重膨胀', tone: 'danger' };
}

/** @param {string} text */
function parseTraceBody(text) {
  /** @type {Record<string, string>} */
  const map = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) map[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  const ip = validIP(map.ip) ? normalizedIP(map.ip) : '';
  const region = /^[A-Z]{2}$/.test(map.loc || '') || map.loc === 'T1' ? map.loc : '';
  return {
    ip,
    region,
    colo: map.colo || '',
    http: map.http || '',
    tls: map.tls || '',
    sni: map.sni || '',
  };
}

/** @param {string|null} headerValue @param {readonly PerformanceServerTiming[] | undefined} [entries] */
function parseServerTiming(headerValue, entries) {
  let procMs = 0;
  let hasProc = false;
  /** @param {string} name @param {number} dur */
  function add(name, dur) {
    if (!Number.isFinite(dur) || dur < 0) return;
    if (/^(cfSpeedEdge|cfSpeedWorker|gfet4t7|edge|worker|app|origin)$/i.test(name)) {
      procMs += dur;
      hasProc = true;
    }
  }
  if (Array.isArray(entries) && entries.length) {
    for (const item of entries) add(item.name, item.duration);
  } else if (headerValue) {
    for (const part of headerValue.split(',')) {
      const name = part.split(';')[0].trim();
      const match = /;\s*dur=([\d.]+)/i.exec(part);
      if (match) add(name, Number(match[1]));
    }
  }
  return hasProc ? Number(procMs.toFixed(1)) : null;
}

/** @param {string} url @param {string|null} [serverTimingHeader] @returns {TimingBreakdown} */
function extractResourceTiming(url, serverTimingHeader = null) {
  /** @type {TimingBreakdown} */
  const fallback = {
    dnsMs: null, tcpMs: null, tlsMs: null, ttfbMs: null,
    serverProcMs: parseServerTiming(serverTimingHeader), netEstMs: null,
    reused: null, protocol: '', timingVisible: false,
  };
  try {
    if (typeof performance?.getEntriesByName !== 'function') return fallback;
    const entries = performance.getEntriesByName(url, 'resource');
    if (!entries || !entries.length) return fallback;
    const entry = /** @type {PerformanceResourceTiming} */ (entries[entries.length - 1]);
    const protocol = entry.nextHopProtocol || '';
    const timingVisible = entry.responseStart > 0 && entry.requestStart > 0;
    const serverProcMs = parseServerTiming(serverTimingHeader, entry.serverTiming);
    if (!timingVisible) return { ...fallback, protocol, serverProcMs };
    const dnsMs = Math.max(0, entry.domainLookupEnd - entry.domainLookupStart);
    const tcpMs = Math.max(0, (entry.secureConnectionStart || entry.connectEnd) - entry.connectStart);
    const tlsMs = entry.secureConnectionStart > 0 ? Math.max(0, entry.connectEnd - entry.secureConnectionStart) : 0;
    const ttfbMs = Math.max(0, entry.responseStart - entry.requestStart);
    const reused = null;
    const netEstMs = serverProcMs !== null ? Math.max(0, ttfbMs - serverProcMs) : null;
    return {
      dnsMs: Number(dnsMs.toFixed(1)),
      tcpMs: Number(tcpMs.toFixed(1)),
      tlsMs: Number(tlsMs.toFixed(1)),
      ttfbMs: Number(ttfbMs.toFixed(1)),
      serverProcMs,
      netEstMs: netEstMs !== null ? Number(netEstMs.toFixed(1)) : null,
      reused,
      protocol,
      timingVisible: true,
    };
  } catch {
    return fallback;
  }
}

/**
 * Classify an HTTP/Fetch probe response into the strict 10-state taxonomy.
 * Never conflates opaque responses or challenge/geo-block pages with verified success.
 * @param {AiTargetDef} target
 * @param {{type?: string, status: number, ok: boolean, contentType?: string, cfMitigated?: string|null}} meta
 * @param {string} bodyText
 */
function classifyHttpProbe(target, meta, bodyText) {
  const ct = String(meta.contentType || '').toLowerCase();
  const body = String(bodyText || '');
  const lowerBody = body.toLowerCase();
  const status = meta.status;

  if (target.mode === 'no-cors' && meta.type === 'opaque') {
    return {
      code: 'opaque-reachable', state: '仅网络可达（跨域受限）', verified: false, reachable: true,
      severity: /** @type {const} */ ('warn'),
      detail: '浏览器 no-cors 仅确认收到响应包，无法读取 HTTP 状态码、重定向或验证码页。',
    };
  }
  if (status === 429) {
    return {
      code: 'rate-limited', state: '触发限流 (429)', verified: false, reachable: true,
      severity: /** @type {const} */ ('danger'), detail: '服务端返回 HTTP 429 请求过于频繁。',
    };
  }
  const looksGeoBlocked = (status === 403 || status === 451 || status === 400) &&
    /unsupported_country|country_region_territory|user location is not supported|not available in your country|region is not supported/i.test(body);
  if (looksGeoBlocked) {
    return {
      code: 'geo-blocked', state: '地区受限', verified: false, reachable: true,
      severity: /** @type {const} */ ('danger'), detail: '服务端明确拒绝当前出口所在国家/地区。',
    };
  }

  const looksChallenge = /challenge/i.test(String(meta.cfMitigated || '')) ||
    (ct.includes('html') && /just a moment|cf-chl|turnstile|captcha|attention required|sorry\/index/i.test(lowerBody));
  if (looksChallenge) return {
    code:'challenge',state:'出现验证页/拦截',verified:false,reachable:true,severity:/** @type {const} */ ('danger'),
    detail:'发现疑似验证页标记，需用浏览器手动确认。'
  };
  if (target.layer === 'api-gateway') {
    let payload;
    if (ct.includes('json')) {
      try { payload=JSON.parse(body); } catch { /* Unexpected content */ }
    }
    const error=payload?.error;
    const message=typeof error?.message==='string'?error.message:'';
    const open=target.expectAuthError==='openai';
    const auth=open
      ? status===401 && (error?.code==='invalid_api_key' || /missing bearer|didn.t provide an api key|authentication.*required|provide.*api key/i.test(message))
      : [400,401,403].includes(status) && (error?.status==='UNAUTHENTICATED' ||
          /unregistered callers|api key (?:not valid|is required)|use api key|missing.*api key/i.test(message));
    if(auth) return {code:'auth-required',state:'网关正常 · 需鉴权',verified:true,reachable:true,
      severity:/** @type {const} */ ('ok'),detail:'收到明确的匿名鉴权提示，未测试账户或模型。'};
    if(meta.ok && (open ? payload?.object==='list' && Array.isArray(payload.data) : Array.isArray(payload?.models))) {
      return {code:'cors-ok',state:'网关返回列表',verified:true,reachable:true,severity:/** @type {const} */ ('ok'),detail:'返回符合预期的列表。'};
    }
    return {code:meta.ok?'unexpected-content':'service-error',
      state:meta.ok?'返回内容异常':status===403?'HTTP 403 · 已到达，访问被拒':'HTTP '+status+' · 非预期响应',
      verified:false,reachable:true,severity:/** @type {const} */ ('danger'),detail:'未识别出预期鉴权或模型列表，原因待确认。'};
  }

  if (target.layer === 'edge-trace') {
    if (!meta.ok) {
      return {
        code: 'service-error', state: '服务异常 (HTTP ' + status + ')', verified: false, reachable: true,
        severity: /** @type {const} */ ('danger'), detail: '边缘 Trace 返回 HTTP ' + status + '。',
      };
    }
    const parsed = parseTraceBody(body);
    if (!parsed.ip) {
      return {
        code: 'unverifiable', state: '无法判断', verified: false, reachable: true,
        severity: /** @type {const} */ ('muted'), detail: '返回 200 但未解析出有效出口 IP。',
      };
    }
    return {
      code: 'cors-ok', state: 'HTTPS 响应正常', verified: true, reachable: true,
      severity: /** @type {const} */ ('ok'), detail: '边缘路由正常（仅代表到达 Cloudflare 边缘，不代表免验证码或账号可用）。',
      ip: parsed.ip, region: parsed.region, colo: parsed.colo, http: parsed.http, tls: parsed.tls,
    };
  }

  if (meta.ok) {
    return {
      code: 'cors-ok', state: 'HTTPS 响应正常', verified: true, reachable: true,
      severity: /** @type {const} */ ('ok'), detail: '收到有效 HTTPS 响应。',
    };
  }
  return {
    code: 'service-error', state: '服务异常 (HTTP ' + status + ')', verified: false, reachable: true,
    severity: /** @type {const} */ ('danger'), detail: '返回 HTTP ' + status + '。',
  };
}


/** @param {{bgDisturbed:boolean,egressDrifted:boolean,totalSamples:number,verifiedSamples:number,speedSamples?:number,incomplete?:boolean,short?:boolean}} input */
function assessConfidence(input) {
  const reasons=[];
  if(input.bgDisturbed) reasons.push('页面曾转入后台，计时可能失真');
  if(input.egressDrifted) reasons.push('同一地址族观测到不同出口');
  if(input.incomplete) reasons.push('出口证据不足');
  if(input.totalSamples && !input.verifiedSamples) reasons.push('没有符合预期的可读响应');
  if(input.speedSamples!==undefined && input.speedSamples<6) reasons.push('空载样本偏少');
  if(reasons.length) return {level:'低',tone:/** @type {const} */ ('danger'),reasons};
  if(input.short || input.verifiedSamples<48 || input.verifiedSamples<input.totalSamples*0.6)
    return {level:'中',tone:/** @type {const} */ ('warn'),reasons:['短时测量只反映当前状态，少量样本的 P95 易受单次慢响应影响']};
  return {level:'高',tone:/** @type {const} */ ('ok'),reasons:['前台采样且符合预期的可读响应充足，仅代表本轮探测']};
}

/** @param {string[]} https @param {string[]} udp @param {boolean} requested @param {boolean} complete */
function checkExits(https,udp,requested,complete) {
  const groups=[4,6].map(version=>{
    /** @param {string[]} values */
    const pick=values=>new Set(values.filter(validIP).map(normalizedIP).filter(ip=>ip.includes(':')===(version===6)));
    const h=pick(https), u=pick(udp);
    const all=new Set([...h,...u]);
    return {version,drift:all.size>1,missing:u.size>0 && !h.size,count:all.size};
  });
  const drift=groups.some(g=>g.drift);
  const unknown= !complete || !https.length || (requested && (!udp.length || groups.some(g=>g.missing)));
  const consistent=drift?false:unknown?null:true;
  const text=drift?'观察到不同出口 · '+groups.filter(g=>g.drift).map(g=>'IPv'+g.version).join(' / '):
    !complete?'HTTPS 出口证据不足':unknown?'UDP 缺少同地址族对照，无法比较':
    requested?'已读 HTTPS 与 UDP 同族样本一致':'已读 HTTPS 同族样本一致';
  return {consistent,text};
}

/** @param {AiSample[]} rows */
function targetVariation(rows) {
  const byTarget=[...new Set(rows.map(s=>s.targetId))].map(id=>{
    const values=rows.filter(s=>s.targetId===id && (s.verified||s.code==='opaque-reachable')).map(s=>s.ms);
    return values.length>1 ? meanJitter(values) : NaN;
  }).filter(Number.isFinite);
  return byTarget.length?Math.max(...byTarget):null;
}


/**
 * Produce transparent, rule-based diagnostic verdicts answering all 7 daily questions.
 * @param {{
 *   speed: SpeedRecord | null,
 *   ai: {
 *     httpErrors?:number,unreadable?:number,maxUnanswered?:number,quick?:boolean,verifiedOk: number, verifiedTotal: number, opaqueOk: number, opaqueTotal: number,
 *     timeouts: number, totalProbes: number, maxConsecFail: number,
 *     p50: number|null, p95: number|null, jitter: number|null,
 *     egressIps: string[], egressConsistent: boolean|null, region: string,
 *     families: Record<string, {verifiedOk:number, verifiedTotal:number, opaqueOk:number, opaqueTotal:number, failures:number, geoOrChallenge:number, p50:number|null}>,
 *     cf?:ReturnType<typeof cloudflareStats>|null,
 *     heartbeatOk: number, heartbeatTotal: number,
 *     ipStack: IpStackResult | null, webrtc: WebRtcResult | null, dns: DnsProbeResult | null,
 *     protocols: string[]
 *   } | null,
 *   bgDisturbed: boolean,
 *   dayDeltaText: string
 * }} ctx
 */
function evaluateDiagnosis(ctx) {
  const sp = ctx.speed;
  const ai = ctx.ai;
  const verifiedRate = ai && ai.verifiedTotal ? (ai.verifiedOk / ai.verifiedTotal) * 100 : null;
  const timeoutRate = ai && ai.totalProbes ? (ai.timeouts / ai.totalProbes) * 100 : 0;
  const idleP50=sp?.ping??null;
  const jitterVal=sp?.jitter??null;
  const bloatDelta=sp?.bufferbloat?.delta??null;
  const bloatGrade=sp?.bufferbloat?.grade??'—';
  const egressDrifted=sp?.route?.code==='changed-during-test' || ai?.egressConsistent===false ||
    Boolean(sp && validIP(sp.ip) && ai?.egressIps.some(ip=>ip.includes(':')===sp.ip?.includes(':') && !sameIP(ip,sp.ip)));
  const speedConsistent=Boolean(sp && sameIP(sp.ip,sp.endIdentity?.ip));
  const incomplete=Boolean((ai && ai.egressConsistent===null) || (sp && !speedConsistent));
  const confidence=assessConfidence({bgDisturbed:ctx.bgDisturbed,egressDrifted,incomplete,
    totalSamples:ai?.totalProbes??0,verifiedSamples:ai?.verifiedOk??0,speedSamples:sp?.idleCount,short:ai?.quick});
  const failed=ai && ((ai.maxUnanswered??ai.maxConsecFail)>=3 || timeoutRate>=10);
  const unreadable=ai?.unreadable??0;
  const rejects=ai?.httpErrors??0;
  const caution=ctx.bgDisturbed || (ai && (ai.maxConsecFail || ai.opaqueOk<ai.opaqueTotal || (verifiedRate!==null && verifiedRate<100)));
  const stabilityCard=ai ? {
    title:'本轮 AI 探测',status:failed?'不稳定':verifiedRate===null?'证据不足':rejects?'服务响应待核对':caution?'有异常':'可读目标均通过',
    tone:failed?'danger':caution || verifiedRate===null?'warn':'ok',
    sub:'收到响应 '+(ai.totalProbes-unreadable)+'/'+ai.totalProbes+' · 超时 '+ai.timeouts+(rejects?' · 非预期 HTTP 响应 '+rejects:'')
  } : {title:'空载响应',status:sp?fmt(sp.ping)+' ms':'待测',tone:'muted',sub:'P95 '+fmt(sp?.p95)+' ms · 相邻差 '+fmt(sp?.jitter)+' ms'};
  const cf=ai?.cf;
  const workCard=cf ? {
    title:'Cloudflare 稳定性',status:cf.ok+' / '+cf.total+' 次有效',
    tone:cf.ok===cf.total?'ok':cf.ok?'warn':'danger',
    sub:'P50 '+fmt(cf.p50)+' ms · 相邻差 '+fmt(cf.jitter)+' ms · 超时 '+cf.timeouts+' 次'
  } : {
    title:'周期请求',status:ai?.heartbeatTotal?ai.heartbeatOk+' / '+ai.heartbeatTotal+' 次符合预期':'未检测',
    tone:!ai?.heartbeatTotal?'muted':ai.heartbeatOk<ai.heartbeatTotal?'warn':'ok',
    sub:ai?.heartbeatTotal?'独立请求，无法验证长对话或流式输出':'深度模式按所选目标进行周期复测'
  };
  const voiceCard={
    title:'负载下的响应',status:bloatDelta===null?'样本不足':bloatGrade+' · +'+fmt(bloatDelta)+' ms',
    tone:bloatDelta===null?'muted':bloatDelta>=150?'danger':bloatDelta>=60?'warn':'ok',
    sub:bloatDelta===null?(sp?'上下行各需至少 3 个负载样本':'未做上下行测速，无法评估语音'):'满载延迟增加 '+fmt(bloatDelta)+' ms，未测真实通话'
  };
  const hints=[];
  if(ai?.dns?.matchesExitRegion===false) hints.push('DNS 地区不同');
  if(ai?.webrtc?.hostPrivateExposed) hints.push('可见局域网地址');
  if(ai?.ipStack?.v6Exposed || ai?.webrtc?.srflxV6.length) hints.push('检测到 IPv6');
  if(ai?.ipStack && ai.ipStack.v4Consistent===null) hints.push('IPv4 取样不足');
  if(ai?.dns && (!ai.dns.ok || ai.dns.matchesExitRegion===null)) hints.push('DNS 未核实');
  const privacyCard={title:'可读出口',status:egressDrifted?'同族出口有差异':incomplete?'证据不足':hints.length?'有待核对':'同族样本一致',
    tone:egressDrifted?'danger':incomplete||hints.length?'warn':'ok',
    sub:(hints.length?hints.join(' · ')+'。':'')+'仅限可读样本，不能排除泄露'};
  const causes=[];
  if(ctx.bgDisturbed) causes.push('切换到后台会影响计时，请在前台重测');
  if(egressDrifted) causes.push('同族出口存在差异，需核对分流或节点负载均衡');
  if(rejects) causes.push('已收到非预期响应，请核对服务返回，拒绝访问不能说明线路中断');
  if(unreadable) causes.push('超时、跨域限制或连接错误会导致收不到可用响应');
  if(ai?.opaqueTotal) causes.push('跨域页面未验证状态码、验证码及实际出口');
  if(bloatDelta!==null && bloatDelta>=60) causes.push('Bufferbloat 较高，建议暂停其他传输后复测');
  if(hints.length) causes.push(hints.join('、')+'，需结合客户端日志判断');
  if(!causes.length) causes.push('本次探测未提供更多异常线索');
  const actionAdvice=egressDrifted||failed||ctx.bgDisturbed?'先在同一线路前台复测。若同一目标反复异常，再对比备用线路，单次拒绝不代表节点有问题。':rejects?'先核实服务端限制或鉴权要求，勿仅凭 HTTP 拒绝更换节点。':'本次数据不足以建议换节点。';
  /** @param {string} key @param {string} label */
  const famText = (/** @type {string} */ key, /** @type {string} */ label) => {
    const f = ai?.families?.[key];
    if (!f || (f.verifiedTotal === 0 && f.opaqueTotal === 0)) return label + ' 未测';
    const parts = [];
    if (f.verifiedTotal > 0) parts.push('符合预期 ' + f.verifiedOk + '/' + f.verifiedTotal);
    if (f.opaqueTotal > 0) parts.push('跨域可达 ' + f.opaqueOk + '/' + f.opaqueTotal);
    if (f.geoOrChallenge > 0) parts.push('拦截/受限 ' + f.geoOrChallenge);
    return label + '（' + parts.join('，') + '）';
  };
  const aiLine = ai
    ? [famText('anthropic', 'Claude/Anthropic'), famText('openai', 'ChatGPT/OpenAI'), famText('google', 'Gemini/AI Studio')].join('；')
    : '本轮只测了网速。可在「测 AI 连接」中单独检测服务';

  const qa = [
    {q:'01 本轮表现',a:stabilityCard.status+' · '+stabilityCard.sub+(ai?' · 最长连续异常 '+ai.maxConsecFail+' 次':'')},
    { q: '02 较昨日/上次', a: ctx.dayDeltaText || '历史样本不足，积累多日记录后自动对比今日与昨日表现。' },
    { q: '03 分服务结果', a: aiLine + '。注：跨域受限项仅代表网络包可达，不能证明无验证码。' },
    { q: '04 出口与隐私', a: privacyCard.status + ' · ' + privacyCard.sub + '。' + (ai?.protocols?.length ? ' 观测协议：' + ai.protocols.join(' / ') + '。' : '') },
    {q:'05 周期复测与负载',a:workCard.title+' '+workCard.status+' · '+workCard.sub+' · '+voiceCard.sub},
    { q: '06 可能的原因', a: causes.join('；') + '。' },
    { q: '07 是否换节点', a: actionAdvice },
  ];

  const rulesHtml = [
    '只统计各目标自己的相邻有效响应耗时差，跨域页面单独计算。首轮和后续请求均可能复用连接。',
    '超时占比达到 10% 或同一目标连续至少 3 次未获得响应，提示本轮探测不稳定。HTTP 拒绝单独列出。',
    '上下行各至少 3 个负载样本后再评级。取较慢方向的中位数减空载中位数，分界为 10、30、60、150、300 ms。',
    '• 样本置信度（' + confidence.level + '）：' + confidence.reasons.join('；') + '。',
  ];

  return {
    summary:[ai?stabilityCard.status:'空载延迟 '+stabilityCard.status,cf?'Cloudflare '+workCard.status:ai?.heartbeatTotal?'周期复测 '+workCard.status:'',privacyCard.status==='同族样本一致'?'同类 IP 样本一致':privacyCard.status==='证据不足'?'出口样本不足':privacyCard.status==='有待核对'?'出口需核对':privacyCard.status].filter(Boolean).join(' · '),
    confidence,
    cards: [stabilityCard, workCard, voiceCard, privacyCard],
    qa,
    rules: rulesHtml,
  };
}


/** @param {AiCheckRecord[]} rows @param {boolean} [sameLine] */
function matchingAI(rows, sameLine=true) {
  const ref=rows[0];
  if(!ref?.scope || (sameLine && !ref.label)) return [];
  return rows.filter(x=>!x.bgDisturbed && x.scope===ref.scope && x.profile===ref.profile && (!sameLine || x.label===ref.label));
}
/** @param {SpeedRecord[]} rows @param {boolean} [sameLine] */
function matchingSpeed(rows,sameLine=true){
  const ref=rows[0];
  if(!ref?.scope || (sameLine && !ref.label))return [];
  return rows.filter(x=>!x.bgDisturbed && x.scope===ref.scope && x.mode===ref.mode && (!sameLine || (x.label===ref.label && x.colo===ref.colo)));
}
/** @param {SpeedRecord[]} speedRows @param {AiCheckRecord[]} aiRows */
function compareTodayVsYesterday(speedRows, aiRows) {
  if(aiRows[0]?.bgDisturbed || speedRows[0]?.bgDisturbed) return '本轮受后台干扰，已暂停趋势对比。';
  speedRows=matchingSpeed(speedRows);
  aiRows=matchingAI(aiRows);
  const now = new Date();
  const dayKey = (/** @type {Date} */ d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const todayStr = dayKey(now);
  const yest = new Date(now); yest.setDate(now.getDate()-1);
  const yestStr = dayKey(yest);

  const todaySpeed = speedRows.filter(r => Number.isFinite(Date.parse(r.date)) && dayKey(new Date(r.date)) === todayStr);
  const yestSpeed = speedRows.filter(r => Number.isFinite(Date.parse(r.date)) && dayKey(new Date(r.date)) === yestStr);
  const todayAi = aiRows.filter(r => Number.isFinite(Date.parse(r.isoDate)) && dayKey(new Date(r.isoDate)) === todayStr);
  const yestAi = aiRows.filter(r => Number.isFinite(Date.parse(r.isoDate)) && dayKey(new Date(r.isoDate)) === yestStr);

  const parts = [];
  if (todaySpeed.length && yestSpeed.length) {
    const tDown = percentile(todaySpeed.map(r => r.down).sort((a, b) => a - b), 50);
    const yDown = percentile(yestSpeed.map(r => r.down).sort((a, b) => a - b), 50);
    const tPing = percentile(todaySpeed.map(r => r.ping).sort((a, b) => a - b), 50);
    const yPing = percentile(yestSpeed.map(r => r.ping).sort((a, b) => a - b), 50);
    const dDown = tDown - yDown;
    const dPing = tPing - yPing;
    parts.push('较昨日中位下载 ' + (dDown >= 0 ? '+' : '') + dDown.toFixed(1) + ' Mbps，延迟 ' + (dPing >= 0 ? '+' : '') + dPing.toFixed(0) + ' ms');
  } else if (speedRows.length >= 2) {
    const dDown = speedRows[0].down - speedRows[1].down;
    const dPing = speedRows[0].ping - speedRows[1].ping;
    parts.push('较上次测速下载 ' + (dDown >= 0 ? '+' : '') + dDown.toFixed(1) + ' Mbps，延迟 ' + (dPing >= 0 ? '+' : '') + dPing.toFixed(0) + ' ms');
  }

  if (todayAi.length && yestAi.length && todayAi[0].verifiedRate!=='—') {
    const tP50 = todayAi.map(r => r.p50).filter(/** @returns {x is number} */ x => x !== null && Number.isFinite(x));
    const yP50 = yestAi.map(r => r.p50).filter(/** @returns {x is number} */ x => x !== null && Number.isFinite(x));
    if (todayAi[0].p50!==null && tP50.length && yP50.length) {
      const diff = percentile(tP50.sort((a, b) => a - b), 50) - percentile(yP50.sort((a, b) => a - b), 50);
      parts.push('目标中位耗时较昨日 ' + (diff >= 0 ? '+' : '') + diff.toFixed(0) + ' ms');
    }
  } else if (aiRows.length >= 2 && aiRows.slice(0,2).every(r=>Number.isFinite(parseFloat(r.verifiedRate)))) {
    parts.push('同线路可读目标通过率 '+aiRows[1].verifiedRate+' → '+aiRows[0].verifiedRate);
  }
  return parts.join(' · ') || '暂无同线路、同设置的可比记录。请填写相同线路备注后复测。';
}

/** @param {SpeedRecord[]} speedRows @param {AiCheckRecord[]} aiRows */
function buildNodeComparison(speedRows, aiRows) {
  /** @type {Map<string, {label:string, count:number, downs:number[], pings:number[], bloats:number[], aiRates:number[]}>} */
  const groups = new Map();
  /** @param {string} raw */
  const get = raw => {
    const label = (raw || '').trim() || '未备注线路';
    let g = groups.get(label);
    if (!g) { g = { label, count: 0, downs: [], pings: [], bloats: [], aiRates: [] }; groups.set(label, g); }
    return g;
  };
  for (const r of speedRows) {
    const g = get(r.label || '');
    g.count++;
    if (Number.isFinite(r.down)) g.downs.push(r.down);
    if (Number.isFinite(r.ping)) g.pings.push(r.ping);
    if (r.bufferbloat?.delta !== null && r.bufferbloat?.delta !== undefined && Number.isFinite(r.bufferbloat.delta)) {
      g.bloats.push(r.bufferbloat.delta);
    }
  }
  for (const a of aiRows) {
    const g = get(a.label || '');
    g.count++;
    const num = parseFloat(a.verifiedRate || '');
    if (Number.isFinite(num)) g.aiRates.push(num);
  }
  return Array.from(groups.values()).map(g => ({
    label: g.label,
    count: g.count,
    medianDown: g.downs.length ? percentile([...g.downs].sort((a, b) => a - b), 50) : null,
    medianPing: g.pings.length ? percentile([...g.pings].sort((a, b) => a - b), 50) : null,
    medianBloat: g.bloats.length ? percentile([...g.bloats].sort((a, b) => a - b), 50) : null,
    avgAiRate: g.aiRates.length ? g.aiRates.reduce((s, x) => s + x, 0) / g.aiRates.length : null,
  }));
}

/** @param {SpeedRecord[]} speedRows @param {AiCheckRecord[]} aiRows */
function buildTimeBuckets(speedRows, aiRows) {
  const defs = [
    { id: 'morning', label: '早间 06–12', min: 6, max: 12 },
    { id: 'afternoon', label: '午间 12–18', min: 12, max: 18 },
    { id: 'evening', label: '晚高峰 18–24', min: 18, max: 24 },
    { id: 'night', label: '凌晨 00–06', min: 0, max: 6 },
  ];
  return defs.map(def => {
    /** @type {number[]} */
    const pings = [];
    /** @type {number[]} */
    const rates = [];
    for (const r of speedRows) {
      const ts = Date.parse(r.date);
      if (!Number.isFinite(ts)) continue;
      const h = new Date(ts).getHours();
      if (h >= def.min && h < def.max && Number.isFinite(r.ping)) pings.push(r.ping);
    }
    for (const a of aiRows) {
      const ts = Date.parse(a.isoDate);
      if (!Number.isFinite(ts)) continue;
      const h = new Date(ts).getHours();
      const num = parseFloat(a.verifiedRate || '');
      if (h >= def.min && h < def.max && Number.isFinite(num)) rates.push(num);
    }
    return {
      label: def.label,
      count: pings.length + rates.length,
      medianPing: pings.length ? percentile([...pings].sort((a, b) => a - b), 50) : null,
      avgRate: rates.length ? rates.reduce((s, x) => s + x, 0) / rates.length : null,
    };
  });
}

/** @param {unknown} value */
function exportCell(value) {
  const text = String(value ?? '').replace(/[\t\r\n]/g, ' ');
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}

/** RFC 4180 + spreadsheet formula safe CSV cell. @param {unknown} value */
function csvCell(value) {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ');
  const safe = /^\s*[=+@-]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

/** @param {AiSample[]} rows */
function buildSanitizedCsv(rows) {
  const reference = rows.find(s => s.ip)?.ip;
  const header = ['阶段', '轮次', '目标', '探测层级', '状态代码', '结果', '耗时毫秒', '请求顺序', '协议', '出口地区', '与首个可读出口一致'];
  const lines = [header.map(csvCell).join(',')];
  for (const s of rows) {
    lines.push([
      s.phase,
      s.round,
      s.targetName,
      s.layer,
      s.code,
      s.state,
      s.ms,
      s.phase==='并发'?(s.cold?'首轮':'后续'):'—',
      s.timing?.protocol || s.http || '',
      s.region || '',
      s.ip && reference && s.ip.includes(':')===reference.includes(':') ? (sameIP(s.ip, reference) ? '是' : '否') : '未核实',
    ].map(csvCell).join(','));
  }
  return '\ufeff' + lines.join('\r\n');
}

/** @param {any} report */
function buildSanitizedMarkdown(report) {
  const lines = [
    '# 网络连接与 AI 诊断脱敏报告',
    '',
    '- **模式**：' + (report.profile || '自定义') + '（已省略原始 IP、内网地址、DNS IP、线路备注与精确时钟）',
    '- **样本置信度**：' + (report.diagnosis?.confidence?.level || '—'),
    '- **综合结论**：' + (report.diagnosis?.summary || '—'),
    '',
    '## 关键问答结论',
  ];
  for (const item of (report.diagnosis?.qa || [])) {
    lines.push('- **' + item.q + '**：' + item.a);
  }
  if (report.cloudflare) {
    const c=report.cloudflare;
    lines.push('', '## Cloudflare 稳定性', c.ok+'/'+c.total+' 次有效 · P50 '+fmt(c.p50)+' ms · P95 '+fmt(c.p95)+' ms · 超时 '+c.timeouts+' 次。此项独立计算，不计入 AI 通过率。');
  }
  if (report.targets?.length) {
    lines.push('', '## AI 服务探测明细', '', '| 服务 | 探测层级 | 状态 | 收到响应 | 符合预期或跨域可达 | P50 (ms) | P95 (ms) | Jitter (ms) | 首轮 (ms) | 最长连续失败 |', '|---|---|---|---|---|---:|---:|---:|---:|---:|');
    for (const t of report.targets) {
      lines.push('| ' + [t.name, t.layerLabel, t.headline, t.received===undefined?"—":t.received+"/"+t.total, t.ratio, t.p50, t.p95, t.jitter, t.cold, t.maxConsecFail].join(' | ') + ' |');
    }
  }
  lines.push('', '## 边界声明', '- 本报告由浏览器直测生成，不携带用户账号或 API Key。', '- 跨域受限目标（opaque）仅确认网络层收到响应，无法验证 HTTP 状态码、验证码或地区封禁。', '- HTTP 请求失败率与 STUN 未取址率不等同于底层网络丢包率；隐私探测失败不等于无泄露。');
  return lines.join('\n');
}

/** @param {any} report */
function buildSanitizedJson(report) {
  return JSON.stringify({
    schema: 'toolbox-network-report-v2',
    sanitized: true,
    profile: report.profile,
    cloudflare: report.cloudflare ?? null,
    bgDisturbed: report.bgDisturbed,
    confidence: report.diagnosis?.confidence,
    summary: report.diagnosis?.summary,
    cards: report.diagnosis?.cards,
    qa: report.diagnosis?.qa,
    speed: report.speed ? {
      mode: report.speed.mode,
      downMbps: Number(report.speed.down.toFixed(2)),
      upMbps: Number(report.speed.up.toFixed(2)),
      idleP50Ms: Number(report.speed.ping.toFixed(1)),
      idleP95Ms: report.speed.p95 !== undefined ? Number(report.speed.p95.toFixed(1)) : null,
      jitterMs: report.speed.jitter !== undefined ? Number(report.speed.jitter.toFixed(1)) : null,
      bufferbloat: report.speed.bufferbloat || null,
      protocol: report.speed.protocol || '',
      region: report.speed.region || '未知',
      colo: report.speed.colo || '未知',
    } : null,
    egress: {
      consistent: report.egressConsistent,
      distinctCount: report.egressCount,
      region: report.region,
      protocols: report.protocols,
    },
    privacy: report.privacySanitized || null,
    targets: report.targets || [],
  }, null, 2);
}

/** @param {number | undefined | null} n */
const fmt = n => n !== undefined && n !== null && Number.isFinite(n) ? n.toFixed(n >= 100 ? 0 : 1) : '—';

const DiagCore = Object.freeze({
  validIP, normalizedIP, sameIP, isPrivateIP, formatDisplayIP, countryName,
  percentile, meanJitter, summarizeLatencies, maxConsecutiveFailures, gradeBufferbloat,
  parseTraceBody, parseServerTiming, extractResourceTiming, classifyHttpProbe,
  checkExits, targetVariation, matchingAI, assessConfidence, evaluateDiagnosis, compareTodayVsYesterday,
  buildNodeComparison, buildTimeBuckets, exportCell, csvCell,
  buildSanitizedCsv, buildSanitizedMarkdown, buildSanitizedJson, AI_TARGETS,
});
(/** @type {Record<string, unknown>} */ (globalThis)).__networkDiag = DiagCore;

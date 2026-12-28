import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadDiagCore() {
  const source = fs.readFileSync('public/assets/network.js', 'utf8');
  const nodes = new Map();
  const element = () => ({
    value: '', checked: false, textContent: '', style: {}, classList: { toggle() {} },
    children: [], setAttribute() {}, replaceChildren() { this.children = []; this.textContent = ''; },
    append(...c) { this.children.push(...c); }, addEventListener() {}, remove() {}, select() {}, focus() {},
  });
  const doc = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    createElement: element, body: element(),
  };
  doc.getElementById('mode').value = 'quick';
  const store = new Map();
  const ctx = vm.createContext({
    window: { addEventListener() {} },
    document: doc,
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    fetch: async () => new Response(''),
    performance, crypto, TextDecoder, Uint8Array, AbortController,
    DOMException, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(source, ctx);
  return ctx.__networkDiag;
}

const diag = loadDiagCore();

test('分位数 P50/P90/P95、Jitter、冷热连接与最长连续失败计算准确', () => {
  const sorted = [100, 120, 130, 140, 150, 160, 170, 180, 200, 500];
  assert.equal(diag.percentile(sorted, 50), 155);
  assert.equal(Math.round(diag.percentile(sorted, 90)), 230);
  assert.equal(Math.round(diag.percentile(sorted, 95)), 365);
  assert.equal(diag.meanJitter([100, 120, 110, 150]), (20 + 10 + 40) / 3);

  const summary = diag.summarizeLatencies([900, 200, 220, 210, 230], 900);
  assert.equal(summary.coldMs, 900);
  assert.equal(summary.warmP50, 215);
  assert.equal(summary.max, 900);
  assert.equal(summary.count, 5);

  const streak = diag.maxConsecutiveFailures([false, true, true, false, true, true, true, false], Boolean);
  assert.equal(streak, 3);
});

test('Bufferbloat 分级符合 A+ ~ F 阈值并拒绝在缺样本时虚报等级', () => {
  assert.equal(diag.gradeBufferbloat(100, 105).grade, 'A+');
  assert.equal(diag.gradeBufferbloat(100, 120).grade, 'A');
  assert.equal(diag.gradeBufferbloat(100, 145).grade, 'B');
  assert.equal(diag.gradeBufferbloat(100, 210).grade, 'C');
  assert.equal(diag.gradeBufferbloat(100, 320).grade, 'D');
  assert.equal(diag.gradeBufferbloat(100, 480).grade, 'F');
  assert.equal(diag.gradeBufferbloat(100, null).grade, '—');
});

test('Server-Timing 与 Trace 解析可提取服务端耗时与协议版本', () => {
  const st = 'cfSpeedEdge;dur=5, cfSpeedWorker;dur=19, cfL4;desc="?rtt=1163"';
  assert.equal(diag.parseServerTiming(st), 24);
  assert.equal(diag.parseServerTiming('gfet4t7; dur=41.5'), 41.5);
  assert.equal(diag.parseServerTiming(null), null);

  const tr = diag.parseTraceBody('ip=198.51.100.24\nloc=FI\ncolo=HEL\nhttp=http/2\ntls=TLSv1.3\n');
  assert.deepEqual({ ...tr }, { ip: '198.51.100.24', region: 'FI', colo: 'HEL', http: 'http/2', tls: 'TLSv1.3', sni: '' });
  assert.equal(diag.parseTraceBody('ip=999.0.0.1\nloc=XX\n').ip, '');
});

test('AI 探测 10 态分类严格区分应用网关、地区受限、验证拦截、限流与跨域受限 opaque', () => {
  const byId = id => diag.AI_TARGETS.find(t => t.id === id);

  // OpenAI API real 401 auth required => verified gateway healthy
  const oai401 = diag.classifyHttpProbe(
    byId('openai-api'),
    { status: 401, ok: false, contentType: 'application/json' },
    '{"error":{"message":"Missing bearer authentication in header","type":"invalid_request_error"}}',
  );
  assert.equal(oai401.code, 'auth-required');
  assert.equal(oai401.verified, true);
  assert.equal(oai401.severity, 'ok');

  // OpenAI API geo-blocked 403
  const oaiGeo = diag.classifyHttpProbe(
    byId('openai-api'),
    { status: 403, ok: false, contentType: 'application/json' },
    '{"error":{"code":"unsupported_country_region_territory"}}',
  );
  assert.equal(oaiGeo.code, 'geo-blocked');
  assert.equal(oaiGeo.verified, false);
  assert.equal(oaiGeo.severity, 'danger');

  // Cloudflare WAF challenge HTML 403
  const chal = diag.classifyHttpProbe(
    byId('claude-web'),
    { status: 403, ok: false, contentType: 'text/html', cfMitigated: 'challenge' },
    '<html><title>Just a moment...</title></html>',
  );
  assert.equal(chal.code, 'challenge');
  assert.equal(chal.verified, false);
  assert.equal(chal.severity, 'danger');

  // Rate limit 429
  const rl = diag.classifyHttpProbe(byId('openai-api'), { status: 429, ok: false, contentType: 'application/json' }, '{}');
  assert.equal(rl.code, 'rate-limited');
  assert.equal(rl.verified, false);

  // Gemini API real 403 PERMISSION_DENIED => verified gateway healthy
  const gem403 = diag.classifyHttpProbe(
    byId('gemini-api'),
    { status: 403, ok: false, contentType: 'application/json; charset=UTF-8' },
    '{"error":{"code":403,"message":"Method does not allow unregistered callers. Please use API key.","status":"PERMISSION_DENIED"}}',
  );
  assert.equal(gem403.code, 'auth-required');
  assert.equal(gem403.verified, true);

  // Gemini API geo-blocked
  const gemGeo = diag.classifyHttpProbe(
    byId('gemini-api'),
    { status: 400, ok: false, contentType: 'application/json' },
    '{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}',
  );
  assert.equal(gemGeo.code, 'geo-blocked');
  assert.equal(gemGeo.verified, false);

  // Gemini Web & AI Studio opaque MUST NOT be marked verified or ok
  for (const id of ['gemini-web', 'aistudio-web']) {
    const opq = diag.classifyHttpProbe(byId(id), { type: 'opaque', status: 0, ok: false }, '');
    assert.equal(opq.code, 'opaque-reachable');
    assert.equal(opq.verified, false);
    assert.equal(opq.reachable, true);
    assert.equal(opq.severity, 'warn');
  }

  // Claude trace 200 valid vs malformed
  const okTrace = diag.classifyHttpProbe(byId('claude-web'), { status: 200, ok: true, contentType: 'text/plain' }, 'ip=192.0.2.10\nloc=FI\ncolo=HEL\nhttp=http/2\ntls=TLSv1.3\n');
  assert.equal(okTrace.code, 'cors-ok');
  assert.equal(okTrace.verified, true);
  assert.equal(okTrace.ip, '192.0.2.10');

  const badTrace = diag.classifyHttpProbe(byId('claude-web'), { status: 200, ok: true, contentType: 'text/plain' }, 'hello world');
  assert.equal(badTrace.code, 'unverifiable');
  assert.equal(badTrace.verified, false);
});

test('后台切屏与出口漂移会降低样本置信度，综合结论可解释并回答 7 项日常问题', () => {
  const lowBg = diag.assessConfidence({ bgDisturbed: true, egressDrifted: false, totalSamples: 96, verifiedSamples: 72 });
  assert.equal(lowBg.level, '低');
  const lowDrift = diag.assessConfidence({ bgDisturbed: false, egressDrifted: true, totalSamples: 96, verifiedSamples: 72 });
  assert.equal(lowDrift.level, '低');
  const high = diag.assessConfidence({ bgDisturbed: false, egressDrifted: false, totalSamples: 96, verifiedSamples: 72 });
  assert.equal(high.level, '高');

  // Unstable + Bufferbloat F + DNS mismatch + IPv6 exposure
  const badVerdict = diag.evaluateDiagnosis({
    speed: {
      id: '1', date: new Date().toISOString(), down: 50, up: 2, ping: 260, p95: 720, jitter: 95,
      bufferbloat: { downLoadedP50: 420, upLoadedP50: 680, downBloat: 160, upBloat: 420, delta: 420, grade: 'F', label: '严重膨胀', tone: 'danger' },
      ip: '192.0.2.1', region: 'FI', colo: 'HEL', endIdentity: { ip: '192.0.2.1', region: 'FI', colo: 'HEL', date: new Date().toISOString() },
    },
    ai: {
      verifiedOk: 50, verifiedTotal: 72, opaqueOk: 24, opaqueTotal: 24, timeouts: 12, totalProbes: 96, maxConsecFail: 3,
      p50: 280, p95: 1500, jitter: 140, coldP50: 2400, warmP50: 260,
      egressIps: ['192.0.2.1'], egressConsistent: true, region: '芬兰 (FI)',
      families: {
        anthropic: { verifiedOk: 20, verifiedTotal: 24, opaqueOk: 0, opaqueTotal: 0, failures: 4, geoOrChallenge: 0, p50: 250 },
        openai: { verifiedOk: 20, verifiedTotal: 36, opaqueOk: 0, opaqueTotal: 0, failures: 16, geoOrChallenge: 2, p50: 320 },
        google: { verifiedOk: 10, verifiedTotal: 12, opaqueOk: 24, opaqueTotal: 24, failures: 2, geoOrChallenge: 0, p50: 300 },
      },
      heartbeatOk: 4, heartbeatTotal: 6,
      ipStack: { ipv4: [], ipv6: [], v4Consistent: true, v6Exposed: true, v6Ips: ['2001:db8::9'] },
      webrtc: { rounds: 2, googleOk: 2, cfOk: 2, srflxV4: ['192.0.2.1'], srflxV6: [], hostMdnsCount: 0, hostPrivateExposed: true, relayCount: 0, states: [], samples: [] },
      dns: { tested: true, ok: true, dnsGeo: 'China - Chinanet', ednsGeo: 'China', hasEdns: true, matchesExitRegion: false, ms: 300, detail: 'dns diff' },
      protocols: ['h2'],
    },
    bgDisturbed: false,
    dayDeltaText: '较昨日中位下载 -12.0 Mbps',
  });
  assert.equal(badVerdict.qa.length, 7);
  assert.equal(badVerdict.cards[0].status, '不稳定');
  assert.equal(badVerdict.cards[2].status, 'F · +420 ms');
  assert.match(badVerdict.qa[5].a, /Bufferbloat|DNS|IPv6|冷连接/);
  assert.match(badVerdict.qa[6].a, /对比备用线路/);
});

test('私网 IP 识别、屏幕遮罩、节点对比、时段聚合与脱敏 CSV/MD/JSON 安全防护', () => {
  assert.equal(diag.isPrivateIP('192.168.1.5'), true);
  assert.equal(diag.isPrivateIP('10.0.0.1'), true);
  assert.equal(diag.isPrivateIP('172.16.5.1'), true);
  assert.equal(diag.isPrivateIP('fe80::1'), true);
  assert.equal(diag.isPrivateIP('198.51.100.5'), false);

  assert.equal(diag.formatDisplayIP('198.51.100.5', true), '198.•••.•••.5');
  assert.equal(diag.formatDisplayIP('198.51.100.5', false), '198.51.100.5');
  assert.match(diag.formatDisplayIP('2001:db8::1', true), /IPv6 已遮罩/);

  // Formula injection protection & RFC 4180 quoting in CSV
  assert.equal(diag.csvCell('=HYPERLINK("bad")'), '"\'=HYPERLINK(""bad"")"');
  const csv = diag.buildSanitizedCsv([
    { phase: '并发', round: 1, targetId: 'claude-web', targetName: '=Claude,Web', family: 'anthropic', layer: 'edge-trace', code: 'cors-ok', state: 'HTTPS 响应正常', verified: true, reachable: true, severity: 'ok', ms: 210, cold: true, ip: '198.51.100.5', region: 'FI', http: 'http/2' },
  ]);
  assert.doesNotMatch(csv, /198\.51\.100\.5/);
  assert.match(csv, /"'=Claude,Web"/);

  const md = diag.buildSanitizedMarkdown({
    profile: '快速 6 轮',
    diagnosis: { summary: '良好', confidence: { level: '中' }, qa: [{ q: '01 今日稳定度', a: '良好' }] },
    targets: [{ name: 'OpenAI API', layerLabel: '应用网关', headline: '网关正常 · 需鉴权', ratio: '6/6', p50: '240', p95: '310', jitter: '18', cold: '420', maxConsecFail: 0 }],
  });
  assert.match(md, /OpenAI API/);
  assert.match(md, /不含|省略原始 IP/);

  const json = JSON.parse(diag.buildSanitizedJson({
    profile: '快速 6 轮', bgDisturbed: false,
    diagnosis: { summary: '良好', confidence: { level: '高' }, cards: [], qa: [] },
    speed: { mode: 'light', down: 88.2, up: 25.1, ping: 190, p95: 240, jitter: 12, region: 'FI', colo: 'HEL' },
    egressConsistent: true, egressCount: 1, region: '芬兰 (FI)', protocols: ['h2'], targets: [],
  }));
  assert.equal(json.schema, 'toolbox-network-report-v2');
  assert.equal(json.sanitized, true);

  // Node comparison & time buckets
  const today = new Date().toISOString();
  const nodes = diag.buildNodeComparison(
    [{ id: '1', date: today, label: '芬兰家宽', down: 100, up: 20, ping: 180, bufferbloat: { delta: 15 } }],
    [{ isoDate: today, date: today, label: '芬兰家宽', verifiedRate: '100%', rate: '100%', p50: 210 }],
  );
  assert.equal(nodes[0].label, '芬兰家宽');
  assert.equal(nodes[0].medianDown, 100);
  assert.equal(nodes[0].avgAiRate, 100);

  const buckets = diag.buildTimeBuckets(
    [{ id: '1', date: '2026-12-25T20:00:00', down: 80, up: 20, ping: 210 }],
    [{ isoDate: '2026-12-25T20:10:00', date: '2026-12-25 20:10:00', verifiedRate: '98%', rate: '98%' }],
  );
  const evening = buckets.find(b => b.label.includes('晚高峰'));
  assert.equal(evening.count, 2);
  assert.equal(evening.medianPing, 210);
});

test('未知 HTML、维护页、策略拒绝和错误结构不能冒充已验证的网关', () => {
  for (const t of diag.AI_TARGETS.filter(t=>t.layer==='api-gateway')) {
    const probe=(status,body,contentType='text/html')=>diag.classifyHttpProbe(t,{status,ok:status===200,contentType},body);
    assert.equal(probe(200,'<html>Captcha</html>').verified,false);
    assert.equal(probe(200,'{}','application/json').verified,false);
    assert.equal(probe(503,'<html>Maintenance</html>').code,'service-error');
    assert.equal(probe(403,'{"error":{"status":"PERMISSION_DENIED","message":"Blocked by policy"}}','application/json').verified,false);
    assert.equal(probe(401,'not valid bearer authentication','application/json').verified,false);
  }
});
test('缺少证据时不推断长对话、通话或出口状态',()=>{
 const ai={families:{},verifiedOk:0, verifiedTotal:36,opaqueOk:0, opaqueTotal:12, totalProbes:48, timeouts:48, maxConsecFail:6,egressIps:[],egressConsistent:null};
 const verdict=()=>diag.evaluateDiagnosis({ai,speed:null,bgDisturbed:false,dayDeltaText:''});
 assert.equal(verdict().confidence.level,'低');
 assert.doesNotMatch(verdict().confidence.reasons.join(''),/出口一致/);
 Object.assign(ai,{verifiedTotal:0,opaqueOk:6,opaqueTotal:6,totalProbes:6,timeouts:0,maxConsecFail:0,p50:80,p95:82,jitter:0});
 assert.doesNotMatch(JSON.stringify(verdict()),/适合长时间工作|适合实时语音|控制良好|无需更换/);
});
test('HTTPS 与 UDP 只能按地址族比较，不能把双栈直接报成分流',()=>{
 const v4='192.0.2.4',v6='2001:db8::1';
 assert.equal(diag.checkExits([v4,v4],[v6],true,true).consistent,null);
 assert.equal(diag.checkExits([v4,v4],[],true,true).consistent,null);
 assert.equal(diag.checkExits([v4,v6],[v4,'2001:db8:0::1'],true,true).consistent,true);
 assert.equal(diag.checkExits([v4],[v4,'192.0.2.6'],true,true).consistent,false);
 assert.equal(diag.checkExits([v4,v4],[],false,false).consistent,null);
});
test('独立目标波动与跨线路历史隔离',()=>{
 const rows=Array.from({length:6},()=>[{targetId:'a',ms:100,verified:true},{targetId:'b',ms:500,verified:true}]).flat();
 assert.equal(diag.targetVariation(rows),0);
 const d=new Date();d.setDate(d.getDate()-1);
 const r={isoDate:new Date().toISOString(),label:'a',profile:'快',scope:'v3|abc',p50:100,verifiedRate:'100%'};
 const prev={...r,isoDate:d.toISOString(),p50:500};
 for(const diff of [{label:'b'},{scope:'old'},{profile:'慢'},{bgDisturbed:true},{scope:undefined}])
   assert.doesNotMatch(diag.compareTodayVsYesterday([],[r,{...prev,...diff}]),/-400|100%/);
 assert.match(diag.compareTodayVsYesterday([],[r,prev]),/-400/);
});

test('网关拒绝和超时独立计数，403 不应触发网络断流或换线路结论',()=>{
 const ai={families:{},verifiedOk:30,verifiedTotal:36,opaqueOk:12,opaqueTotal:12,totalProbes:48,timeouts:0,
   maxConsecFail:6,maxUnanswered:0,httpErrors:6,unreadable:0,egressIps:['192.0.2.1'],egressConsistent:true};
 const result=diag.evaluateDiagnosis({ai,speed:null,bgDisturbed:false,dayDeltaText:''});
 assert.equal(result.cards[0].status,'服务响应待核对');
 assert.match(result.cards[0].sub,/48\/48/);
 assert.doesNotMatch(result.qa[6].a,/对比备用/);
});

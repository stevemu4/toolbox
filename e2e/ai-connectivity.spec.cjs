const { test, expect } = require('@playwright/test');
const { readFile, mkdir } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const historyKey = 'toolbox-ai-checks-v1';
const csp = require('../edgeone.json').headers.find(h=>h.source==='/network/*').headers[0].value;
const ip = '192.0.2.24';
const shots = 'test-results/views';

function mockNetworkRoutes(page, opts = {}) {
  const calls = [];
  let anthropicTimedOut = false;
  return {
    calls,
    async attach() {
      await page.route('**/network/', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
      });
      await page.route('https://**/*', async route => {
        const req = route.request();
        const u = new URL(req.url());
        calls.push({ host: u.hostname, path: u.pathname, query: u.search, method: req.method(), headers: req.headers() });
        const cors = { 'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*' };

        if (u.hostname === 'cdn.npmmirror.com') {
          const range = req.headers().range || 'bytes=0-0';
          const size = 1 + Number(range.split('-')[1]);
          return route.fulfill({
            status: 206,
            headers: { ...cors, 'Content-Length': String(size) },
            body: Buffer.alloc(size),
          });
        }
        if (u.hostname === 'speed.cloudflare.com') {
          const cfHeaders = {
            ...cors,
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Expose-Headers': 'cf-meta-upload-bytes, server-timing',
            'Server-Timing': 'cfSpeedEdge;dur=4, cfSpeedWorker;dur=12',
          };
          if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cfHeaders });
          if (u.pathname === '/cdn-cgi/trace') {
            const exitIp = opts.driftEnd && calls.filter(c => c.host === 'speed.cloudflare.com' && c.path === '/cdn-cgi/trace').length > 1
              ? '198.51.100.99' : ip;
            return route.fulfill({ headers: cfHeaders, body: 'ip=' + exitIp + '\nloc=FI\ncolo=HEL\nhttp=http/2\ntls=TLSv1.3\n' });
          }
          const bytes = Number(u.searchParams.get('bytes') || 0);
          if (u.pathname === '/__up') return route.fulfill({ headers: { ...cfHeaders, 'cf-meta-upload-bytes': String(bytes) }, body: '' });
          return route.fulfill({ headers: cfHeaders, body: Buffer.alloc(bytes) });
        }

        // OpenAI API real CORS gateway
        if (u.hostname === 'api.openai.com' && u.pathname.startsWith('/v1/models')) {
          if (opts.openaiGeoBlock) {
            return route.fulfill({
              status: 403,
              headers: { ...cors, 'Content-Type': 'application/json' },
              body: JSON.stringify({ error: { code: 'unsupported_country_region_territory', message: 'Country not supported' } }),
            });
          }
          return route.fulfill({
            status: 401,
            headers: { ...cors, 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: { message: 'Missing bearer authentication in header', type: 'invalid_request_error' } }),
          });
        }

        // Gemini API real dynamic CORS gateway
        if (u.hostname === 'generativelanguage.googleapis.com') {
          return route.fulfill({
            status: 403,
            headers: { 'Access-Control-Allow-Origin': req.headers().origin || '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: { code: 403, message: 'Method does not allow unregistered callers. Please use API key.', status: 'PERMISSION_DENIED' } }),
          });
        }

        // Opaque web probes (Gemini Web & AI Studio)
        if (u.hostname === 'gemini.google.com' || u.hostname === 'aistudio.google.com') {
          return route.fulfill({ status: 204 });
        }

        // Cloudflare Trace endpoints (Claude, Anthropic API, ChatGPT, OpenAI API trace, Codex Auth, 1.1.1.1)
        if (u.pathname.includes('/cdn-cgi/trace')) {
          if (opts.claudeChallenge && u.hostname === 'claude.ai') {
            return route.fulfill({
              status: 403,
              headers: { ...cors, 'Content-Type': 'text/html', 'cf-mitigated': 'challenge' },
              body: '<html><title>Just a moment...</title></html>',
            });
          }
          if (opts.timeoutAnthropicOnce && u.hostname === 'api.anthropic.com' && !anthropicTimedOut) {
            anthropicTimedOut = true;
            await new Promise(resolve => setTimeout(resolve, 6500));
            return route.abort().catch(() => {});
          }
          return route.fulfill({
            headers: { ...cors, 'Content-Type': 'text/plain' },
            body: 'ip=' + ip + '\nloc=FI\ncolo=HEL\nhttp=http/2\ntls=TLSv1.3\n',
          });
        }

        // Multi-source IPv4/IPv6
        if (u.hostname === 'ipv4.icanhazip.com' || u.hostname === 'v4.ident.me') {
          return route.fulfill({ headers: { ...cors, 'Content-Type': 'text/plain' }, body: ip + '\n' });
        }
        if (u.hostname === 'ipv6.icanhazip.com' || u.hostname === 'v6.ident.me') {
          return route.abort();
        }

        // DNS / EDNS probe
        if (u.hostname === 'edns.ip-api.com' || u.hostname.endsWith('.edns.ip-api.com')) {
          return route.fulfill({
            headers: { ...cors, 'Content-Type': 'application/json' },
            body: JSON.stringify({ dns: { geo: 'China - Chinanet', ip: '198.51.100.10' }, edns: { geo: 'China - Chinanet', ip: '198.51.100.0' } }),
          });
        }

        return route.abort();
      });
    },
  };
}

test('AI 检测与三项隐私增强默认关闭，活动锁覆盖全量控件，支持中止与重试', async ({ page }) => {
  let count = 0;
  await page.route('https://**/*', async route => {
    count++;
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.abort().catch(() => {});
  });
  await page.goto('/network/#ai');
  expect(count).toBe(0);
  await expect(page.locator('#ai-ipstack')).not.toBeChecked();
  await expect(page.locator('#ai-udp')).not.toBeChecked();
  await expect(page.locator('#ai-dns')).not.toBeChecked();

  await page.click('#ai-run');
  await expect(page.locator('#start')).toBeDisabled();
  await expect(page.locator('#mode')).toBeDisabled();
  await expect(page.locator('#target')).toBeDisabled();
  await expect(page.locator('#cn-save')).toBeDisabled();
  await expect(page.locator('#suite-quick')).toBeDisabled();
  await expect(page.locator('#ai-stop')).toBeVisible();

  await page.click('#ai-stop');
  await expect(page.locator('#ai-status')).toContainText('已停止');
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#mode')).toBeEnabled();
  await expect(page.locator('#ai-csv')).toBeHidden();
  await expect(page.locator('#ai-run')).toBeEnabled();
  expect(await page.evaluate(k => localStorage.getItem(k), historyKey)).toBeNull();
});

test('8 大 AI 服务分层诊断、超时、跨协议差异、多源/DNS/WebRTC 隐私探测、脱敏导出与离线版', async ({ page }) => {
  await mkdir(shots, { recursive: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timeout(fn,
      [350, 450, 750, 1000, 4500].includes(delay) ? 1 : delay, ...args);
    window.RTCPeerConnection = class {
      constructor(config) { this.server = config.iceServers[0].urls; }
      close() { this.closed = true; }
      createDataChannel() {}
      async createOffer() { return {}; }
      async setLocalDescription() {
        this.onicecandidate({ candidate: { type: 'host', protocol: 'udp', address: '10.0.0.1' } });
        this.onicecandidate({
          candidate: {
            type: 'srflx', protocol: 'udp',
            address: this.server.includes('google') ? '192.0.2.24' : '192.0.2.9',
          },
        });
        this.onicecandidate({ candidate: null });
      }
    };
  });

  const router = mockNetworkRoutes(page, { timeoutAnthropicOnce: true });
  await router.attach();

  await page.goto('/network/#ai');
  await page.click('#tune');
  await page.fill('#label', 'private-note');
  if(await page.locator('#preferences').isHidden())await page.click('#tune');
  await page.locator('#ai-custom summary').click();
  for(const item of await page.locator('#ai-target-picks input').all())await item.check();
  await page.selectOption('#ai-profile', 'quick');
  await page.locator('#privacy-tests summary').click();
  await page.check('#ai-ipstack');
  await page.check('#ai-udp');
  await page.check('#ai-dns');
  await page.click('#ai-run');

  await expect(page.locator('#ai-status')).toContainText('检测完成 · 符合预期 96.7%', { timeout: 20000 });
  await expect(page.locator('#ai-status')).toContainText('跨域受限可达 12/12');
  await expect(page.locator('#ai-route')).toContainText('观察到不同出口');
  await expect(page.locator('#ai-stun')).toContainText('4/4');
  await expect(page.locator('#ai-cards')).toContainText('网关正常 · 需鉴权');
  await expect(page.locator('#ai-cards')).toContainText('仅网络可达 · 跨域受限');
  await expect(page.locator('#ai-cards')).toContainText('超时 1');
  await expect(page.locator('#ai-egress-body')).toContainText('auth.openai.com');
  await expect(page.locator('#ai-privacy-grid')).toContainText('多源 IPv4 一致');
  await expect(page.locator('#ai-privacy-grid')).toContainText('未观测到 IPv6 连通');
  await expect(page.locator('#ai-privacy-grid')).toContainText('明文局域网私有 IP');
  await expect(page.locator('#ai-privacy-grid')).toContainText('DNS 地区与海外出口不同');
  await page.click('#ai-more summary');
  await expect(page.locator('#ai-chart svg')).toBeVisible();
  await page.focus('#ai-chart');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#round-info strong')).toHaveText(/第 2 轮/);
  await page.click('#check-route summary');
  for(const id of ['#ai-ipstack','#ai-dns','#ai-udp'])await expect(page.locator(id)).not.toBeChecked();
  await expect(page.locator('#verdict-panel')).toBeVisible();
  await expect(page.locator('#verdict-answers')).toContainText('07 是否换节点');

  // Verify zero credentials leaked across all requests
  expect(router.calls.filter(c=>c.path.endsWith('/models')).every(c=>!c.query)).toBe(true);
  expect(router.calls.every(c => !c.headers.cookie && !c.headers.authorization && !c.headers.referer)).toBe(true);

  // Privacy mask toggle hides IP on screen
  await expect(page.locator('#privacy-mask')).toBeChecked();
  await expect(page.locator('#ai-egress-body')).toContainText('192.•••.•••.24');
  await expect(page.locator('#ai-egress-body')).not.toContainText('192.0.2.24');
  await page.uncheck('#privacy-mask');

  await expect(page.locator('#ai-egress-body')).toContainText('192.0.2.24');
  await page.click('#report-download summary');
  // Verify sanitized CSV, Markdown, and JSON exports omit raw IP, LAN IP, DNS IP, and private note
  for (const [btnId, ext] of [['#ai-csv', 'csv'], ['#ai-md', 'md'], ['#ai-json', 'json']]) {
    const dl = page.waitForEvent('download');
    await page.click(btnId);
    const content = await readFile(await (await dl).path(), 'utf8');
    expect(content).not.toMatch(/192\.0\.2|198\.51\.100|private-note|10\.0\.0\.1/);
    if (ext === 'json') {
      const parsed = JSON.parse(content);
      expect(parsed.sanitized).toBe(true);
      expect(parsed.targets).toHaveLength(8);
    }
  }

  // Persistence in localStorage without raw IP
  const saved = await page.evaluate(k => localStorage.getItem(k), historyKey);
  expect(saved).toContain('private-note');
  expect(saved).not.toContain('192.0.2.');
  await page.reload();
  await page.click('#library > summary');
  await page.click('#ai-log summary');
  await expect(page.locator('#ai-history')).toContainText('96.7%');

  // Clear AI history

  await page.click('#ai-clear');
  await expect(page.locator('#ai-log')).toBeHidden();
  await page.click('#restore-ai');
  await expect(page.locator('#ai-history')).toContainText('96.7%');

  // Standalone offline HTML verification
  await page.goto(pathToFileURL(path.resolve('utilities/connection-speed/index.html')).href + '#ai');
  if(await page.locator('#preferences').isHidden())await page.click('#tune');
  await page.locator('#ai-custom summary').click();
  for(const item of await page.locator('#ai-target-picks input').all())await item.check();
  await page.selectOption('#ai-profile', 'quick');
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('100%', { timeout: 15000 });
  await expect(page.locator('#ai-stun')).toHaveText('未选 UDP');
  expect(errors).toEqual([]);
});

test('一键快速体检串联双线测速、Bufferbloat、默认三项目标与综合结论，三端视口零溢出并生成预览图', async ({ page }) => {
  await mkdir(shots, { recursive: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timeout(fn,
      [350, 450, 750, 1000].includes(delay) ? 1 : delay, ...args);
  });
  const router = mockNetworkRoutes(page);
  await router.attach();

  await page.goto('/network/#ai');
  await page.click('[data-task=suite]');
  await page.click('#tune');
  // Use node preset chip
  await page.fill('#label','芬兰家宽');
  await page.click('#node-preset-add');
  await page.fill('#label','');
  await page.locator('#node-presets button', { hasText: '芬兰家宽' }).click();
  await expect(page.locator('#label')).toHaveValue('芬兰家宽');

  await page.click('#suite-quick');
  await expect(page.locator('#suite-status')).toContainText('已完成', { timeout: 25000 });
  await page.click('#measurement > summary');
  await expect(page.locator('#cf-advanced')).toBeVisible();
  await expect(page.locator('#cf-bloat')).toHaveText(/^(?:[A-F]\+? · \+\d+ ms（.+）|— · 样本不足)$/);
  await expect(page.locator('#verdict-panel')).toBeVisible();
  await page.click('#library > summary');
  await page.click('#trend-section > summary');
  await expect(page.locator('#trend-panel')).toBeVisible();
  await expect(page.locator('#node-compare-body')).toContainText('芬兰家宽');

  for (const [width, height, name] of [[1440, 900, 'desktop-1440'], [390, 844, 'iphone-390'], [320, 670, 'narrow-320']]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollW).toBeLessThanOrEqual(width);
    await page.screenshot({ fullPage: true, animations: 'disabled', path: path.join(shots, 'network-v2-' + name + '.png') });
  }
  expect(errors).toEqual([]);
});

test('异常场景：地区受限、验证页拦截与测试中出口漂移均被识别并提示先复核', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timeout(fn,
      [350, 450, 750, 1000].includes(delay) ? 1 : delay, ...args);
  });
  const router = mockNetworkRoutes(page, { openaiGeoBlock: true, claudeChallenge: true, driftEnd: true });
  await router.attach();

  await page.goto('/network/#ai');
  if(await page.locator('#preferences').isHidden())await page.click('#tune');
  await page.locator('#ai-custom summary').click();
  for(const item of await page.locator('#ai-target-picks input').all())await item.check();
  await page.selectOption('#ai-profile', 'quick');
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('检测完成', { timeout: 15000 });
  await expect(page.locator('#ai-cards')).toContainText('地区受限');
  await expect(page.locator('#ai-cards')).toContainText('出现验证页/拦截');
  await expect(page.locator('#ai-route')).toContainText('观察到不同出口');
  await expect(page.locator('#verdict-confidence')).toContainText('低');
  await expect(page.locator('#verdict-answers')).toContainText('对比备用线路');
  expect(errors).toEqual([]);
});

test('同线路同条件历史、报告与页面一致，旧响应率不迁移成通过率',async({page})=>{
  const router=mockNetworkRoutes(page);await router.attach();
  await page.goto('/network/#ai');
  await expect(page.locator('#ai-target-picks input:checked')).toHaveCount(3);
  await page.click('#tune');
  await page.fill('#label','Line A');
  const result=await page.evaluate(async key=>{
    sleep=async()=>{};
    const old={label:'Line A',date:'2026/12/01',detail:'旧记录',rate:'100%'};
    localStorage.setItem(key,JSON.stringify([old]));
    loadAiHistory();
    const legacy=aiHistory[0].verifiedRate;
    const run=async()=>{resetBgWatch();await runAiDiagnostics(new AbortController().signal,{profile:'quick'})};
    await run();
    const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);
    const item={...aiHistory[0],isoDate:yesterday.toISOString(),p50:999};
    item.services=item.services.map(s=>({...s,ms:999}));
    const different={...item,label:'Line B',p50:1111,services:item.services.map(s=>({...s,ms:1111}))};
    localStorage.setItem(key,JSON.stringify([different,item,old]));
    await run();
    return {legacy,html:document.querySelector('#verdict-answers').children[1].lastChild.textContent,
      md:buildSanitizedMarkdown(lastAiReportObj),json:JSON.parse(buildSanitizedJson(lastAiReportObj)),
      trend:document.querySelector('#service-trend').textContent};
  },historyKey);
  expect(result.legacy).toBe('—');
  expect(result.html).toContain('较昨日');
  expect(result.md).toContain(result.html);
  expect(result.json.qa[1].a).toBe(result.html);
  expect(result.trend).toContain('2 次');
  expect(result.trend).not.toContain('3 次');
  expect(result.md).not.toContain('Line A');
});

test('网关 403 不记作超时，双栈错位不判一致，独立 AI 测试不复用旧测速',async({page})=>{
  await page.route('https://**/*',r=>r.abort());
  await page.goto('/network/#ai');
  const res=await page.evaluate(async()=>{
    selectedTargetIds=new Set(['claude-web','gemini-api']);
    sleep=async()=>{};
    latestRecord={ping:13,down:20,up:10};
    document.querySelector('#ai-udp').checked=true;
    runWebRtcProbe=async()=>({srflxV4:[],srflxV6:['2001:db8::1'],googleOk:2,cfOk:2,rounds:2,hostPrivateExposed:false,samples:[]});
    const queries=[];
    window.fetch=async u=>{
      const url=new URL(u);
      if(url.pathname.endsWith('/models')){
        queries.push(url.search);
        return new Response('{"error":{"status":"PERMISSION_DENIED","message":"Permission denied on the service."}}',{status:403,headers:{'Content-Type':'application/json'}});
      }
      return new Response('ip=192.0.2.24\nloc=FI\ncolo=HEL\nhttp=h2\n');
    };
    resetBgWatch();
    await runAiDiagnostics(new AbortController().signal,{profile:'quick'});
    return {queries,report:JSON.parse(buildSanitizedJson(lastAiReportObj)),route:document.querySelector('#ai-route').textContent};
  });
  expect(res.queries).toEqual(Array(6).fill(''));
  expect(res.report.egress.consistent).toBeNull();
  expect(res.route).toContain('无法比较');
  expect(res.report.speed).toBeNull();
  expect(res.report.targets[1]).toMatchObject({received:6,unexpected:6,timeout:0});
  expect(res.report.cards[0].status).toBe('服务响应待核对');
});

async function reducedTest(page){
  const router=mockNetworkRoutes(page);
  await router.attach();
  await page.goto('/network/#ai');
  await page.evaluate(()=>{sleep=async signal=>signal.throwIfAborted();});
  return router.calls;
}
const countHost=(calls,host)=>calls.filter(x=>x.host===host).length;

test('快测每个 Anthropic 目标 3 次，独立 Cloudflare 数据，重复检测可取消和确认',async({page})=>{
  const calls=await reducedTest(page);
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('检测完成');
  expect(countHost(calls,'claude.ai')).toBe(3);
  expect(countHost(calls,'api.anthropic.com')).toBe(3);
  expect(countHost(calls,'gemini.google.com')).toBe(6);
  expect(countHost(calls,'speed.cloudflare.com')).toBe(8);
  await expect(page.locator('#ai-total')).toContainText('12/12');
  await expect(page.locator('#cf-samples')).toContainText('6/6');
  const snapshot=await page.evaluate(()=>({record:aiHistory[0],json:JSON.parse(buildSanitizedJson(lastAiReportObj)),
    md:buildSanitizedMarkdown(lastAiReportObj),progress:document.querySelector('#ai-progress').position}));
  expect(snapshot.record.services.map(x=>x.n)).toEqual([3,3,6]);
  expect(snapshot.json.cloudflare.total).toBe(6);
  expect(snapshot.json.targets).toHaveLength(3);
  expect(snapshot.md).toContain('Cloudflare 稳定性');
  expect(snapshot.progress).toBe(1);
  const old=calls.length;
  await page.click('a[data-task=speed]');
  await page.click('a[data-task=ai]');
  await expect(page.locator('#brief-claude-web')).toContainText('3/3');
  await page.click('#choose');
  await page.locator('#ai-target-picks [value=gemini-web]').uncheck();
  await expect(page.locator('#verdict-title')).toContainText('上次检测');
  await expect(page.locator('#brief-claude-web')).toContainText('待检测');
  await page.locator('#ai-target-picks [value=gemini-web]').check();
  await page.click('#pref-done');
  await expect(page.locator('#brief-claude-web')).toContainText('3/3');
  expect(calls.length).toBe(old);
  for(const id of ['#suite-quick','#suite-deep','#ai-run']){
    await page.click(id==='#ai-run'?'[data-task=ai]':'[data-task=suite]');
    if(id==='#suite-deep'){await page.click('#tune');await page.selectOption('#ai-profile','deep');}
    if(id==='#ai-run'){await page.click('#tune');await page.selectOption('#ai-profile','quick');}
    await page.click(id);
    await expect(page.locator('#claude-reminder')).toBeVisible();
    await page.getByText('稍后再测',{exact:true}).click();
    await expect(page.locator('#claude-reminder')).toBeHidden();
    expect(calls.length).toBe(old);
  }
  await page.click('#ai-run');
  await page.getByText('仍要检测',{exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>aiHistory.length)).toBe(2);
  await expect(page.locator('#ai-cooldown')).toBeVisible();
  expect(countHost(calls,'claude.ai')).toBe(6);
  expect(countHost(calls,'api.anthropic.com')).toBe(6);
});
test('深度检测每个 Anthropic 目标 6+2 次，周期采样移至 Cloudflare，其余目标次数不变',async({page})=>{
  const calls=await reducedTest(page);
  await page.click('#tune');
  await page.click('#ai-custom summary');
  for(const cb of await page.locator('#ai-target-picks input').all())await cb.check();
  await page.selectOption('#ai-profile','deep');
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('检测完成',{timeout:15000});
  expect(countHost(calls,'claude.ai')).toBe(8);
  expect(countHost(calls,'api.anthropic.com')).toBe(8);
  expect(countHost(calls,'gemini.google.com')).toBe(14);
  expect(countHost(calls,'generativelanguage.googleapis.com')).toBe(20);
  expect(countHost(calls,'api.openai.com')).toBe(21);
  expect(countHost(calls,'speed.cloudflare.com')).toBe(20);
  const stats=await page.evaluate(()=>({
    rows:lastAiRows.filter(x=>x.family==='anthropic').map(s=>s.phase),
    total:latestAiSummary.totalProbes, cf:lastAiReportObj.cloudflare.total,
    progress:document.querySelector('#ai-progress').position
  }));
  expect(stats.rows.filter(x=>x==='串行')).toHaveLength(4);
  expect(stats.rows).not.toContain('周期复测');
  expect(stats.total).toBe(84);
  expect(stats.cf).toBe(18);
  expect(stats.progress).toBe(1);
});
test('同源跨页和刷新保留提醒，普通测速与非 Claude 检测不受限，满五分钟不自动发起请求',async({page,context})=>{
  const other=await context.newPage();
  const second=await reducedTest(other);
  const calls=await reducedTest(page);
  await page.click('[data-task=suite]');
  await page.click('#suite-quick');
  await expect(page.locator('#suite-status')).toContainText('已完成',{timeout:15000});
  expect(countHost(calls,'claude.ai')).toBe(3);
  await expect(other.locator('#ai-cooldown')).toBeVisible();
  await other.reload();
  await expect(other.locator('#ai-cooldown')).toBeVisible();
  await other.click('[data-task=suite]');await other.click('#tune');await other.selectOption('#ai-profile','deep');
  await other.click('#suite-deep');
  await expect(other.locator('dialog')).toBeVisible();
  await other.keyboard.press('Escape');
  expect(second).toHaveLength(0);
  await other.click('[data-task=speed]');await other.click('#tune');await other.selectOption('#mode','light');
  await other.click('#start');
  await expect(other.locator('#status')).toContainText('测速完成');
  await other.click('[data-task=ai]');await other.click('#tune');await other.selectOption('#ai-profile','quick');
  await other.click('#ai-custom summary');
  for(const id of ['claude-web','anthropic-api'])await other.uncheck('input[value="'+id+'"]');
  await other.evaluate(()=>{sleep=async signal=>signal.throwIfAborted();});
  await other.click('#ai-run');
  await expect(other.locator('#ai-status')).toContainText('检测完成');
  expect(countHost(second,'claude.ai')+countHost(second,'api.anthropic.com')).toBe(0);
  await page.click('[data-task=ai]');
  const before=calls.length;
  await page.evaluate(()=>{const t=lastClaudeRequest();Date.now=()=>t+299999;refreshClaudeReminder();});
  await expect(page.locator('#ai-cooldown')).toContainText('0:01');
  await page.evaluate(()=>{const t=lastClaudeRequest();Date.now=()=>t+300000;refreshClaudeReminder();});
  await expect(page.locator('#ai-cooldown')).toBeHidden();
  expect(calls.length).toBe(before);
  await page.click('#ai-run');
  await expect(page.locator('#ai-cooldown')).toBeVisible();
  expect(countHost(calls,'claude.ai')).toBe(6);
});
test('主动中止后已发出的请求仍触发提醒，其他目标照常使用',async({page})=>{
  const router=mockNetworkRoutes(page);await router.attach();
  await page.goto('/network/#ai');
  await page.click('#ai-run');
  await expect.poll(()=>countHost(router.calls,'claude.ai')).toBeGreaterThan(0);
  await page.click('#ai-stop');
  await expect(page.locator('#ai-cooldown')).toBeVisible();
  const total=router.calls.length;
  await page.click('#ai-run');
  await expect(page.locator('#claude-reminder')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(router.calls.length).toBe(total);
  expect(await page.evaluate(()=>aiHistory.length)).toBe(0);
});

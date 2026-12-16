// All speed requests are fulfilled from fixtures, including in the standalone file.
const { test } = require('@playwright/test');
const { strict: assert } = require('node:assert');
const { mkdir } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const key = 'vpn-speed-history-v1';
const shots = 'test-results/views';

test('测速双标签稳定比较、脱敏分享和离线单文件', async ({ context: ctx, baseURL: origin }) => {
  await mkdir(shots, { recursive: true });
  const errors = [];
  ctx.on('page', p => p.on('pageerror', err => errors.push(err.message)));
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async value => { window.copyBuffer = value; },
    } });
    window.phases = [];
    window.addEventListener('DOMContentLoaded', () => {
      const label = document.getElementById('chart-label');
      new MutationObserver(() => window.phases.push(label.textContent))
        .observe(label, { childList: true });
    });
  });
  let requests = 0;
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.origin === origin) return route.continue();
    if (url.origin === 'https://speed.cloudflare.com') {
      requests++;
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
        'Access-Control-Expose-Headers': 'cf-meta-upload-bytes', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const bytes = Number(url.searchParams.get('bytes'));
      if (url.pathname === '/cdn-cgi/trace') return route.fulfill({ headers, body: 'ip=192.0.2.5\nloc=JP\ncolo=NRT\n' });
      if (url.pathname === '/__down') return route.fulfill({ headers, body: Buffer.alloc(bytes) });
      if (url.pathname === '/__up') return route.fulfill({ headers: { ...headers, 'cf-meta-upload-bytes': String(bytes) }, body: '' });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  const a = await ctx.newPage(), b = await ctx.newPage();
  await a.goto(origin + '/network/');
  const rows = ['C', 'B', 'A'].map((label, index) => ({
    date: '2026-01-02T03:04:05.000Z', label: label + '-secret', down: [100, 60, 10][index],
    up: 14, ping: 38, mode: 'light', colo: 'NRT', ip: '192.0.2.5', region: 'JP',
    endIdentity: { ip: index === 2 ? '192.0.2.6' : '192.0.2.5', colo: 'NRT' },
  }));
  await a.evaluate(([k, data]) => localStorage.setItem(k, JSON.stringify(data)), [key, rows]);
  await a.reload();
  await b.goto(origin + '/network/');
  await a.selectOption('#reference', { index: 2 });
  const compare = () => a.locator('#comparison-result').innerText();
  assert.match(await compare(), /\+90 Mbps/);
  const run = async p => {
    await p.selectOption('#mode', 'light');
    await p.click('#start');
    await p.getByText('测速完成，已保存到本机').waitFor({ timeout: 18000 });
    const phases = await p.evaluate(() => window.phases.join('/'));
    assert.match(phases, /下载.*上传.*上传阶段已完成/);
  };
  await run(b);
  await a.waitForFunction(() => document.getElementById('reference').options.length === 4);
  assert.match(await compare(), /\+90 Mbps/);
  await run(a);
  assert.match(await compare(), /\+90 Mbps/);
  assert.match(await a.locator('#comparison-note').innerText(), /参照记录测试中出口改变/);
  await a.click('#copy');
  const text = await a.evaluate(() => window.copyBuffer);
  assert.equal(text.split('\n').length, 3);
  assert.doesNotMatch(text, /secret|192\.0|2026/);
  await a.click('#full-export summary');
  await a.click('#copy-all');
  assert.equal((await a.evaluate(() => window.copyBuffer)).split('\n').length, 6);
  await a.click('#full-export summary');
  await a.click('#copy');
  for (const width of [1440, 390, 320]) {
    await a.setViewportSize({ width, height: 900 });
    assert.equal(await a.evaluate(() => document.documentElement.scrollWidth), width);
    await a.screenshot({ fullPage: true, path: path.join(shots, 'network-comparison-' + width + '.png') });
  }
  await a.click('#recent-pair');
  assert.deepEqual(await a.evaluate(() => ['reference', 'candidate'].map(id => document.getElementById(id).selectedIndex)), [1, 0]);
  const old = requests;
  await a.goto(pathToFileURL(path.resolve('utilities/connection-speed/index.html')).href);
  assert.equal(requests, old);
  assert.equal(await a.locator('#share-row').isVisible(), false);
  await run(a);
  await a.click('#copy');
  assert.equal((await a.evaluate(() => window.copyBuffer)).split('\n').length, 2);
  assert.deepEqual(errors, []);
});

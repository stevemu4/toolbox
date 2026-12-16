// Run from the repository root with playwright-core available and CHROMIUM set.
// Every document, API and asset request is intercepted. No server or cloud access.
const { chromium } = require('playwright-core');
const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const assert = require('node:assert/strict');

async function run(browser) {
  const { makeAnalytics, dayKey } = await import('../../server/analytics.mjs');
  const time = Date.parse('2026-12-10T12:00:00Z');
  const api = makeAnalytics({
    async list({ prefix }) {
      if (prefix !== 'events/' + dayKey(time) + '/') return { blobs: [] };
      return { blobs: ['pageview', 'instagram_parse_success', 'instagram_download_ready']
        .map(type => ({ key: prefix + 'fixture/' + type + '/instagram/1' })) };
    },
    async get(key) {
      if (key.includes('download_ready')) throw Error('missing');
      return { photos: 3 };
    },
  }, { now: () => time, adminHash: createHash('sha256').update('local').digest('hex') });
  const errors = [];
  let response = 200;
  const page = await browser.newPage({ acceptDownloads: true });
  const origin = 'http://127.0.0.1:8765';
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/analytics/report') {
      if (response !== 200) return route.fulfill({ status: response, json: {} });
      const res = await api(new Request(url, { headers: req.headers() }));
      return route.fulfill({ status: res.status, json: await res.json() });
    }
    const asset = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    return route.fulfill({ path: 'public' + asset });
  });
  const $ = sel => page.locator(sel);
  await page.goto(origin + '/stats/');
  await $('#password').fill('local');
  await $('#password').press('Enter');
  await $('#dashboard').waitFor();
  assert.equal(await $('#ig-photosReady').innerText(), '未知');
  assert.match(await $('#coverage').innerText(), /1 \/ 1.*0 \/ 1/);
  assert.match(await $('#instagram-outcomes').innerText(), /找到照片 3 张/);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await $('html').evaluate(el => el.scrollWidth <= innerWidth));
    const dx = await $('#instagram-daily').evaluate(el => {
      const first = el.querySelector('td');
      const x = first.getBoundingClientRect().x;
      el.closest('.table-wrap').scrollLeft = 500;
      return first.getBoundingClientRect().x - x;
    });
    assert.ok(Math.abs(dx) < 1);
    if (process.env.SHOTS) await page.screenshot({path: process.env.SHOTS + '/stats-' + width + '.png',fullPage:true});
  }
  for (response of [429, 503]) {
    await $('#days').selectOption('30');
    await page.waitForFunction(() => document.getElementById('days').value === '7');
    assert.match(await $('#status').innerText(), /2026-12-04 至 2026-12-10/);
    const started = page.waitForEvent('download');
    await $('#export').click();
    const download = await started;
    const rows = (await readFile(await download.path(), 'utf8')).split('\r\n');
    assert.equal(rows.length, 8);
    assert.match(download.suggestedFilename(), /2026-12-04-2026-12-10/);
    assert.match(rows.at(-1), /未知,0,0,3,部分数据,准备照片数,/);
  }
  response = 200;
  await $('#days').selectOption('30');
  await $('#daily tr').nth(29).waitFor();
  assert.equal(await $('#days').inputValue(), '30');
  response = 401;
  await $('#refresh').click();
  await $('#login-panel').waitFor();
  assert.ok(await $('#export').isDisabled());
  assert.equal(await $('#daily tr').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS stats: widths, sticky dates, coverage, 429/503 CSV, 30 days, 401');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ['--disable-dev-shm-usage'] });
  try { await run(browser); } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });

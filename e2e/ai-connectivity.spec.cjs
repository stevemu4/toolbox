const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const historyKey = 'toolbox-ai-checks-v1';
const csp = require('../edgeone.json').headers[0].headers[0].value;
const ip = '192.0.2.24';

test('AI 检测为主动操作，隔离测速，支持中止与重试', async ({page}) => {
  let count = 0;
  await page.route('https://**/*', async route => {
    count++;
    await new Promise(resolve=>setTimeout(resolve,300));
    await route.abort().catch(()=>{});
  });
  await page.goto('/network/');
  expect(count).toBe(0);
  await expect(page.locator('#ai-udp')).not.toBeChecked();
  await page.click('#ai-run');
  await expect(page.locator('#start')).toBeDisabled();
  await expect(page.locator('#cn-save')).toBeDisabled();
  await page.click('#ai-stop');
  await expect(page.locator('#ai-status')).toContainText('已停止');
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#ai-csv')).toBeHidden();
  await expect(page.locator('#ai-run')).toBeEnabled();
  expect(await page.evaluate(k=>localStorage.getItem(k),historyKey)).toBeNull();
});

test('浏览器响应、超时、跨协议差异、本地记录和 CSV 保护', async ({page},info) => {
  const calls = [];
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timeout(fn,
      [500,1300,3000].includes(delay) ? 1 : delay, ...args);
    window.RTCPeerConnection = class {
      constructor(config) {this.server=config.iceServers[0].urls}
      close(){this.closed=true}
      createDataChannel(){}
      async createOffer(){return {}}
      async setLocalDescription(){
        this.onicecandidate({candidate:{type:'host',protocol:'udp',address:'10.0.0.1'}});
        this.onicecandidate({candidate:{type:'srflx',protocol:'udp',
          address:this.server.includes('google')?'192.0.2.24':'192.0.2.9'}});
      }
    };
  });
  await page.route('**/network/',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,headers:{...response.headers(),'content-security-policy':csp}});
  });
  let first = true;
  await page.route('https://**/*', async route=>{
    const req=route.request(), u=new URL(req.url());
    calls.push({host:u.hostname,method:req.method(),headers:req.headers()});
    if (u.hostname==='gemini.google.com') return route.fulfill({status:204});
    if (u.hostname==='api.anthropic.com' && first) {
      first=false;
      await new Promise(resolve=>setTimeout(resolve,4500));
      return route.abort().catch(()=>{});
    }
    await route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},body:'ip='+ip+'\nloc=FI\ncolo=HEL\n'});
  });
  await page.goto('/network/');
  await page.fill('#label','private-note');
  await page.check('#ai-udp');
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toHaveText('检测完成 · 并发响应率 97.2%',{timeout:15000});
  await expect(page.locator('#ai-route')).toHaveText('观察到不同出口');
  await expect(page.locator('#ai-stun')).toContainText('8/8');
  await expect(page.locator('#ai-total')).toContainText('串行 9/9');
  await expect(page.locator('#ai-cards')).toContainText('超时 1');
  expect(calls).toHaveLength(53);
  expect(calls.filter(c=>c.host==='gemini.google.com'&&c.method==='HEAD')).toHaveLength(18);
  expect(calls.every(c=>!c.headers.cookie&&!c.headers.authorization&&!c.headers.referer)).toBe(true);
  const download=page.waitForEvent('download');
  await page.click('#ai-csv');
  const csv=await readFile(await (await download).path(),'utf8');
  expect(csv.trim().split('\n')).toHaveLength(62);
  expect(csv).not.toMatch(/192\.0|private-note|10\.0/);
  const saved=await page.evaluate(k=>localStorage.getItem(k),historyKey);
  expect(saved).toContain('private-note');
  expect(saved).not.toContain('192.0.');
  await page.reload();
  await page.click('#ai-log summary');
  await expect(page.locator('#ai-history')).toContainText('97.2%');
  await page.setViewportSize({width:320,height:670});
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('100%');
  await expect(page.locator('#ai-route')).toContainText('HTTPS 出口一致');
  await expect(page.locator('#ai-delta')).toContainText('97.2%');
  expect(await page.evaluate(()=>document.body.scrollWidth)).toBe(320);
  page.once('dialog',d=>d.accept());
  await page.click('#ai-clear');
  await expect(page.locator('#ai-log')).toBeHidden();
  await page.goto(pathToFileURL(path.resolve('utilities/connection-speed/index.html')).href+'#ai');
  await page.click('#ai-run');
  await expect(page.locator('#ai-status')).toContainText('100%');
  await expect(page.locator('#ai-stun')).toHaveText('未选 UDP');
  expect(errors).toEqual([]);
});

// Static assets and API requests are served entirely from test fixtures. Run with NODE_PATH=<path containing playwright-core> CHROMIUM=<path> node tests/browser/photos.cjs
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {mkdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {execFileSync} = require('node:child_process');
const out = process.env.PHOTO_QA || join(tmpdir(), 'toolbox-photos');
const local = 'http://127.0.0.1:' + (process.env.PORT || 8963);
const link = code => 'https://www.instagram.com/p/'+code+'/';
const img = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
mkdirSync(out,{recursive:true});
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage({acceptDownloads:true,reducedMotion:'reduce'});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    const images = [];
    let read = [], fail = '', blocked = false, expired = false;
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== local) return route.abort();
      if (blocked && url.pathname === '/assets/instagram.js') return route.abort();
      if (url.pathname.startsWith('/api/analytics/')) return route.fulfill({json:{ok:true}});
      if (url.pathname !== '/api/instagram') {
        const path = url.pathname === '/instagram/' ? '/instagram/index.html' : url.pathname;
        if (!/^\/(assets|instagram)\/[\w.-]+$/.test(path) && path !== '/favicon.svg') return route.abort();
        return route.fulfill({path:join(__dirname, '../../public', path)});
      }
      if (req.method() === 'GET' && req.resourceType()==='fetch') {
        const name = new URL(url.searchParams.get('image')).pathname;
        images.push(name);
        if (name==='/second.png' && images.filter(item=>item===name).length===1) {
          return route.fulfill({status:502,json:{error:'本次图片传输中断'}});
        }
      }
      if (req.method() === 'GET' && expired && req.resourceType()==='fetch') {
        return route.fulfill({status:410,json:{code:'IMAGE_EXPIRED',error:'地址失效，请重新读取'}});
      }
      if (req.method() === 'GET') return route.fulfill({contentType:'image/png',body:img});
      const code = req.postDataJSON().url.split('/')[4];
      read.push(code);
      if (code==='Busy' && !read.slice(0,-1).includes('Busy')) {
        return route.fulfill({status:503,json:{code:'BUSY',retryAfter:1,stopBatch:true}});
      }
      if (code==='Trip') {
        const photos = ['first','second','third'].map((name,i)=>({index:[1,3,4][i],width:1,height:1,url:'https://mock.cdninstagram.com/'+name+'.png'}));
        return route.fulfill({json:{code, photos, skippedVideos:1}});
      }
      if (fail === code) return route.fulfill({status:503,json:{error:'本次读取失败'}});
      return route.fulfill({json:{code, photos:[{index:1,width:1,height:1,url:'https://mock.cdninstagram.com/'+code+'.png?v='+read.length}]}});
    });
    const parse = async (...codes) => {
      await page.fill('#links',codes.map(link).join('\n'));
      await page.click('#parse');
      await page.waitForSelector('#parse:enabled');
    };
    await page.goto(local+'/instagram/');
    await parse('A','B');
    await parse('A');
    assert.equal(await page.textContent('#summary'),'共 1 张 · 已选 1 张');
    await page.locator('.photo-card input').uncheck();
    await parse('A');
    fail = 'A';
    await parse('A');
    assert.equal(await page.textContent('#summary'),'共 1 张 · 已选 0 张');
    await page.getByText('上次的选择已保留',{exact:false}).waitFor();
    await page.getByRole('button',{name:'下载这张 · A 第 1 张照片'}).waitFor();
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:900});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      await page.screenshot({path:join(out,'refresh-'+width+'.png'),fullPage:true});
    }
    fail = 'B';
    await parse('A','B','C');
    await page.locator('.photo-card input').first().check();
    await page.locator('.photo-card input').last().uncheck();
    expired = true;
    await page.click('#download');
    await page.getByText('照片地址已失效',{exact:false}).waitFor();
    assert.match(await page.textContent('#download-status'),/A 第 1 张/);
    const before = read.length;
    expired = false;
    await page.getByRole('button',{name:'重新读取这条 · A'}).click();
    await page.waitForSelector('#parse:enabled');
    assert.deepEqual(read.slice(before),['A']);
    assert.equal(await page.textContent('#summary'),'共 2 张 · 已选 1 张');
    const next = page.waitForEvent('download');
    await page.click('#download');
    const file = await (await next).path();
    assert.equal(execFileSync('unzip',['-Z1',file],{encoding:'utf8'}).trim(),'A/01.png');
    await parse('Busy');
    assert.deepEqual(read.slice(-2),['Busy','Busy']);
    assert.equal(await page.textContent('#summary'),'共 1 张 · 已选 1 张');
    await parse('Trip');
    images.length = 0;
    await page.click('#download');
    await page.waitForSelector('#save-partial:enabled:not([hidden])');
    assert.match(await page.textContent('#download-status'),/Trip 第 3 张.*未尝试 1 张/);
    assert.deepEqual(images,['/first.png','/second.png']);
    for (const width of [320,390,1440]) {
      await page.setViewportSize({width,height:900});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:join(out,'partial-'+width+'.png'),fullPage:true});
    }
    for (const [selector, expected] of [['#save-partial','Trip/01.png'],['#download','Trip/03.png\nTrip/04.png']]) {
      const waiting = page.waitForEvent('download');
      await page.click(selector);
      const path = await (await waiting).path();
      execFileSync('unzip',['-t',path]);
      assert.equal(execFileSync('unzip',['-Z1',path],{encoding:'utf8'}).trim(),expected);
    }
    assert.deepEqual(images,['/first.png','/second.png','/second.png','/third.png']);
    blocked = true;
    await page.reload();
    assert.equal(await page.locator('#parse').isDisabled(),true);
    await page.fill('#links', link('DEMO'));
    await page.locator('#link-form').evaluate(form => form.requestSubmit());
    await page.waitForLoadState('load');
    assert(!page.url().includes('DEMO'));
    assert.deepEqual(errors,[]);
    console.log('Photo browser checks passed',out);
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});

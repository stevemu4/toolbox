const {test,expect}=require('@playwright/test');
const article='https://mp.weixin.qq.com/s/Demo';
const photo='https://www.instagram.com/p/ABC/';

test.beforeEach(async({page,baseURL})=>{
  page.on('pageerror',err=>expect.soft(err.message).toBe(''));
  await page.route('**/*',r=>new URL(r.request().url()).origin===baseURL ? r.continue() : r.abort());
});
test('三种任务首屏只有一个主操作，切换与设置不会启动任何探测',async({page})=>{
  const probes=[];
  page.on('request',req=>{if(req.url().startsWith('https:'))probes.push(req.url());});
  await page.goto('/network/');
  await expect(page.locator('#privacy-mask')).toBeChecked();
  await expect(page.locator('#library')).toBeHidden();
  for(const [width,height] of [[320,568],[667,375],[390,844],[1280,720]]){
    await page.setViewportSize({width,height});
    for(const mode of ['speed','ai','suite']){
      await page.click('a[data-task='+mode+']');
      const action=page.locator('.action-row button:visible');
      await expect(action).toHaveCount(1);
      await expect(action).toBeInViewport({ratio:1});
      await expect(page.locator('#'+mode+'-actions')).toBeVisible();
      await expect(page.locator('#preferences')).toBeHidden();
    }
  }
  await page.click('a[data-task=ai]');
  await page.click('#choose');
  await expect(page.locator('#target-summary')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#preferences')).toBeHidden();
  await expect(page.locator('#tune')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.click('#privacy-tests summary');
  await page.check('#ai-dns');
  await page.click('#pref-done');
  await expect(page.locator('#quick-hint')).toContainText('加选 1 项');
  await page.click('footer a[href="#top"]');
  await expect(page.locator('a[data-task=ai]')).toHaveAttribute('aria-current','page');
  await page.click('a[data-task=speed]');
  await page.goBack();
  await expect(page.locator('#ai-run')).toBeVisible();
  await expect(page.locator('#ai-dns')).not.toBeChecked();
  await page.click('#choose');
  for(const item of await page.locator('#ai-target-picks input').all())await item.check();
  await page.click('#pref-done');
  await expect(page.locator('#quick-list .service-row')).toHaveCount(8);
  for(const [width,height] of [[320,568],[667,375],[390,844],[1280,720]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>scrollTo(0,0));
    await expect(page.locator('#ai-run')).toBeInViewport({ratio:1});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
  expect(probes).toEqual([]);
});

test('首页混合粘贴可去重，遇到错误的第二条也不会悄悄处理其余部分',async({page})=>{
  await page.goto('/');
  await page.fill('#quick-link',photo+' https://other.example/abc');
  await page.click('#open-link');
  await expect(page.locator('#link-message')).toContainText('第 2 条');
  await expect(page).toHaveURL('/');
  await page.fill('#quick-link','封面 '+photo+'，'+photo+'。文章 '+article);
  await expect(page.locator('#link-message')).toContainText('合并重复');
  await expect(page.locator('#open-link')).toHaveText('整理批次');
  await page.click('#open-link');
  await expect(page.locator('#urls')).toHaveValue(photo+'\n'+article);
  await expect(page.locator('#counts')).toContainText('分成两个批次');
  await page.keyboard.press('Escape');
  await expect(page.locator('#editor')).toBeHidden();
  expect(await page.evaluate(async()=>(await import('/assets/batch-store.js')).listBatches())).toEqual([]);
});

test('自动命名，可取消移除，撤销后原批次仍可打开并防止旧版本覆盖',async({page})=>{
  const read=()=>page.evaluate(async()=>(await import('/assets/batch-store.js')).listBatches());
  await page.goto('/batches/');
  await expect(page.locator('#filter')).toBeHidden();
  await page.click('#first');
  await expect(page.locator('#urls')).toBeFocused();
  await page.fill('#urls','参考 '+article+'，'+article);
  await page.click('#confirm');
  await expect(page.locator('#batch-name')).toContainText('文章 · ');
  const [before]=await read();
  expect(before.urls).toEqual([article]);
  await page.click('#forget');
  await expect(page.locator('#keep')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#remove-panel')).toBeHidden();
  expect(await read()).toHaveLength(1);
  await page.click('#forget');
  await page.click('#confirm-remove');
  await expect(page.locator('#recover')).toBeFocused();
  expect(await read()).toHaveLength(0);
  await page.click('#recover');
  await expect(page.locator('#batch-name')).toBeVisible();
  await expect(page.locator('#batch-name')).toHaveText(before.title);
  const [after]=await read();
  expect(after.id).toBe(before.id);
  expect(after.revision).toBeGreaterThan(before.revision);
  expect(after.urls).toEqual(before.urls);
  const stale=await page.evaluate(async data=>{
    try{await (await import('/assets/batch-store.js')).commitBatch(data);return true;}
    catch(e){return e.message;}
  },before);
  expect(stale).toContain('另一页');
  await expect(page.locator('#go-archive')).toBeVisible();
});

test('没有公众号扩展时保留草稿和复制，按需展开安装指南',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('refused')}}}));
  await page.goto('/wechat/');
  await expect(page.locator('#connection')).toHaveAttribute('data-state','disconnected');
  await expect(page.locator('.results')).toBeHidden();
  await expect(page.locator('#start')).toBeHidden();
  await expect(page.locator('#archive-settings')).toBeHidden();
  await expect(page.locator('#copy-links')).toBeHidden();
  await page.fill('#links',article);
  await expect(page.locator('#copy-links')).toBeVisible();
  await page.fill('#links','一条参考 '+article+' '+article);
  await page.click('#copy-links');
  await expect(page.locator('#copy-fallback')).toHaveValue(article);
  expect(await page.locator('#copy-fallback').evaluate(el=>el.selectionEnd-el.selectionStart)).toBe(article.length);
  await page.fill('#links',article);
  await expect(page.locator('#copy-fallback')).toBeHidden();
  await page.click('#install a');
  await expect(page.locator('#reconnect')).toBeVisible();
  await page.click('#install a');
  await expect(page.locator('#reconnect')).toBeHidden();
  await page.reload();
  await expect(page.locator('#links')).toHaveValue(article);
});
test('统计刷新可原地停止，不丢失上次报表',async({page})=>{
  await page.goto('/stats/');
  await expect(page.locator('.notes-panel')).toBeHidden();
  await page.fill('#password','local-preview-only');
  await page.press('#password','Enter');
  await expect(page.locator('#export')).toBeEnabled();
  await expect(page.locator('#daily tr')).toHaveCount(7);
  let release;
  const waiting=new Promise(resolve=>{release=resolve});
  await page.route('**/api/analytics/report*',async r=>{await waiting;await r.abort().catch(()=>{});});
  try{
    await page.selectOption('#days','30');
    await expect(page.locator('#refresh')).toHaveText('停止刷新');
    await page.click('#refresh');
    await expect(page.locator('#days')).toHaveValue('7');
    await expect(page.locator('#daily tr')).toHaveCount(7);
    await expect(page.locator('#status')).toContainText('已停止刷新');
    await expect(page.locator('#export')).toBeEnabled();
  }finally{release();}
});
test('读图前没有第三方请求，停止按钮保留原位，停止后可重试',async({page})=>{
  let count=0,release;
  const waiting=new Promise(resolve=>{release=resolve});
  await page.route('**/api/instagram',async r=>{count++;await waiting;await r.abort().catch(()=>{});});
  try{
    await page.goto('/instagram/');
    await page.fill('#links',photo);
    await expect(page.locator('#selection-actions')).toBeHidden();
    expect(count).toBe(0);
    const start=await page.locator('#parse').boundingBox();
    await page.click('#parse');
    await expect(page.locator('#cancel')).toBeVisible();
    await expect(page.locator('#parse')).toBeHidden();
    await expect.poll(()=>count).toBe(1);
    const stop=await page.locator('#cancel').boundingBox();
    expect(Math.abs(stop.x-start.x)+Math.abs(stop.y-start.y)).toBeLessThan(3);
    await page.click('#cancel');
    await expect(page.locator('#parse')).toBeEnabled();
    await expect(page.locator('#links')).toHaveValue(photo);
    await expect(page.locator('#status')).toContainText('停止');
  }finally{release();}
});

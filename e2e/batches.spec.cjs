const {test, expect} = require('@playwright/test');

test('concurrent edits are serialized across two real tabs', async({context, page})=>{
  const other = await context.newPage();
  await Promise.all([page.goto('/'),other.goto('/')]);
  const saved = await page.evaluate(async()=>{
    const {commitBatch,draft}=await import('/assets/batch-store.js');
    return commitBatch(draft('初始批次','photos',['https://www.instagram.com/p/First/']));
  });
  const result = await Promise.all([page,other].map((tab,i)=>tab.evaluate(async ([saved,i])=>{
    const {commitBatch}=await import('/assets/batch-store.js');
    try { return (await commitBatch({...saved,title:'版本 '+i})).revision; }
    catch(error) { return error.message; }
  },[saved,i])));
  expect(result).toContain(2);
  expect(result.find(v=>typeof v==='string')).toContain('另一页');
  await other.close();
});

const urls = ['https://www.instagram.com/p/First/', 'https://mp.weixin.qq.com/s/Test'];
test('named batches preserve exact selections and send article drafts for explicit review',async({page,baseURL})=>{
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  let posts=0,changed=false;
  await page.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==baseURL)return r.abort();
    if(url.pathname!=='/api/instagram')return r.continue();
    if(r.request().method()==='POST'){
      posts++;
      return r.fulfill({json:{code:'First',author:'sample',complete:true,photos:[1,3,4].map(index=>({
        index,width:640,height:480,url:'https://demo.invalid/'+(changed&&index===4?'new':index)+'.png?sig='+posts
      }))}});
    }
    return r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
  });
  await page.goto('/');
  await page.getByRole('link',{name:'我的批次'}).click();
  await page.locator('#first').click();
  await page.locator('#title').fill('春季上新参考');
  await page.locator('#urls').fill([...urls,urls[0]+'?igsh=test'].join('\n'));
  await expect(page.locator('#counts')).toContainText('1 帖照片，1 篇文章');
  await page.locator('#confirm').click();
  await expect(page.locator('#links')).toHaveValue(urls[0]);
  expect(posts).toBe(0);
  await page.click('#parse');
  await expect(page.locator('#summary')).toContainText('已选 3 张');
  await page.locator('.photo-card input').first().uncheck();
  await expect(page.locator('#summary')).toContainText('已选 2 张');
  await expect(page.locator('#feedback')).toContainText('已保存');
  await page.reload();
  await page.click('#parse');
  await expect(page.locator('#download')).toContainText('（2）');
  await expect(page.locator('.photo-card input').first()).not.toBeChecked();
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:900});
    await page.screenshot({path:'test-results/views/workbench'+width+'.png',fullPage:true});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
  await page.fill('#query','03');
  await expect(page.locator('.photo-card:visible')).toHaveCount(1);
  await expect(page.locator('#download')).toContainText('（2）');
  await page.fill('#query','');
  await page.selectOption('#scope','picked');
  await expect(page.locator('.photo-card:visible')).toHaveCount(2);
  await page.click('#compact');
  await expect(page.locator('#posts')).toHaveClass('compact');
  await page.selectOption('#scope','missing');
  await expect(page.locator('#visible-count')).toContainText('没有匹配');
  await page.selectOption('#scope','all');
  await page.click('#rename');
  await page.fill('#title','春季上新参考 · 定稿');
  await page.click('#confirm');
  await expect(page.locator('#recent')).toContainText('定稿');
  await page.locator('.inspect').last().click();
  await expect(page.locator('#position')).toContainText('第 4 张');
  const download=page.waitForEvent('download');
  await page.click('#download');
  expect((await download).suggestedFilename()).toMatch(/zip$/);
  await expect(page.locator('#feedback')).toContainText('已保存');
  await page.click('#open-log');
  await expect(page.locator('#records')).toContainText('2 张');
  await page.click('.record');
  changed=true;
  await page.click('#parse');
  await expect(page.locator('#summary')).toContainText('已选 1 张');
  await expect(page.locator('#posts')).toContainText('重新核对');
  await page.locator('#recent button').filter({hasText:'文章'}).click();
  await expect(page.locator('#go-archive')).toBeVisible();
  await page.evaluate(()=>localStorage.setItem('wechat-archive:links','https://mp.weixin.qq.com/s/Existing'));
  await page.click('#go-archive');
  await expect(page.locator('#links')).toHaveValue('https://mp.weixin.qq.com/s/Existing');
  await page.locator('#import-batch button').click();
  await expect(page.locator('#count')).toContainText('2 篇');
  expect(errors).toEqual([]);
});

test('conflicted tab keeps its own copy without overwriting the first tab',async({context,page})=>{
  await page.goto('/batches/');
  await page.click('#first');
  await page.fill('#title','初稿');
  await page.fill('#urls',urls[0]);
  await page.click('#confirm');
  await expect(page.locator('#batch-name')).toHaveText('初稿');
  const second=await context.newPage();
  await second.goto(page.url());
  await expect(second.locator('#batch-name')).toHaveText('初稿');
  for(const [tab,title] of [[page,'先保存'],[second,'后保存']]){
    await tab.click('#rename');
    await tab.fill('#title',title);
    await tab.click('#confirm');
    await expect(tab.locator('#feedback')).toContainText(tab===page?'已保存':'另一页');
  }
  await second.click('#copy-batch');
  await second.click('#confirm');
  await expect(second.locator('#batch-name')).toHaveText('后保存 副本');
  await expect(second.locator('#recent')).toContainText('先保存');
  await expect(second.locator('#recent button')).toHaveCount(2);
  await second.close();
  await page.reload();
  await expect(page.locator('#batch-name')).toHaveText('先保存');
});

test('blocked storage offers an escape to a one-off tool without a false save',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw new DOMException('blocked','SecurityError')}}));
  await page.goto('/batches/');
  await expect(page.locator('#feedback')).toContainText('存储权限');
  await expect(page.locator('#first')).toBeDisabled();
  await page.getByRole('link',{name:'只用一次，直接选图'}).click();
  await expect(page.locator('#parse')).toBeEnabled();
});

test('部分 ZIP 的待补存标记可恢复，换帖失败与另存不覆盖原批次',async({page,baseURL})=>{
  let fail=true;
  const saved=()=>page.evaluate(async()=> (await import('/assets/batch-store.js')).listBatches());
  const read=async()=>{await page.click('#parse');await page.waitForSelector('#parse:enabled');await expect(page.locator('#feedback')).not.toContainText('正在保存')};
  await page.route('**/*',r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.origin!==baseURL)return r.abort();
    if(u.pathname!=='/api/instagram')return r.continue();
    if(q.method()==='POST'){
      const code=q.postDataJSON().url.split('/')[4];
      if(code==='Failed')return r.fulfill({status:503,json:{error:'本次读取失败'}});
      return r.fulfill({json:{code,author:'demo',complete:true,photos:[1,3,4].map(index=>({index,width:1,height:1,url:'https://demo.invalid/'+index+'.png'}))}});
    }
    if(fail&&q.resourceType()==='fetch'&&u.searchParams.get('image').includes('3.png')){
      fail=false;return r.fulfill({status:502,json:{error:'本次图片传输中断'}});
    }
    return r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
  });
  await page.goto('/batches/');await page.click('#first');await page.fill('#title','Review');await page.fill('#urls',urls[0]);await page.click('#confirm');
  await page.waitForSelector('#links');await read();
  await page.click('#download');await page.waitForSelector('#save-partial:visible');
  await Promise.all([page.waitForEvent('download'),page.click('#save-partial')]);
  await expect(page.locator('#feedback')).toContainText('已保存');
  for(let i=0;i<2;i++){
    if(i){await page.reload();await read()}
    await page.selectOption('#scope','missing');
    await expect(page.locator('.photo-card:visible')).toHaveCount(2);
    await expect(page.locator('#download')).toContainText('仅补存 2 张');
  }
  const [before]=await saved();
  await page.fill('#links',urls[0].replace('First','Failed'));await read();
  await expect(page.locator('#review-message')).toContainText('原清单');
  expect((await saved())[0]).toEqual(before);
  await page.click('#restore-source');await expect(page.locator('#links')).toHaveValue(urls[0]);
  await read();await expect(page.locator('#download')).toContainText('仅补存 2 张');
  await page.fill('#query','01');await expect(page.locator('#download')).toContainText('含隐藏 2 张');
  await page.click('#select-visible');await expect(page.locator('#summary')).toContainText('已选 3 张');
  await page.fill('#links',urls[0].replace('First','Other'));await read();
  await expect(page.locator('#accept-source')).toBeVisible();
  await page.click('#copy-batch');await page.click('#confirm');
  await expect(page.locator('#batch-name')).toContainText('副本');
  expect((await saved()).map(b=>b.urls[0]).sort()).toEqual([urls[0],urls[0].replace('First','Other')]);
});

test('首页多行粘贴只预填，普通照片页可保存勾选并恢复',async({page,baseURL})=>{
  await page.route('**/*',r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.origin!==baseURL)return r.abort();
    if(u.pathname!=='/api/instagram')return r.continue();
    if(q.method()==='POST')return r.fulfill({json:{code:'First',photos:[1,2].map(index=>({index,url:'https://demo.invalid/'+index+'.png'}))}});
    return r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
  });
  await page.goto('/');
  await page.locator('#quick-link').evaluate((input,lines)=>{
    const data=new DataTransfer();
    data.setData('text/plain',lines.join('\n'));
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
  },urls);
  await page.locator('#quick-link').press('Enter');
  await expect(page.locator('#urls')).toHaveValue(urls.join('\n'));
  await expect(page.locator('#counts')).toContainText('1 帖照片，1 篇文章');
  expect(await page.evaluate(async()=>(await import('/assets/batch-store.js')).listBatches())).toHaveLength(0);
  await page.goto('/instagram/');
  await page.fill('#links',urls[0]);await page.click('#parse');
  await page.locator('.photo-card input').first().uncheck();
  await page.click('#save-selection');
  await page.click('#saved-selection a');
  await expect(page.locator('#batch-name')).toContainText('照片 · ');
  await page.click('#rename');
  await page.fill('#title','旅行');
  await page.click('#confirm');
  await expect(page.locator('#batch-name')).toHaveText('旅行');
  await page.click('#parse');
  await expect(page.locator('#summary')).toContainText('已选 1 张');
  await expect(page.locator('.photo-card input').first()).not.toBeChecked();
});

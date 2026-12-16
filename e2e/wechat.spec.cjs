const {test} = require('@playwright/test');
const {resolve} = require('node:path');
const assert = require('node:assert/strict');

// All origins are intercepted. No article, analytics or extension service is contacted.
test('WeChat runner read lock, upgrade, partial handoff, retry and draft conflicts', async ({context,page},testInfo)=>{
  const errors=[];
  context.on('page',p=>p.on('pageerror',err=>errors.push(err.message)));
  page.on('pageerror',err=>errors.push(err.message));
  const origin='http://127.0.0.1:8765';
  await context.route('**/*',async r=>{
   const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
   const name=u.pathname==='/wechat/'?'/wechat/index.html':u.pathname;
   if(name.startsWith('/extension/'))return r.fulfill({path:resolve('wechat-source'+name)});
   return r.fulfill({path:resolve('public'+name)});
  });
  page.setDefaultTimeout(4000);
  await page.addInitScript(()=>{
   let db={archiveState:{batches:[{id:'old',requests:[],jobs:[],status:'complete'}]}},listen,writes=0;
   window.broken=true;
   window.chrome ??= {};
   window.chrome.runtime={id:'local',onMessage:{addListener:fn=>listen=fn}};
   window.chrome.storage={local:{get:async()=>{if(window.broken)throw Error('test failure');return db},set:async d=>{db=d;writes++}}};
   window.chrome.tabs={onRemoved:{addListener(){}}};
   window.send=type=>new Promise(r=>listen({target:'runner',type},{id:'local'},r));
   window.writes=()=>writes;
  });
  await page.goto(origin+'/extension/runner.html');
  await page.getByText(/已暂停写入/).waitFor();
  assert.equal(await page.evaluate(async()=>{const r=await send('start');return !r.ok&&writes()===0}),true);
  assert.equal(await page.evaluate(async()=>{window.broken=false;return(await send('status')).state.batches[0].id}),'old');
  const setup=async p=>{
    p.setDefaultTimeout(4000);
    await p.addInitScript(()=>{
      window.chrome??={};
      window.version='2.4.1';window.calls=[];
      window.batch={archiveMode:'zip',id:'legacy',status:'complete',createdAt:'2026-12-14T12:00Z',jobs:[
        {title:'文章一',url:'https://mp.weixin.qq.com/s/A',status:'done',message:'已生成',files:[{filename:'001/photo.png'}]},
        {title:'文章二',url:'https://mp.weixin.qq.com/s/B',status:'failed',message:'访问失败'},
        {title:'文章三',url:'https://mp.weixin.qq.com/s/C',status:'warning',message:'已生成，请检查'},
      ],package:{status:'ready',count:3,bytes:1024}};
      window.chrome.runtime={sendMessage:(_,msg,cb)=>{calls.push(msg); cb({ok:true,version,state:{batches:[structuredClone(batch)]},activeId:null})}};
    });
    await p.goto(origin+'/wechat/');
    await p.locator('#connection[data-state=connected]').waitFor();
  };
  const web=await context.newPage();await setup(web);
  await web.locator('#links').fill('https://mp.weixin.qq.com/s/ABC');
  assert(await web.locator('#start').isDisabled());
  assert(await web.locator('#archive button.primary').isEnabled());
  assert.match(await web.locator('#connection-help').innerText(),/升级/);
  await web.evaluate(()=>{window.version='2.5.0';document.getElementById('reconnect').click()});
  await web.locator('#start:enabled').waitFor();
  assert.deepEqual(errors,[]);
  web.once('dialog',d=>d.dismiss());
  await web.getByText('下载现有 ZIP').click();
  assert(!(await web.evaluate(()=>calls.some(c=>c.type==='downloadZip'))));
  await web.getByText(/篇加入草稿/).click();
  assert.equal(await web.locator('#links').inputValue(),'https://mp.weixin.qq.com/s/ABC\nhttps://mp.weixin.qq.com/s/B');
  web.once('dialog',d=>d.accept());
  await web.getByText('下载现有 ZIP').click();
  assert.equal(await web.evaluate(()=>calls.filter(c=>c.type==='downloadZip').length),1);
  await web.locator('#retry').click();
  assert.equal(await web.evaluate(()=>calls.filter(c=>c.type==='retry')[0].scope),'missing');
  assert.match(await web.locator('#summary').innerText(),/已处理 3 \/ 3/);
  await web.locator('#jobs details summary').click();
  await web.evaluate(()=>{window.batch.jobs[0].message='变化';document.getElementById('reconnect').click()});
  await web.getByText('变化').waitFor();
  assert.equal(await web.evaluate(()=>document.activeElement.tagName),'SUMMARY');
  const other=await context.newPage();await setup(other);
  await web.locator('#links').fill('https://mp.weixin.qq.com/s/ABC\nhttps://mp.weixin.qq.com/s/DEF');
  await other.locator('#links').fill('https://mp.weixin.qq.com/s/ABC\nhttps://mp.weixin.qq.com/s/GHI');
  await other.locator('#draft-conflict').waitFor();
  await other.locator('#merge-draft').click();
  assert.equal((await other.locator('#links').inputValue()).split('\n').length,3);
  await web.locator('#draft-conflict').waitFor();
  await web.locator('#load-draft').click();
  assert.equal(await web.locator('#links').inputValue(),await other.locator('#links').inputValue());
  await web.evaluate(()=>{document.getElementById('links').blur();window.scrollTo(0,0)});
  for(const width of [1440,390,320]){
   await web.setViewportSize({width,height:900});
   assert.equal(await web.evaluate(()=>document.body.scrollWidth),width);
   await web.screenshot({path:testInfo.outputPath('wechat-'+width+'.png'),fullPage:true});
  }
  await web.evaluate(()=>{
    batch.package={status:'collecting'};
    batch.jobs[0].files[0].bytes=3*1024**3;
    document.getElementById('reconnect').click();
  });
  await web.getByText(/接近 ZIP32/).waitFor();
  assert.deepEqual(errors,[]);
});

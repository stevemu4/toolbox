const {test, expect}=require('@playwright/test'), fs=require('node:fs')
const out='test-results/views/'
fs.mkdirSync(out,{recursive:true})
const shot=async(p,id)=>p.screenshot({path:out+id+'.png',animations:'disabled'})
const a='https://www.instagram.com/p/Alpha/',b='https://www.instagram.com/p/Beta/'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
test.beforeEach(async({page:p})=>{
 p.on('pageerror',err=>expect.soft(err.message, 'browser exception').toBe(''))
 p.on('console',m=>{if(m.type()==='error')console.log('console',m.text().slice(0,120))})
 await p.route('**/*',async r=>{
  const q=r.request(),u=new URL(q.url())
  if(u.origin==='https://speed.cloudflare.com'){
   const n=Number(u.searchParams.get('bytes'))
   return r.fulfill({headers:{'access-control-allow-origin':'*','access-control-expose-headers':'cf-meta-upload-bytes','cf-meta-upload-bytes':String(n)},body:u.pathname.includes('trace')?'ip=192.0.2.1\nloc=JP\ncolo=NRT\n':Buffer.alloc(q.method()==='POST'?0:n)})
  }
  if(u.origin!=='http://127.0.0.1:8765')return r.abort()
  if(u.pathname==='/api/instagram'){
    if(q.method()==='POST'){
     const code=q.postDataJSON().url.split('/')[4]
     return r.fulfill({json:{code,author:'demo_'+code,complete:true,photos:[{index:1,width:1,height:1,url:'https://demo.invalid/'+code+'.png'}]}})
    }
    return r.fulfill({contentType:'image/png',body:png})
  }
  if(u.pathname==='/api/analytics/report'&&u.searchParams.get('days')==='30')return r.fulfill({status:429,json:{}})
  return r.continue()
 })
})
for (const [width,height] of [[320,568],[390,844],[1440,900]])test('layout '+width,async({page:p})=>{
 await p.setViewportSize({width,height})
 for(const name of ['home','network','wechat','instagram','stats','privacy','404']){
  await p.goto(name==='home'?'/':name==='404'?'/404.html':'/'+name+'/')
  if(name==='wechat')await expect(p.locator('#connection')).not.toContainText('正在检测',{timeout:10000})
  const sw=await p.locator('html').evaluate(x=>x.scrollWidth)
  console.log(name,width,sw,await p.locator('h1').first().innerText())
  await shot(p,name+width)
  expect.soft(sw).toBeLessThanOrEqual(width)
 }
})
test('wechat draft and deduplication',async({page:p})=>{
 const w='https://mp.weixin.qq.com/s/demo'
 await p.goto('/')
 await p.locator('#quick-link').fill(w)
 await p.locator('#quick-link').press('Enter')
 await expect(p.locator('#links')).toHaveValue(w)
 await p.locator('#links').fill(w+'\n'+w)
 await expect(p.locator('#count')).toContainText('1 篇')
 await expect(p.locator('#start')).toBeDisabled()
 await p.reload()
 await expect(p.locator('#links')).toHaveValue(new RegExp('demo'))
})
test('light speed mock and persistence',async({page:p})=>{
 await p.goto('/network/')
 await p.click('#tune')
 await p.locator('#mode').selectOption('light')
 await p.locator('#start').click()
 await expect(p.locator('#status')).toContainText('已保存',{timeout:25000})
 await p.reload()
 console.log('mock history',await p.locator('#history').innerText())
 await expect(p.locator('#history')).toContainText('省流量')
})
test('local report adapter and application agree on date count',async({page})=>{
  await page.goto('/stats/');
  await page.locator('#password').fill('local-preview-only');
  await page.locator('#password').press('Enter');
  await expect(page.locator('#export')).toBeEnabled();
  const file=page.waitForEvent('download');
  await page.locator('#export').click();
  const csv=fs.readFileSync(await (await file).path(),'utf8');
  expect(csv.trim().split('\n').length-1).toBe(7);
});
test('isolated local API rejects invalid input before contacting a provider',async({request,baseURL})=>{
  const response=await request.post('/api/instagram',{headers:{origin:baseURL},data:{url:'invalid'}});
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toBeTruthy();
});
test('平台额度限制不会误报密码错误或继续消耗整批请求',async({page:p})=>{
 let count=0;
 const limited=r=>r.fulfill({status:429,contentType:'text/html',body:'Cloud function quota exceeded'});
 await p.route('**/api/instagram',r=>{count++;return limited(r)});
 await p.route('**/api/analytics/report*',limited);
 await p.goto('/instagram/');
 await p.fill('#links',a+'\n'+b);
 await p.click('#parse');
 await expect(p.locator('#posts')).toContainText('平台额度限制');
 await expect(p.locator('#status')).toContainText('1 个未尝试');
 expect(count).toBe(1);
 await p.goto('/stats/');
 await p.fill('#password','local-test');await p.press('#password','Enter');
 await expect(p.locator('#status')).toContainText('平台额度限制');
 await expect(p.locator('#status')).not.toContainText('密码尝试');
});

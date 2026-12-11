import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {collectPersisted,createStore} from '../lib/instagram-store.js';
import {onRequest} from '../lib/instagram-cloud.js';
function database(){const sql=new DatabaseSync(':memory:');for(const f of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')))sql.exec(readFileSync(new URL('../drizzle/'+f,import.meta.url),'utf8'));return {prepare(query){const s=sql.prepare(query);const bound=(a=[])=>({bind:(...args)=>bound(args),first:async()=>s.get(...a)||null,run:async()=>s.run(...a)});return bound();}};}
const page=code=>new Response('<script type="application/json">'+JSON.stringify({code,media_type:1,user:{username:'sample'},image_versions2:{candidates:[{url:`https://scontent.cdninstagram.com/${code}.jpg`,width:100,height:100}]}})+'</script>',{headers:{'Content-Type':'text/html','Set-Cookie':'csrftoken=test-private-cookie; Path=/; Max-Age=3600'}});
const url=code=>`https://www.instagram.com/p/${code}/`;
const options={minGap:0};
test('persistent cache serves another collector without an upstream request',async()=>{
 const db=database();let calls=0;const fetcher=async()=>{calls++;return page('AAA');};
 const a=await collectPersisted({db,url:url('AAA'),fetcher,collectorOptions:options});
 const b=await collectPersisted({db,url:url('AAA'),fetcher,collectorOptions:options});
 assert.equal(a.upstreamRead,true);assert.equal(b.cacheLayer,'d1');assert.equal(b.upstreamRead,false);assert.equal(calls,1);
 assert.equal(JSON.stringify(a).includes('test-private-cookie'),false);
});
test('anonymous cookies survive a new request and remain server-only',async()=>{
 const db=database(),seen=[];const fetcher=async(u,o)=>{seen.push(o.headers.Cookie);return page(u.split('/')[4]);};
 await collectPersisted({db,url:url('AAA'),fetcher,collectorOptions:options});
 const b=await collectPersisted({db,url:url('BBB'),fetcher,collectorOptions:options});
 assert.equal(seen[1],'csrftoken=test-private-cookie');assert.equal(b.sessionReused,true);assert.equal(JSON.stringify(b).includes('test-private-cookie'),false);
});
test('upstream denial persists cooldown across requests and releases the lease',async()=>{
 const db=database();let calls=0;const fetcher=async()=>{calls++;return new Response('',{status:429});};
 await assert.rejects(collectPersisted({db,url:url('AAA'),fetcher,collectorOptions:options}),e=>e.code==='UPSTREAM_DENIED');
 await assert.rejects(collectPersisted({db,url:url('BBB'),fetcher,collectorOptions:options}),e=>e.code==='BACKEND_COOLDOWN');assert.equal(calls,1);
 assert.equal(await createStore(db).acquire('after',Date.now()),true);
});
test('database lease excludes concurrent readers and old owner cannot release replacement',async()=>{
 const store=createStore(database());assert.equal(await store.acquire('a',100000),true);assert.equal(await store.acquire('b',100001),false);
 assert.equal(await store.acquire('b',150000),true);await store.release('a');assert.equal(await store.acquire('c',150001),false);await store.release('b');assert.equal(await store.acquire('c',150002),true);
});
test('expired result requires a fresh fetch',async()=>{
 const db=database();let t=Date.now(),calls=0;const fetcher=async()=>{calls++;return page('AAA');};
 await collectPersisted({db,url:url('AAA'),fetcher,now:()=>t,collectorOptions:options});t+=3600001;
 const b=await collectPersisted({db,url:url('AAA'),fetcher,now:()=>t,collectorOptions:options});assert.equal(b.upstreamRead,true);assert.equal(calls,2);
});
test('cloud handler rejects invalid origin and missing storage without touching upstream',async()=>{
 const request=origin=>new Request('https://example.com/api/instagram',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({url:url('AAA')})});
 assert.equal((await onRequest({request:request('https://bad.example')})).status,403);
 const r=await onRequest({request:request('https://example.com')});assert.equal(r.status,503);assert.equal((await r.json()).code,'STORAGE_UNAVAILABLE');
});

test('route caches are separate but denial cooldown is shared',async()=>{
 const db=database();let calls=0;
 const fetcher=async u=>{calls++;return u.includes('/embed/')?new Response('',{status:429}):page('AAA');};
 await collectPersisted({db,url:url('AAA'),fetcher,collectorOptions:options});
 await assert.rejects(collectPersisted({db,url:url('AAA'),route:'embed',fetcher,collectorOptions:options}),e=>e.code==='UPSTREAM_DENIED');
 await assert.rejects(collectPersisted({db,url:url('BBB'),fetcher,collectorOptions:options}),e=>e.code==='BACKEND_COOLDOWN');
 assert.equal(calls,2);
});
test('unknown routes reject before storage or fetch',async()=>{
 let calls=0;await assert.rejects(collectPersisted({db:database(),url:url('AAA'),route:'https://other.example',fetcher:async()=>{calls++;}}),e=>e.code==='INVALID_ROUTE');assert.equal(calls,0);
});
test('cache stops before signed image expiry even within its one-hour TTL',async()=>{
 const db=database();let t=Date.now(),calls=0;const expiry=Math.floor((t+120000)/1000).toString(16);
 const fetcher=async()=>{calls++;return new Response('<script type="application/json">'+JSON.stringify({code:'AAA',media_type:1,image_versions2:{candidates:[{url:`https://scontent.cdninstagram.com/a.jpg?oe=${expiry}`,width:100,height:100}]}})+'</script>',{headers:{'Content-Type':'text/html'}});};
 await collectPersisted({db,url:url('AAA'),fetcher,now:()=>t,collectorOptions:options});t+=61000;
 await assert.rejects(collectPersisted({db,url:url('AAA'),fetcher,now:()=>t,collectorOptions:options}),e=>e.code==='IMAGE_EXPIRED');
 assert.equal(calls,2);
});
test('production API always serves anonymous embed and ignores client route selection',async()=>{
 const db=database(),store=createStore(db);await store.set('post:anonymous:embed:AAA',{code:'AAA',photos:[],source:'anonymous:embed:test'},Date.now()+60000);
 const request=new Request('https://example.com/api/instagram',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:url('AAA'),route:'page',sessionCookie:'sessionid=must-not-be-used'})});
 const response=await onRequest({request,db});assert.equal(response.status,200);const data=await response.json();assert.equal(data.source,'anonymous:embed:test');assert.equal(data.upstreamRead,false);assert.equal(JSON.stringify(data).includes('must-not-be-used'),false);
});

test('production GET image proxy requires D1-permitted photo URL and blocks cross-site requests', async () => {
  const db = database();
  const allowedUrl = 'https://scontent.cdninstagram.com/AAA.jpg';
  const uncachedUrl = 'https://scontent.cdninstagram.com/EVIL.jpg';
  const req = (img, headers = {}) => new Request(`https://example.com/api/instagram?image=${encodeURIComponent(img)}`, { headers });

  assert.equal((await onRequest({ request: req(uncachedUrl), db })).status, 403);
  assert.equal((await onRequest({ request: req(allowedUrl, { 'Sec-Fetch-Site': 'cross-site' }), db })).status, 403);

  await collectPersisted({ db, url: url('AAA'), fetcher: async () => page('AAA'), collectorOptions: options });
  const store = createStore(db);
  assert.equal(await store.permitsImage(allowedUrl), true);
  assert.equal(await store.permitsImage(uncachedUrl), false);
});

test('legacy post cache authorizes its photos for exactly its remaining lifetime',async()=>{
 const store=createStore(database()),photo='https://scontent.cdninstagram.com/old.jpg',until=Date.now()+60000;
 await store.set('post:anonymous:embed:old',{photos:[{url:photo}]},until);
 assert.equal(await store.permitsImage(photo,until-1),true);
 assert.equal(await store.permitsImage(photo,until),false);
 const request=new Request('https://example.com/api/instagram?image='+encodeURIComponent(photo));
 assert.equal((await onRequest({request})).status,503);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createCollector} from '../lib/instagram-collector.js';

function page(code,count=2,declared=count){return new Response(`<script type="application/json">${JSON.stringify({post:{code,media_type:8,carousel_media_count:declared,user:{username:'sample'},carousel_media:Array.from({length:count},(_,i)=>({media_type:1,image_versions2:{candidates:[{url:`https://scontent.cdninstagram.com/${code}-${i}.jpg`,width:1200,height:1200}]}}))}})}</script>`,{headers:{'Content-Type':'text/html','Set-Cookie':'csrftoken=anonymous-test; Path=/; Secure; Max-Age=60'}});}

test('coalesces simultaneous requests and caches results without another upstream call',async()=>{
 let calls=0;const collector=createCollector({minGap:0,fetcher:async()=>{calls++;return page('ABC');}});
 const values=await Promise.all([collector.getPost('https://www.instagram.com/p/ABC/'),collector.getPost('https://www.instagram.com/p/ABC/')]);
 assert.equal(calls,1);assert.equal(values[0].photos.length,2);assert.equal(values[0].complete,true);
 assert.equal((await collector.getPost('https://www.instagram.com/p/ABC/')).cacheHit,true);assert.equal(calls,1);
 assert.equal(collector.permitsImage(values[0].photos[0].url),true);assert.equal(collector.permitsImage('https://scontent.cdninstagram.com/unrequested.jpg'),false);
});
test('retains anonymous cookie for subsequent post without exposing its value',async()=>{
 const seen=[];const collector=createCollector({minGap:0,fetcher:async(url,options)=>{seen.push(options.headers.Cookie);return page(url.split('/')[4]);}});
 await collector.getPost('https://www.instagram.com/p/AAA/');const value=await collector.getPost('https://www.instagram.com/p/BBB/');
 assert.equal(seen[0],undefined);assert.equal(seen[1],'csrftoken=anonymous-test');assert.equal(JSON.stringify(value).includes('anonymous-test'),false);
});
test('login redirect stops immediately, does not fetch login, and blocks queued work',async()=>{
 let calls=0;const collector=createCollector({minGap:0,fetcher:async()=>{calls++;return new Response('',{status:302,headers:{location:'/accounts/login/?next=secret'}});}});
 await assert.rejects(collector.getPost('https://www.instagram.com/p/AAA/'),e=>e.code==='LOGIN_REQUIRED'&&!JSON.stringify(e).includes('secret'));
 await assert.rejects(collector.getPost('https://www.instagram.com/p/BBB/'),e=>e.code==='BACKEND_COOLDOWN');assert.equal(calls,1);
});
test('missing declared total remains unknown; declared truncation is rejected',async()=>{
 const a=createCollector({minGap:0,fetcher:async()=>page('AAA',2,null)});assert.equal((await a.getPost('https://www.instagram.com/p/AAA/')).complete,null);
 const b=createCollector({minGap:0,fetcher:async()=>page('BBB',2,5)});await assert.rejects(b.getPost('https://www.instagram.com/p/BBB/'),e=>e.code==='INCOMPLETE_MEDIA');
});
test('expired cached post is fetched again and foreign redirect never followed',async()=>{
 let t=10000000,calls=0;const a=createCollector({now:()=>t,cacheTTL:100,minGap:0,fetcher:async()=>{calls++;return page('AAA');}});
 await a.getPost('https://www.instagram.com/p/AAA/');t+=200;await a.getPost('https://www.instagram.com/p/AAA/');assert.equal(calls,2);
 let redirects=0;const b=createCollector({minGap:0,fetcher:async()=>{redirects++;return new Response('',{status:302,headers:{location:'http://127.0.0.1/private'}});}});
 await assert.rejects(b.getPost('https://www.instagram.com/p/AAA/'),e=>e.code==='INVALID_REDIRECT');assert.equal(redirects,1);
});
test('cloud mode does not await another request I/O promise',async()=>{
 let release;const wait=new Promise(r=>{release=r;});let calls=0;
 const c=createCollector({serialize:false,minGap:0,fetcher:async()=>{calls++;await wait;return page('AAA');}});
 const first=c.getPost('https://www.instagram.com/p/AAA/');
 await assert.rejects(c.getPost('https://www.instagram.com/p/AAA/'),e=>e.code==='BUSY');
 release();await first;assert.equal(calls,1);assert.equal((await c.getPost('https://www.instagram.com/p/AAA/')).cacheHit,true);
});
test('embed is one fixed public request and login denial never falls back',async()=>{
 let seen=[];const c=createCollector({route:'embed',minGap:0,fetcher:async u=>{seen.push(u);return new Response('',{status:302,headers:{Location:'/accounts/login/'}});}});
 await assert.rejects(c.getPost('https://www.instagram.com/p/AAA/'),e=>e.code==='LOGIN_REQUIRED');assert.deepEqual(seen,['https://www.instagram.com/p/AAA/embed/captioned/']);
});
test('restored state cannot send login cookies',async()=>{
 let header;const c=createCollector({minGap:0,state:{cookies:[['sessionid',{value:'not-permitted',until:Date.now()+60000}],['csrftoken',{value:'anonymous',until:Date.now()+60000}]]},fetcher:async(u,o)=>{header=o.headers.Cookie;return page('AAA');}});
 await c.getPost('https://www.instagram.com/p/AAA/');assert.equal(header,'csrftoken=anonymous');assert.equal(JSON.stringify(c.exportSession()).includes('not-permitted'),false);
});

test('redirects share a bounded upstream deadline within the database lease', async () => {
  const signals = [];
  const collector = createCollector({
    minGap: 0,
    fetcher: async (_url, init) => {
      signals.push(init.signal);
      return signals.length === 1
        ? new Response(null, {status: 302, headers: {location: 'https://www.instagram.com/p/AAA/'}})
        : page('AAA');
    },
  });
  assert.equal((await collector.getPost('https://www.instagram.com/p/AAA/')).photos.length, 2);
  assert.equal(signals.length, 2);
  assert.equal(signals[0], signals[1]);
});

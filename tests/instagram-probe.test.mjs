import test from 'node:test';
import assert from 'node:assert/strict';
import {probe} from '../lib/instagram-probe.js';
import {readBytes,cookieNames} from '../lib/instagram-io.js';
import {completeSample,validDownload} from '../lib/instagram-acceptance.js';
const code='DdWStczG5Vk';
test('one route only, invalid/duplicate routes never request upstream',async()=>{
  let n=0;const fetcher=()=>{n++;};
  await assert.rejects(probe(code,{routes:['graphql-v5','graphql-v3'],fetcher}));
  await assert.rejects(probe(code,{routes:['embed','embed'],fetcher}));assert.equal(n,0);
});
test('baseline homepage denial stops before GraphQL; no raw errors in reports',async()=>{
  let n=0;const r=await probe(code,{routes:['graphql-v5'],fetcher:async()=>{n++;return new Response('{"require_login":true,"message":"Please wait","token":"SECRET"}',{status:429});}});
  assert.equal(n,1);assert.equal(r.stopped,'upstream_denied');assert.equal(r.requests[0].denial.flags.requireLogin,true);assert.ok(!JSON.stringify(r).includes('SECRET'));
  const bad=await probe(code,{routes:['embed'],fetcher:async()=>{throw new Error('https://cdn.test/?token=SECRET');}});assert.equal(bad.error,'RequestFailed');assert.ok(!JSON.stringify(bad).includes('SECRET'));
});
test('v3 and v5 use their own exact homepage options',async()=>{
  for(const route of ['graphql-v3','graphql-v5']){
    let options;
    await probe(code,{routes:[route],fetcher:async(u,o)=>{options=o;return new Response('',{status:403});}});
    assert.equal(options.redirect,route==='graphql-v3'?'manual':'follow');
    assert.equal(options.headers.Accept,route==='graphql-v3'?undefined:'*/*');
  }
});
test('bounded reader rejects oversized single chunks and cancels stream',async()=>{
  let cancelled=false;const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(20));},cancel(){cancelled=true;}}));
  await assert.rejects(readBytes(response,10),{name:'ResponseTooLarge'});assert.equal(cancelled,true);
});
test('cookie name diagnostic supports Workers fallback without returning values',()=>{
 assert.deepEqual(cookieNames({getAll:()=>['csrftoken=SECRET; Path=/','datr=OTHER']}),['csrftoken','datr']);
});
test('two picked images are not a complete seven-photo sample',()=>{
 const d={code,complete:true,photos:[1,7].map(index=>({index,url:'https://cdninstagram.com/x'}))};assert.equal(completeSample(d),false);
 d.photos=Array.from({length:7},(_,i)=>({index:i+1,url:'https://cdninstagram.com/x'}));assert.equal(completeSample(d),true);
 d.photos[3].index=7;assert.equal(completeSample(d),false);
});
test('image acceptance requires MIME, decoding, successful status and magic',()=>{
 const dl={status:200,type:'image/jpeg',bytes:100,jpeg:true,decoded:true};assert.equal(validDownload(dl),true);
 assert.equal(validDownload({...dl,type:'application/octet-stream'}),false);assert.equal(validDownload({...dl,decoded:false}),false);
});
test('missing carousel count stays unknown and partial data is not cached as success',async()=>{
 const {normalize,getPost,STRATEGY}=await import('../lib/instagram.js?partial-review');
 STRATEGY.splice(0,STRATEGY.length,'graphql');
 const code='PARTIAL';const item={code,media_type:8,carousel_media:[{media_type:1,image_versions2:{candidates:[{url:'https://scontent.cdninstagram.com/a.jpg',width:100,height:100}]}}]};
 const wrap=()=>({data:{xdt_api__v1__media__shortcode__web_info:{items:[item]}}});
 assert.equal(normalize(wrap(),code).complete,null);item.carousel_media_count=7;
 await assert.rejects(getPost(code,async url=>url.endsWith('.com/')?new Response('',{headers:{'set-cookie':'csrftoken=x'}}):Response.json(wrap())),e=>e.code==='INCOMPLETE_MEDIA');
});
test('HTML diagnostic sends page navigation headers used by the production strategy',async()=>{
 let headers;await probe('DdWStczG5Vk',{routes:['post-html'],fetcher:async(u,o)=>{headers=o.headers;return new Response('<html></html>',{headers:{'content-type':'text/html'}});}});
 assert.equal(headers.Accept,'text/html');assert.equal(headers['Sec-Fetch-Site'],'none');assert.equal(headers['Sec-Fetch-Mode'],'navigate');assert.equal(headers['Sec-Fetch-Dest'],'document');
});

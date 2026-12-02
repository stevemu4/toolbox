import {STRATEGY} from '../lib/instagram.js';
STRATEGY.splice(0,STRATEGY.length,'graphql');
import test from 'node:test';
import assert from 'node:assert/strict';
import {shortcode,imageURL,normalize,getPost,onRequest,anonymousCookies,denialReason} from '../lib/instagram.js';
import {crc32,zipPhotos} from '../public/assets/photo-zip.js';
const candidate={url:'https://scontent.example.cdninstagram.com/v/photo.jpg',width:4000,height:4000};
const image={media_type:1,image_versions2:{candidates:[{...candidate,width:100,height:100},candidate]}};
const response=code=>({data:{xdt_api__v1__media__shortcode__web_info:{items:[{code,media_type:8,user:{username:'test'},carousel_media:[image,{media_type:2},image]}]}}});
test('anonymous cookies handle Workers fallback and never include account sessions',()=>{
 const value='csrftoken=one; Expires=Wed, 21 Oct 2026 07:28:00 GMT, mid=two; Path=/, sessionid=private; Secure';
 const parsed=anonymousCookies({getSetCookie:()=>[],getAll:()=>[value],get:()=>null});
 assert.equal(parsed.csrf,'one');assert.equal(parsed.cookie,'csrftoken=one; mid=two');assert.deepEqual(parsed.names,['csrftoken','mid']);
 assert.equal(anonymousCookies({get:()=>value}).csrf,'one');
});
test('denial diagnostics expose only fixed categories, never upstream secrets',async()=>{
 for(const [body,expected] of [['Please wait a few minutes before you try again.','throttled'],['CSRF token missing: secret','csrf'],['{"message":"login_required","token":"secret"}','login'],['challenge_required secret','verification'],['<html>secret</html>','html'],['private information','other']])assert.equal(await denialReason(new Response(body)),expected);
});
test('accepts a photo-specific link but rejects foreign hosts and profile links',()=>{
 assert.equal(shortcode('https://www.instagram.com/p/DdtYCNskjZs/?img_index=16'),'DdtYCNskjZs');
 for(const url of ['https://instagram.com.evil.test/p/X/','https://example.com/p/X/','https://instagram.com/user/','http://instagram.com/p/X/','https://user:pass@instagram.com/p/X/'])assert.throws(()=>shortcode(url));
});
test('image proxy is limited to Instagram CDN hosts with HTTPS',()=>{
 assert.equal(imageURL(candidate.url),candidate.url);
 for(const url of ['http://x.cdninstagram.com/a','https://127.0.0.1/a','https://x.cdninstagram.com.evil.test/a','https://x.cdninstagram.com:8080/a','https://user@x.fbcdn.net/a'])assert.throws(()=>imageURL(url));
});
test('mixed carousel preserves original indices and largest resolution',()=>{
 const post=normalize(response('A'),'A');assert.deepEqual(post.photos.map(p=>p.index),[1,3]);assert.equal(post.photos[0].width,4000);assert.equal(post.skippedVideos,1);assert.throws(()=>normalize(response('A'),'B'));
});
test('API rejects invalid input before upstream requests',async()=>{
 const invoke=(body,origin='http://local')=>onRequest({request:new Request('http://local/api/instagram',{method:'POST',headers:{origin,'Content-Type':'application/json'},body})});
 assert.equal((await invoke(JSON.stringify({url:'https://evil.test/p/A/'}))).status,400);
 assert.equal((await invoke('invalid')).status,400);
 assert.equal((await invoke('{}','https://evil.test')).status,403);
 assert.equal((await invoke('x'.repeat(4097))).status,413);
});
test('upstream fetch handles CSRF and caches only a successful result',async()=>{
 let count=0;const fake=async(url,options)=>{count++;if(url.endsWith('/'))return new Response('',{headers:{'set-cookie':'csrftoken=test; Secure; Path=/'}});assert.equal(options.headers['X-CSRFToken'],'test');assert.equal(options.redirect,'manual');return Response.json(response('CACHE_TEST'));};
 await getPost('CACHE_TEST',fake);await getPost('CACHE_TEST',fake);assert.equal(count,2);
});
test('upstream restrictions and malformed JSON remain errors',async()=>{
 await assert.rejects(getPost('BLOCKED',async()=>new Response('',{status:429})),/拒绝/);
 let n=0;await assert.rejects(getPost('BROKEN',async()=>new Response(n++?'not-json':'')),/验证/);
});
test('EdgeOne ArrayBuffer stream chunks decode without zero-filled data',async()=>{
 let calls=0,reads=0;
 const bytes=new TextEncoder().encode(JSON.stringify(response('EDGE_BUFFER')));
 const fake=async()=>calls++===0?new Response(''):{ok:true,headers:new Headers(),body:{getReader:()=>({read:async()=>reads++===0?{done:false,value:bytes.buffer}:{done:true}})}};
 const post=await getPost('EDGE_BUFFER',fake);assert.equal(post.photos.length,2);assert.equal(post.code,'EDGE_BUFFER');
});
test('image stream forwards EdgeOne ArrayBuffer bytes and rejects excessive size',async()=>{
 const original=globalThis.fetch;let reads=0;
 const payload=new Uint8Array([255,216,255,1,2,255,217]);
 const request=new Request('http://local/api/instagram?image='+encodeURIComponent(candidate.url));
 try{
  globalThis.fetch=async()=>({ok:true,headers:new Headers({'content-type':'image/jpeg'}),body:{getReader:()=>({read:async()=>reads++===0?{value:payload.buffer,done:false}:{done:true},cancel:async()=>{}})}});
  const result=await onRequest({request});assert.equal(result.status,200);assert.deepEqual(new Uint8Array(await result.arrayBuffer()),payload);
  globalThis.fetch=async()=>({ok:true,headers:new Headers({'content-type':'image/jpeg','content-length':String(25*1024*1024)}),body:{cancel:async()=>{}}});
  assert.equal((await onRequest({request})).status,413);
 }finally{globalThis.fetch=original;}
});
test('ZIP keeps bytes, file names, CRC and central-directory offsets',async()=>{
 const data=new TextEncoder().encode('123456789');assert.equal(crc32(data),0xcbf43926);
 const blob=await zipPhotos([{name:'post/01.jpg',blob:new Blob([data])},{name:'post/03.jpg',blob:new Blob(['second'])}]);
 const all=new Uint8Array(await blob.arrayBuffer()),v=new DataView(all.buffer);assert.equal(v.getUint32(0,true),0x04034b50);assert.equal(v.getUint32(14,true),0xcbf43926);assert.deepEqual(all.slice(41,50),data);
 const end=all.length-22;assert.equal(v.getUint32(end,true),0x06054b50);assert.equal(v.getUint16(end+8,true),2);assert.equal(v.getUint32(v.getUint32(end+16,true),true),0x02014b50);
});
test('Instagram HTTP 401 with throttling body becomes a cooldown without another upstream request',async()=>{
 const {onRequest:isolated,STRATEGY:route}=await import('../lib/instagram.js?throttle-test');route.splice(0,route.length,'graphql');
 const original=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async()=>++calls===1?new Response('',{headers:{'set-cookie':'csrftoken=test'}}):new Response('{"message":"Please wait a few minutes before you try again."}',{status:401});
  const request=()=>new Request('http://local/api/instagram',{method:'POST',headers:{origin:'http://local','content-type':'application/json'},body:JSON.stringify({url:'https://instagram.com/p/THROTTLE/'})});
  const first=await isolated({request:request()});assert.equal(first.status,429);assert.equal(first.headers.get('retry-after'),'60');const body=await first.json();assert.equal(body.code,'RATE_LIMITED');assert.equal(body.stopBatch,true);assert.equal(body.diagnostic.hasCsrf,true);
  const next=await isolated({request:request()});assert.equal(next.status,429);assert.equal(calls,2);
 }finally{globalThis.fetch=original;}
});

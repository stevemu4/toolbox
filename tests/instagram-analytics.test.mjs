import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {makeAnalytics} from '../server/analytics.mjs';
const instagramOrigin='https://tools.auspex-ai.cn';
const time=Date.parse('2026-10-16T02:00:00Z');
function setup(){
 const data=new Map();const store={async list({prefix,limit=Infinity}){return {blobs:[...data.keys()].filter(k=>k.startsWith(prefix)).slice(0,limit).map(key=>({key}))}},async set(k,v,{onlyIfNew}){if(onlyIfNew&&data.has(k))throw Object.assign(Error(),{code:'PRECONDITION_FAILED'});data.set(k,v)},async get(k){return JSON.parse(data.get(k)||'null')}};
 const api=makeAnalytics(store,{adminHash:createHash('sha256').update('test').digest('hex'),now:()=>time});
 const visitor=randomUUID();const post=(events,origin=instagramOrigin,headers={})=>api(new Request('https://tools.auspex-ai.cn/api/analytics/collect',{method:'POST',headers:{Origin:origin,...headers},body:JSON.stringify({visitor,events})}));
 const report=()=>api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1',{headers:{Authorization:'Bearer test',Origin:instagramOrigin}}));
 return {data,api,post,report,store};
}
const e=(type,photos)=>({id:randomUUID(),at:time,path:'/instagram/',type,...(photos===undefined?{}:{photos})});
test('retired Sites origin cannot send telemetry',async()=>{
 const t=setup(), old='https://instagram-photo-test-fiora.stevemu4.chatgpt.site';
 const pre=await t.api(new Request(instagramOrigin+'/api/analytics/collect',{method:'OPTIONS',headers:{Origin:old}}));
 assert.equal(pre.status,403);
 assert.equal((await t.post([e('pageview')],old)).status,403);
 assert.equal((await t.report()).headers.get('access-control-allow-origin'),null);
});
test('Instagram counts survive retry without changing existing speed totals or retaining URLs',async()=>{
 const t=setup();const events=[e('pageview'),e('instagram_parse_start'),e('instagram_parse_success',17),e('instagram_download_start'),e('instagram_download_ready',2),e('instagram_parse_failed'),e('instagram_download_cancel')];
 events[2].url='https://private.example/secret';events[2].username='private-user';
 await Promise.all([t.post(events),t.post(events)]);await t.post([{...events[4],photos:99}]);
 const r=await(await t.report()).json();assert.equal(r.totals.pageviews,1);assert.equal(r.totals.starts,0);assert.equal(r.instagram.parseStarted,1);assert.equal(r.instagram.parseSucceeded,1);assert.equal(r.instagram.photosFound,17);assert.equal(r.instagram.downloadReady,1);assert.equal(r.instagram.photosReady,2);assert.equal(r.instagram.parseFailed,1);assert.equal(r.instagram.downloadCancelled,1);assert.equal(r.daily[0].instagram.photosReady,2);assert.equal(r.pages[0].path,'/instagram/');assert.equal(r.partial,false);
 assert(!JSON.stringify([...t.data]).includes('private'));assert.equal([...t.data.keys()].filter(k=>k.startsWith('events/')).length,7);
});
test('reject invalid counts, cross-tool events and spoofed host; respect privacy on CORS requests',async()=>{
 const t=setup();for(const event of [e('instagram_download_ready',-1),e('instagram_download_ready',1.5),e('instagram_download_ready',1001),e('instagram_parse_success',101),e('instagram_parse_success'),e('instagram_parse_start',1),e('speed_start'),{...e('pageview'),path:'/invalid/'},{...e('instagram_parse_start'),path:'/'}])assert.equal((await t.post([event])).status,400);
 assert.equal((await t.post([e('pageview')],instagramOrigin,{'eo-pages-host':'evil.example'})).status,403);
 for(const headers of [{dnt:'1'},{'sec-gpc':'1'}]) {const r=await t.post([e('pageview')],instagramOrigin,headers);assert.equal(r.status,200);assert.equal(r.headers.get('access-control-allow-origin'),null);}
 assert.equal(t.data.size,0);
});
test('failed photo-count read is marked partial rather than presented as complete',async()=>{
 const t=setup();await t.post([e('instagram_download_ready',4)]);t.store.get=async()=>{throw Error('temporary')};const r=await(await t.report()).json();assert.equal(r.instagram.downloadReady,1);assert.equal(r.partial,true);
});
test('page-exit text/plain beacon uses the same Origin and JSON validation',async()=>{
 const t=setup();const r=await t.post([e('pageview'),e('instagram_parse_cancel')],instagramOrigin,{'Content-Type':'text/plain;charset=UTF-8'});assert.equal(r.status,200);assert.equal((await(await t.report()).json()).instagram.parseCancelled,1);
});

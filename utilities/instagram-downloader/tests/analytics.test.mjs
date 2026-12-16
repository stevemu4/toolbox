import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createInstagramAnalytics} from '../public/assets/instagram-analytics.js';
function setup(overrides={}){
 const listeners={},timers=new Map(),calls=[],beacons=[],data=new Map();let seq=0;
 const env={location:{hostname:'tools.auspex-ai.cn',pathname:'/instagram/'},navigator:{sendBeacon(url,blob){beacons.push({url,blob});return true}},localStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)},crypto:webcrypto,setTimeout:fn=>{const id=++seq;timers.set(id,fn);return id},clearTimeout:id=>timers.delete(id),addEventListener:(type,fn)=>{listeners[type]=fn},fetch:async(url,options)=>{calls.push({url,options});return {ok:true,status:200}},...overrides};
 const api=createInstagramAnalytics(env);const flush=async()=>{const batch=[...timers.values()];timers.clear();for(const fn of batch)await fn()};return {api,env,listeners,timers,calls,beacons,flush};
}
test('DNT, GPC, blocked storage and preview hosts do not send telemetry',async()=>{
 for(const overrides of [{navigator:{doNotTrack:'1'}},{navigator:{globalPrivacyControl:true}},{location:{hostname:'localhost',pathname:'/instagram/'}},{localStorage:{getItem(){throw Error()}}}]){const t=setup(overrides);t.api.start('parse');await t.flush();assert.equal(t.calls.length,0);assert.equal(t.timers.size,0);}
});
test('parse and download queue until idle; count only ready files; finish is idempotent',async()=>{
 const t=setup();const parse=t.api.start('parse');await t.flush();assert.equal(t.calls.length,0);t.api.finish('parse','success',parse,17);t.api.finish('parse','success',parse,17);const dl=t.api.start('download');t.api.finish('download','ready',dl,2);await t.flush();
 assert.equal(t.calls.length,1);const {options,url}=t.calls[0];const body=JSON.parse(options.body);assert.deepEqual(body.events.map(e=>e.type),['pageview','instagram_parse_start','instagram_parse_success','instagram_download_start','instagram_download_ready']);assert.equal(body.events[2].photos,17);assert.equal(body.events[4].photos,2);assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');assert.equal(url,'https://tools.auspex-ai.cn/api/analytics/collect');
 assert(body.events.every(e=>Object.keys(e).every(k=>['type','id','path','at','photos'].includes(k))));
});
test('network failure retries the exact IDs; error does not escape into download flow',async()=>{
 const t=setup();let first=true;const calls=[];t.env.fetch=async(u,o)=>{calls.push(JSON.parse(o.body));if(first){first=false;throw Error('offline')}return {ok:true,status:200}};await t.flush();await t.flush();assert.deepEqual(calls[0],calls[1]);
});
test('page exit cancels active work once and sends simple CORS beacon; bfcache adds pageview',async()=>{
 const t=setup();const id=t.api.start('download');t.listeners.pagehide();t.api.finish('download','failed',id);assert.equal(t.beacons.length,1);assert.equal(t.beacons[0].blob.type,'text/plain;charset=utf-8');const p=JSON.parse(await t.beacons[0].blob.text());assert.equal(p.events.filter(e=>e.type==='instagram_download_cancel').length,1);t.listeners.pageshow({persisted:true});await t.flush();assert.deepEqual(JSON.parse(t.calls[0].options.body).events.map(e=>e.type),['pageview']);
});

test('photo queue and page-exit beacon split at Shanghai midnight', async t => {
  let now = Date.parse('2026-12-10T15:59:55.000Z');
  t.mock.method(Date, 'now', () => now);
  const a = setup();
  const b = setup();
  const parse = a.api.start('parse');
  const download = b.api.start('download');
  now += 10000;
  a.api.finish('parse', 'success', parse, 4);
  b.api.finish('download', 'ready', download, 4);
  await a.flush();
  await a.flush();
  b.listeners.pagehide();
  const requests = a.calls.map(x => JSON.parse(x.options.body).events);
  const beacons = await Promise.all(b.beacons.map(async x => JSON.parse(await x.blob.text()).events));
  for (const batches of [requests, beacons]) {
    assert.deepEqual(batches.map(x => x.length), [2, 1]);
    assert.equal(batches[0][1].id, batches[1][0].id);
    assert.equal(batches[1][0].photos, 4);
  }
});

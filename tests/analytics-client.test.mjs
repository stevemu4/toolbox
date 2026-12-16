import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source = fs.readFileSync('public/assets/analytics.js','utf8');
function browser({host='tools.auspex-ai.cn',dnt,blocked=false,fetcher,now=Date.now}={}) {
 const requests=[],beacons=[],timers=new Map(),listeners={},storage=new Map();let id=0;
 const window={addEventListener:(k,f)=>listeners[k]=f};
 const context=vm.createContext({window,navigator:{doNotTrack:dnt,sendBeacon:(url,body)=>{beacons.push({url,body});return true}},location:{hostname:host,pathname:'/network/'},localStorage:{getItem:k=>{if(blocked)throw Error();return storage.get(k)},setItem:(k,v)=>storage.set(k,v)},crypto,Blob,AbortSignal,Date:{now},JSON,setTimeout:f=>{timers.set(++id,f);return id},clearTimeout:i=>timers.delete(i),fetch:(url,options)=>{requests.push({url,options});return fetcher?fetcher():Promise.resolve({ok:true})}});
 vm.runInContext(source,context);return {window,requests,beacons,listeners,timers,storage,async tick(){const funcs=[...timers.values()];timers.clear();for(const f of funcs)await f();}};
}
test('no tracking for previews, DNT or unavailable storage',async()=>{for(const opts of [{host:'preview.edgeone.dev'},{dnt:'1'},{blocked:true}]){const b=browser(opts);await b.tick();assert.equal(b.requests.length,0);assert.equal(b.window.toolboxAnalytics,undefined);}});
test('all events deferred during speed test; begin waits for earlier analytics fetch',async()=>{
 let resolve;const b=browser({fetcher:()=>new Promise(r=>resolve=r)});const first=b.tick();let begun=false;const pending=b.window.toolboxAnalytics.begin().then(()=>begun=true);await Promise.resolve();assert.equal(begun,false);resolve({ok:true});await first;await pending;await b.tick();assert.equal(b.requests.length,1);
 b.window.toolboxAnalytics.end('complete');const last=b.tick();assert.equal(b.requests.length,2);const events=JSON.parse(b.requests[1].options.body).events;assert.deepEqual(events.map(e=>e.type),['speed_start','speed_complete']);assert.equal(events[0].id,events[1].id);resolve({ok:true});await last;
});
test('abandonment beacon preserves start and records cancellation; duplicate pagehide does not repeat',async()=>{
 const b=browser();await b.window.toolboxAnalytics.begin();b.listeners.pagehide();const payload=JSON.parse(await b.beacons[0].body.text());assert.deepEqual(payload.events.map(e=>e.type),['pageview','speed_start','speed_cancel']);b.listeners.pagehide();assert.equal(b.beacons.length,1);
});
test('failed telemetry is retryable without changing IDs',async()=>{const b=browser({fetcher:()=>Promise.reject(Error('offline'))});await b.tick();const original=JSON.parse(b.requests[0].options.body);b.listeners.pagehide();const retried=JSON.parse(await b.beacons[0].body.text());assert.equal(retried.events[0].id,original.events[0].id);});

test('leaving a page with several batches sends every queued event once',async()=>{
  const b=browser();
  for(let n=0;n<12;n++) {
    await b.window.toolboxAnalytics.begin();
    b.window.toolboxAnalytics.end('complete');
  }
  b.listeners.pagehide();
  const batches=await Promise.all(b.beacons.map(async beacon=>JSON.parse(await beacon.body.text()).events));
  assert.deepEqual(batches.map(batch=>batch.length),[20,5]);
  assert.equal(batches.flat().filter(event=>event.type==='speed_complete').length,12);
});

test('leaving while begin waits for telemetry keeps the matching start and cancellation',async()=>{
  let finish;
  const b=browser({fetcher:()=>new Promise(resolve=>{finish=resolve;})});
  const first=b.tick();
  const pending=b.window.toolboxAnalytics.begin();
  b.listeners.pagehide();
  const {events}=JSON.parse(await b.beacons[0].body.text());
  assert.deepEqual(events.map(event=>event.type),['speed_start','speed_cancel']);
  assert.equal(events[0].id,events[1].id);
  finish({ok:true});
  await Promise.all([pending,first]);
});

test('speed queue and beacons separate Shanghai midnight without changing a run ID', async () => {
  for (const exit of [false, true]) {
    let now = Date.parse('2026-12-10T15:59:55.000Z');
    const b = browser({ now: () => now, fetcher: () => Promise.resolve({ status: 429 }) });
    await b.window.toolboxAnalytics.begin();
    now += 10000;
    b.window.toolboxAnalytics.end('complete');
    if (exit) b.listeners.pagehide();
    else { await b.tick(); await b.tick(); }
    const batches = exit
      ? await Promise.all(b.beacons.map(async x => JSON.parse(await x.body.text()).events))
      : b.requests.map(x => JSON.parse(x.options.body).events);
    assert.deepEqual(batches.map(batch => batch.map(x => x.type)), [['pageview', 'speed_start'], ['speed_complete']]);
    assert.equal(batches[0][1].id, batches[1][0].id);
  }
});

test('read the CloudBase receipt and reuse the event id on an unconfirmed response',async()=>{
  let reads=0;
  const b=browser({fetcher:async()=>({ok:true,status:200,json:async()=>({ok:++reads>1})})});
  await b.tick();await b.tick();await b.tick();
  assert.equal(reads,2);
  assert.equal(b.requests.length,2);
  assert.equal(b.requests[0].options.body,b.requests[1].options.body);
});

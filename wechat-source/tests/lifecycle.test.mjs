import 'fake-indexeddb/auto';
import {createArchiveStore} from '../extension/archive-store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
const realTimer=globalThis.setTimeout;
globalThis.setTimeout=(fn)=>{setImmediate(fn);return 1;};
let listeners=[],external,store={},session={},removedListeners=[],downloads=[],tabs=new Map(),nextTab=1,broken=true,hold=false,release;
let actualRuns=0,windowCount=0,runnerAvailable=true,failNextStateWrite=false;
globalThis.OffscreenCanvas=class {constructor(w,h){this.width=w;this.height=h;}getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray([20,80,40,255])};}};}async convertToBlob(){const data=Buffer.alloc(24);data.writeUInt32BE(this.width,16);data.writeUInt32BE(this.height,20);return new Blob([data]);}};
globalThis.createImageBitmap=async()=>({width:2000,height:1700,close(){}});
const id='testextension';
const doc={textContent:''};globalThis.document={getElementById:()=>doc};
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_,__,cb)=>cb({name:'test'})}}});
globalThis.chrome={
 runtime:{id,getURL:s=>'chrome-extension://'+id+'/'+s,getManifest:()=>({version:'2.0.0'}),
  getContexts:async()=>runnerAvailable?[{tabId:999}]:[],
  onMessage:{addListener:l=>listeners.push(l)},onMessageExternal:{addListener:l=>external=l},
  sendMessage:m=>new Promise((resolve,reject)=>{
    let accepted=false;
    for(const l of listeners)if(l(m,{id},r=>resolve(structuredClone(r))))accepted=true;
    if(!accepted)reject(Error('No listener'));
  })},
 action:{onClicked:{addListener:()=>{}}},
 storage:{local:{get:async()=>structuredClone(store),set:async v=>{if(failNextStateWrite){failNextStateWrite=false;throw Error('暂存不可用');}store=structuredClone({...store,...v});}},session:{get:async()=>session,set:async v=>{session={...session,...v};},remove:async k=>{delete session[k];}}},
 windows:{update:async()=>{},create:async()=>{windowCount++;return {id:1,tabs:[{id:888}]};}},
 tabs:{onRemoved:{addListener:l=>removedListeners.push(l)},update:async(id,v)=>({...tabs.get(id),...v}),create:async({url,windowId})=>{actualRuns++;const tab={id:nextTab++,url,windowId,status:'complete'};tabs.set(tab.id,tab);return tab;},get:async id=>{if(!tabs.has(id))throw Error('tab gone');return tabs.get(id);},remove:async id=>tabs.delete(id)},
 scripting:{executeScript:async({target,func,args})=>{
   const s=func.toString();let result;
   if(func.name==='inspectInteraction')result={height:1000,visibleImages:1,candidates:0,signals:[],svgCount:0};
   else if(s.includes("()=>!!document.querySelector"))result=true;
   else if(s.includes('const text=document.body.innerText')){
     if(hold)await new Promise(r=>release=r);
     result=broken&&tabs.get(target.tabId).url.endsWith('/bad')?'verification':'ok';
   }else if(s.includes('height:Math.ceil'))result={height:850,view:850,y:0};
   else if(func.name==='inspectMedia')result={total:1,missing:0,images:[],backgroundCount:0,decorativeMissing:0};
   else if(s.includes('bottom:root.getBoundingClientRect'))result={x:0,y:Math.min(args[0].y,150),width:1000,height:850,bottom:1000};
   else if(s.includes('author:document.querySelector'))result={title:'test',text:'body',url:tabs.get(target.tabId).url,rect:{x:0,y:0,width:800,height:1000}};
   return [{result}];
 }},
 debugger:{attach:async()=>{},detach:async()=>{},sendCommand:async(_,method,p)=>{
   if(method!=='Page.captureScreenshot')return {};
   const b=Buffer.alloc(24);b.writeUInt32BE(2000,16);b.writeUInt32BE(1700,20);return {data:b.toString('base64')};
 }},
  downloads:{download:async({filename,url})=>{const body=await(await fetch(url)).text();downloads.push({filename,body});return downloads.length;},search:async({id,state})=>state?[]:[{state:'complete',exists:true,filename:'/Downloads/'+downloads[id-1].filename,fileSize:100}],show:async()=>{},cancel:async()=>{}}
};
await import('../extension/runner.js');await import('../extension/background.js');
const req=(type,data={},sender={url:'http://127.0.0.1:8765/',origin:'http://127.0.0.1:8765'})=>new Promise(resolve=>external({protocol:2,type,...data},sender,resolve));
async function settled(){for(let n=0;n<500;n++){const r=await req('status');if(!r.activeId)return r;await new Promise(setImmediate);}throw Error('did not finish');}
test.after(()=>globalThis.setTimeout=realTimer);
test('real broker + runner lifecycle with simulated Chrome APIs',async t=>{
 let batch;
 await t.test('host and port rejection occurs before any task',async()=>{
  const r=await req('start',{requestId:'unauthorized-1234',text:'https://mp.weixin.qq.com/s/good'},{url:'http://127.0.0.1:9999/'});assert.equal(r.ok,false);assert.equal(windowCount,0);
 });
 await t.test('multi article failure continues; JSON records terminal statuses',async()=>{
  const r=await req('start',{requestId:'batch-one-1234567',text:'https://mp.weixin.qq.com/s/bad\nhttps://mp.weixin.qq.com/s/good'});assert(r.ok,r.error);batch=r.batchId;
  const status=await settled();assert.deepEqual(status.state.batches[0].jobs.map(j=>j.status),['failed','done']);
  assert.equal(downloads.length,0);const entries=await createArchiveStore().files(batch);const report=JSON.parse(await entries.find(d=>d.filename.endsWith('.json')).blob.text());assert.equal(report.status,'complete');assert.deepEqual(report.jobs.map(j=>j.status),['failed','done']);
 });
 await t.test('duplicate request returns same batch without rerun',async()=>{
  const n=actualRuns;const r=await req('start',{requestId:'batch-one-1234567',text:'https://mp.weixin.qq.com/s/bad\nhttps://mp.weixin.qq.com/s/good'});assert.equal(r.batchId,batch);assert(r.duplicate);assert.equal(actualRuns,n);
 });
 await t.test('failed acceptance write releases the task slot and preserves retryable jobs',async()=>{
  const text='https://mp.weixin.qq.com/s/write';
  const previous=(await req('status')).state.batches.length;
  failNextStateWrite=true;
  const rejected=await req('start',{requestId:'failed-write-1234567',text});
  assert.equal(rejected.ok,false);
  let status=await req('status');
  assert.equal(status.activeId,null);
  assert.equal(status.state.batches.length,previous);
  failNextStateWrite=true;
  assert.equal((await req('retry',{batchId:batch,requestId:'retry-one-1234567'})).ok,false);
  status=await req('status');
  assert.equal(status.activeId,null);
  assert.equal(status.state.batches[0].jobs[0].status,'failed');
  assert.equal(status.state.batches[0].package.status,'needs-build');
  assert.equal(status.state.batches[0].requests.includes('retry-one-1234567'),false);
 });
 await t.test('retry reuses retained verified page and preserves successes',async()=>{
  broken=false;const n=actualRuns;const r=await req('retry',{batchId:batch,requestId:'retry-one-1234567'});assert(r.ok,r.error);
  const status=await settled();assert.deepEqual(status.state.batches[0].jobs.map(j=>j.status),['done','done']);assert.equal(status.state.batches[0].jobs[0].attempt,2);assert.equal(status.state.batches[0].jobs[1].attempt,1);assert.equal(actualRuns,n);assert.equal(status.state.batches[0].jobs[0].history[0].status,'failed');
 });
 await t.test('arbitrary download ID cannot be revealed',async()=>{
  assert.equal((await req('show',{batchId:batch,downloadId:99999})).ok,false);
  assert.equal((await req('show',{batchId:batch})).ok,false);assert((await req('downloadZip',{batchId:batch})).ok);let b;for(let n=0;n<500;n++){b=(await req('status')).state.batches[0];if(b.package.status==='downloaded')break;await new Promise(setImmediate);}assert.equal(b.package.status,'downloaded');assert.equal(downloads.length,1);assert(downloads[0].filename.endsWith('.zip'));assert((await req('show',{batchId:batch,downloadId:b.package.receipt.id})).ok);assert.equal((await createArchiveStore().files(batch)).length,0);
 });
 await t.test('concurrent submission rejected; stop finalizes queued jobs and report',async()=>{
  hold=true;
  const a=await req('start',{requestId:'stop-batch-1234567',text:'https://mp.weixin.qq.com/s/slow\nhttps://mp.weixin.qq.com/s/later'});assert(a.ok);
  const b=await req('start',{requestId:'extra-batch-1234567',text:'https://mp.weixin.qq.com/s/extra'});assert.equal(b.ok,false);
  for(let n=0;n<50&&!release;n++)await new Promise(setImmediate);
  assert((await req('stop',{batchId:a.batchId})).ok);hold=false;release?.();
  const status=await settled();assert.deepEqual(status.state.batches[0].jobs.map(j=>j.status),['stopped','stopped']);
  const reports=(await createArchiveStore().files(a.batchId)).filter(d=>d.filename.endsWith('.json'));assert.equal(JSON.parse(await reports.at(-1).blob.text()).status,'stopped');
 });
 async function waiting(){for(let n=0;n<200;n++){const s=await req('status');const j=s.state.batches[0].jobs.find(j=>j.status==='waiting');if(j)return {b:s.state.batches[0],j};await new Promise(setImmediate);}throw Error('not waiting');}
 await t.test('manual review waits without downloads; focus and resume keep the same tab',async()=>{
  const before=downloads.length,runs=actualRuns;
  const a=await req('start',{requestId:'manual-batch-1234567',text:'https://mp.weixin.qq.com/s/manual',options:{interaction:'review'}});assert(a.ok);
  const {b,j}=await waiting();assert.equal(downloads.length,before);assert.equal(actualRuns,runs+1);
  assert((await req('focusArticle',{batchId:b.id,token:j.interaction.token})).ok);
  assert.equal((await req('resume',{batchId:b.id,token:'stale-token'})).ok,false);
  assert((await req('resume',{batchId:b.id,token:j.interaction.token})).ok);
  assert.equal((await req('resume',{batchId:b.id,token:j.interaction.token})).ok,false);
  const s=await settled();assert.equal(actualRuns,runs+1);assert.equal(s.state.batches[0].jobs[0].interaction.state,'user-confirmed');assert.equal(downloads.length,before);assert.equal(s.state.batches[0].package.status,'ready');assert((await createArchiveStore().files(a.batchId)).some(f=>f.filename.endsWith('.png')));
 });
 await t.test('stop while waiting cancels gate without screenshots',async()=>{
  const before=downloads.length;
  const a=await req('start',{requestId:'manual-stop-1234567',text:'https://mp.weixin.qq.com/s/manualStop',options:{interaction:'review'}});assert(a.ok);
  await waiting();assert((await req('stop',{batchId:a.batchId})).ok);
  const s=await settled();assert.equal(s.state.batches[0].jobs[0].status,'stopped');assert.equal(downloads.length,before);const files=await createArchiveStore().files(a.batchId);assert.equal(files.length,1);assert(files[0].filename.endsWith('.json'));
 });
 await t.test('navigation during manual wait is rejected; closing article releases batch',async()=>{
  const a=await req('start',{requestId:'manual-close-1234567',text:'https://mp.weixin.qq.com/s/manualClose',options:{interaction:'review'}});assert(a.ok);
  const {b,j}=await waiting();tabs.get(j.tabId).url='https://mp.weixin.qq.com/s/another';
  assert.equal((await req('resume',{batchId:b.id,token:j.interaction.token})).ok,false);
  for(const listener of removedListeners)listener(j.tabId);
  const s=await settled();assert.equal(s.state.batches[0].jobs[0].status,'failed');assert(s.state.batches[0].jobs[0].message.includes('已关闭'));
 });
 await t.test('page restart marks stale running state interrupted',async()=>{
  store.archiveState.batches[0].status='running';store.archiveState.batches[0].jobs[0].status='waiting';store.archiveState.batches[0].jobs[0].interaction={state:'waiting',token:'old-token'};
  listeners=[];await import('../extension/runner.js?restart=1');
  const r=await req('status');assert.equal(r.state.batches[0].status,'interrupted');assert.equal(r.state.batches[0].jobs[0].status,'stopped');assert.equal(r.activeId,null);assert.equal(r.state.batches[0].jobs[0].interaction.token,undefined);
 });
 await t.test('stable status avoids opening a runner and transient status schedules recovery',async()=>{
  runnerAvailable=false;
  const previous=structuredClone(store), before=actualRuns;
  try {
   store={archiveState:{batches:[]}};
   assert.equal((await req('status')).activeId,null);
   assert.equal(actualRuns,before);
   store.archiveState.batches=[{id:'stale',status:'complete',package:{status:'downloading'}}];
   await req('status');
   assert.equal(actualRuns,before+1);
  } finally {store=previous;runnerAvailable=true;session.runnerTabId=999;}
 });
 await t.test('quota fallback preserves the active batch through completion',async()=>{
  const history=Array.from({length:7},(_,i)=>({id:'archived-'+i,status:'complete',requests:[],jobs:[],reports:[]}));
  store.archiveState={batches:history};
  listeners=[];await import('../extension/runner.js?quota=1');
  await req('status');
  failNextStateWrite=true;
  const started=await req('start',{requestId:'quota-fallback-1234567',text:'https://mp.weixin.qq.com/s/quota'});
  assert(started.ok,started.error);
  const result=await settled(),batch=result.state.batches.find(b=>b.id===started.batchId);
  assert.equal(batch.status,'complete');assert.equal(batch.package.status,'ready');
  assert.equal(store.archiveState.batches[0].jobs[0].status,'done');
 });
 await t.test('closing runner persists interrupted state through broker cleanup',async()=>{
  store.archiveState.batches[0].status='running';store.archiveState.batches[0].jobs[0].status='running';
  for(const listener of removedListeners)listener(999);
  for(let i=0;i<50&&store.archiveState.batches[0].status==='running';i++)await new Promise(setImmediate);
  assert.equal(store.archiveState.batches[0].status,'interrupted');assert.equal(store.archiveState.batches[0].jobs[0].status,'stopped');
 });
});

test('stop is rejected after capture even if ZIP serialization is still running',async()=>{
 const original=Blob.prototype.arrayBuffer;
 let entered=false,unlock;
 const block=new Promise(resolve=>unlock=resolve);
 Blob.prototype.arrayBuffer=async function(){
   if(this.type==='application/json'){entered=true;await block;}
   return original.call(this);
 };
 try{
   const a=await req('start',{requestId:'building-123456789',text:'https://mp.weixin.qq.com/s/building'});
   assert(a.ok);
   for(let i=0;i<500&&!entered;i++)await new Promise(setImmediate);
   assert(entered);
   assert.equal((await req('stop',{batchId:a.batchId})).ok,false);
   unlock();
   const s=await settled();assert.equal(s.state.batches[0].status,'complete');
 } finally {unlock();Blob.prototype.arrayBuffer=original;}
});

test('mixed batch recaptures only incomplete jobs, then warning scope independently',async()=>{
 const source=store.archiveState.batches[0];
 source.jobs[0].status='warning';
 source.jobs.push({status:'failed',url:'https://mp.weixin.qq.com/s/pending',attempt:1,files:[]});
 listeners=[];await import('../extension/runner.js?mixed=1');
 const batchId=source.id;
 const result=await req('retry',{batchId,requestId:'retry-missing-1234567'});
 assert(result.ok,result.error);
 const mixed=(await settled()).state.batches[0];
 assert.deepEqual(mixed.jobs.map(job=>job.status),['warning','done']);
 assert.deepEqual(mixed.jobs.map(job=>job.attempt),[1,2]);
 assert.equal(mixed.package.status,'ready');
 const review=await req('retry',{batchId,requestId:'retry-warning-1234567',scope:'warning'});
 assert(review.ok,review.error);
 const completed=(await settled()).state.batches[0];
 assert.deepEqual(completed.jobs.map(job=>job.attempt),[2,2]);
 assert.equal(completed.package.status,'ready');
});

import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createArchiveStore} from '../extension/archive-store.js';
import {createArchiveManager} from '../extension/archive.js';
import {makeZip,crc32} from '../extension/zip.js';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
async function fixture(save){
 const name='test-'+crypto.randomUUID(),store=createArchiveStore(name),b={id:'batch',folder:'微信推文存档/测试批次',archiveMode:'zip',status:'complete'};
 const manager=createArchiveManager({store,downloads:{search:async()=>[]},save});
 await manager.stage(b.id,new Blob(['hello']),'文章/正文.txt');await manager.stage(b.id,new Blob([new Uint8Array([0,1,255])]),'文章/截图.png');await manager.build(b);
 return {name,store,b,manager};
}
test('ZIP is independently readable with UTF-8 paths, CRC and unchanged binary contents',async()=>{
 assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926);
 const blob=await makeZip([{filename:'公众号/正文与来源.txt',blob:new Blob(['你好'])},{filename:'公众号/分段.png',blob:new Blob([new Uint8Array([0,1,255])])}]);
 const dir=await mkdtemp(join(tmpdir(),'wechat-zip-'));const path=join(dir,'test.zip');await writeFile(path,new Uint8Array(await blob.arrayBuffer()));
 execFileSync('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read('公众号/正文与来源.txt').decode()=='你好'; assert z.read('公众号/分段.png')==bytes([0,1,255])",path]);
 await assert.rejects(makeZip([{filename:'../escape',blob:new Blob(['x'])}]));
});
test('files and ZIP survive a new store instance without any browser download',async()=>{
 const f=await fixture(()=>{throw Error('should not download');});const restored=createArchiveStore(f.name);
 assert.equal((await restored.files(f.b.id)).length,2);assert((await restored.getPackage(f.b.id)).blob.size>0);assert.equal(f.b.package.status,'ready');
});
test('one click starts one download; in-progress keeps data; complete removes all temporary blobs',async()=>{
 let release,count=0;const f=await fixture(async(blob,name,onStarted)=>{count++;await onStarted(42);await new Promise(r=>release=r);return {id:42,state:'complete',filename:name};});
 await f.manager.download(f.b);await f.manager.download(f.b);while(!release)await new Promise(setImmediate);
 assert.equal(count,1);assert.equal((await f.store.files(f.b.id)).length,2);assert.equal((await f.store.getPackage(f.b.id)).downloadId,42);
 release();await f.manager.settled(f.b.id);assert.equal(f.b.package.status,'downloaded');assert.equal(f.b.package.receipt.id,42);assert.equal((await f.store.files(f.b.id)).length,0);assert.equal(await f.store.getPackage(f.b.id),undefined);
 await assert.rejects(f.manager.download(f.b),/已下载/);
});
test('cancel/failure preserves ZIP and files for a later retry',async()=>{
 let count=0;const f=await fixture(async()=>{if(++count===1)throw Error('USER_CANCELED');return {id:2,state:'complete'};});
 await f.manager.download(f.b);await f.manager.settled(f.b.id);assert.equal(f.b.package.status,'ready');assert.equal((await f.store.files(f.b.id)).length,2);assert((await f.store.getPackage(f.b.id)).blob);
 await f.manager.download(f.b);await f.manager.settled(f.b.id);assert.equal(f.b.package.status,'downloaded');
});
test('restart reconciles completed download before cleanup, interrupted download remains ready',async()=>{
 for(const outcome of ['complete','interrupted']){
 const f=await fixture();const p=await f.store.getPackage(f.b.id);p.status='downloading';p.downloadId=7;await f.store.putPackage(p);
 const restarted=createArchiveManager({store:createArchiveStore(f.name),downloads:{search:async()=>[{id:7,state:outcome,filename:'/Downloads/ok.zip'}]}});
 await restarted.recover(f.b);assert.equal(f.b.package.status,outcome==='complete'?'downloaded':'ready');assert.equal((await f.store.files(f.b.id)).length,outcome==='complete'?0:2);
 }
});
test('cleanup failure retains verified receipt and can be recovered safely',async()=>{
 const f=await fixture();let fail=true;const wrapped={...f.store,clearBatch:async id=>{if(fail)throw Error('storage busy');return f.store.clearBatch(id);}};
 const manager=createArchiveManager({store:wrapped,downloads:{},save:async()=>({id:9,state:'complete'})});await manager.download(f.b);await manager.settled(f.b.id);assert.equal(f.b.package.status,'cleanup-pending');assert.equal((await f.store.files(f.b.id)).length,2);
 fail=false;await manager.recover(f.b);assert.equal(f.b.package.status,'downloaded');assert.equal((await f.store.files(f.b.id)).length,0);
});

test('unclaimed ZIPs never evict any of the 30 most recent archived records', async () => {
  const {retainBatchHistory} = await import('../extension/archive.js');
  const pending = Array.from({length: 35}, (_, id) => ({id, archiveMode: 'zip', package: {status: 'ready'}}));
  const history = Array.from({length: 32}, (_, i) => ({id: 100 + i, archiveMode: 'zip', package: {status: 'downloaded'}}));
  history[2] = {id: 102, jobs: []};
  assert.deepEqual(retainBatchHistory([...pending, ...history]), [...pending, ...history.slice(0, 30)]);
});

test('incomplete latest receipts cannot be replaced by a report-only success',async()=>{
 const b={id:'missing',folder:'test',jobs:[{status:'done',folder:'now',files:[
  {filename:'before/photo.png',bytes:3},{filename:'now/photo.png',bytes:3},{filename:'now/text.txt',bytes:2}
 ]}]};
 const store=createArchiveStore('missing-'+crypto.randomUUID());
 const manager=createArchiveManager({store});
 await manager.stage(b.id,new Blob(['{}']),'report.json');
 await assert.rejects(manager.build(b),/暂存不完整/);
 assert.equal(b.jobs[0].status,'failed');
 assert.equal(b.package.status,'needs-build');
 assert.equal(await store.getPackage(b.id),undefined);
 await manager.build(b);
 assert.equal(b.package.status,'report-only');
 await manager.recover(b);
 assert.equal(b.package.status,'report-only');
 await manager.stage(b.id,new Blob(['12']),'now/text.txt');
 await manager.stage(b.id,new Blob(['1']),'now/photo.png');
 b.jobs[0].status='done';
 await assert.rejects(manager.build(b),/暂存不完整/);
 await manager.stage(b.id,new Blob(['123']),'now/photo.png');
 b.jobs[0].status='warning';
 await manager.build(b);
 assert.equal(b.package.status,'ready');
});

test('ZIP32 preflight counts UTF-8 paths, directory metadata, count and maximum size before reading blobs',async()=>{
 const {zip32Usage}=await import('../extension/core.js');
 const filename='图/长图.png';
 const overhead=22+30+46+new TextEncoder().encode(filename).length*2;
 const usage=bytes=>zip32Usage([{filename,bytes}]);
 assert.equal(usage(3).bytes,(await makeZip([{filename,blob:new Blob(['abc'])}])).size);
 assert.equal(usage(3*1024**3-overhead-1).nearLimit,false);
 assert.equal(usage(3*1024**3-overhead).nearLimit,true);
 assert.equal(usage(0xffffffff-overhead).tooLarge,false);
 assert.equal(usage(0xffffffff-overhead+1).tooLarge,true);
 assert.equal(zip32Usage(Array(65535).fill({filename,bytes:1})).tooMany,false);
 assert.equal(zip32Usage(Array(65536).fill({filename,bytes:1})).tooMany,true);
 let read=false;
 await assert.rejects(makeZip([{filename,blob:{size:0xffffffff-overhead+1,arrayBuffer:()=>{read=true;}}}]),/4 GB/);
 assert.equal(read,false);
});

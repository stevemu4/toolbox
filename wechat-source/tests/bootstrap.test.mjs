import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {validate} from '../extension/protocol.js';

test('a failed index read never initializes or writes an empty replacement',async()=>{
  const notice={textContent:''};
  globalThis.document={getElementById:()=>notice};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_,__,fn)=>fn({})}}});
  let db={archiveState:{batches:[{id:'old',status:'complete',jobs:[],requests:['request-old-1234567']}]}};
  let listen,reads=0,writes=0,broken=true;
  globalThis.chrome={
    runtime:{id:'local',onMessage:{addListener:fn=>{listen=fn}}},
    storage:{local:{
      get:async()=>{reads++;if(broken)throw Error('transient');return structuredClone(db)},
      set:async v=>{writes++;db=structuredClone(v)}
    }},
    downloads:{},tabs:{onRemoved:{addListener:()=>{}}},
    windows:{create:()=>new Promise(()=>{})}
  };
  await import('../extension/runner.js');
  const send=(type,extra={})=>new Promise(resolve=>listen({...(type==='ready'?{type}:validate({type,protocol:2,...extra})),target:'runner'},{id:'local'},r=>resolve(structuredClone(r))));
  const start=()=>send('start',{requestId:'request-new-1234567',text:'https://mp.weixin.qq.com/s/demo'});
  assert.equal((await send('ready')).ok,true);
  assert.match(notice.textContent,/transient/);
  assert.equal((await send('status')).ok,false);
  assert.equal((await start()).ok,false);
  assert.equal(writes,0);
  broken=false;
  assert.equal((await start()).ok,false);
  assert.equal((await send('status')).state.batches[0].id,'old');
  assert.equal(reads,3);
  const added=await start();
  assert.ok(added.ok);
  assert.deepEqual(db.archiveState.batches.map(b=>b.id),[added.batchId,'old']);
});

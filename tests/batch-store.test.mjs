import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {listBatches, draft, commitBatch, snapshot, findChoice} from '../public/assets/batch-store.js';

test('batch store prevents stale tab writes, including after removal',async()=>{
  const item = draft('测试','photos',['https://www.instagram.com/p/Photo/']);
  const saved = await commitBatch(item);
  assert.equal(saved.revision,1);
  const two = await Promise.allSettled(['甲','乙'].map(title=>commitBatch({...saved,title})));
  assert.equal(two.filter(r=>r.status==='fulfilled').length,1);
  const [changed]=await listBatches();
  assert.equal(changed.revision,2);
  await assert.rejects(commitBatch(saved,true),/另一页/);
  await commitBatch(changed,true);
  await assert.rejects(commitBatch(changed),/另一页/);
  assert.deepEqual(await listBatches(),[]);
});
test('photo restoration ignores expiring parameters but refuses a changed picture',()=>{
  const photo = {url:'https://demo.invalid/a.jpg?private=123',index:4,width:30,height:20,input:{checked:false}};
  const choices = [snapshot(photo)];
  assert.doesNotMatch(JSON.stringify(choices),/private|invalid/);
  assert.equal(findChoice(choices,snapshot({...photo,url:'https://demo.invalid/a.jpg?new=1'})).checked,false);
  for (const change of [{index:3},{height:1},{path:'/different.jpg'}]) {
    assert.equal(findChoice(choices,{...choices[0],...change}),undefined);
  }
});

test('a failed mixed import never leaves only its first entry',async()=>{
  const {createBatches}=await import('../public/assets/batch-store.js');
  const before=await listBatches();
  const item=draft('一次提交','photos',['https://www.instagram.com/p/Sample/']);
  await assert.rejects(createBatches([item,item]));
  assert.deepEqual(await listBatches(),before);
});

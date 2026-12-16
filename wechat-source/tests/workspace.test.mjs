import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {draftStorage, inspectDraft, needsAttention, readHandoff} from '../web/workspace.js';
import {validate} from '../extension/protocol.js';

test('batch preflight respects the extension limits and deduplicates normalized URLs', () => {
  const link = 'https://mp.weixin.qq.com/s/A';
  const inspect = text => {
    const d = inspectDraft(text);
    assert.equal(!d.error && Boolean(d.links.length), (() => {
      try { validate({protocol: 2, type: 'start', requestId: '0123456789abcdef', text}); return true; }
      catch { return false; }
    })());
    return d;
  };
  assert.deepEqual(inspect(link + '?from=home\n' + link).links, [link]);
  inspect(Array.from({length: 100}, (_, i) => link + i).join('\n'));
  inspect(Array.from({length: 101}, (_, i) => link + i).join('\n'));
  inspect(' '.repeat(100000) + link);
  inspect('不是链接');
  inspect('');
});

test('handoff accepts only a supported single article URL and clears the private fragment', () => {
  const article = 'https://mp.weixin.qq.com/s/ABC?from=home';
  function take(value, expected) {
    const href = 'https://tools.auspex-ai.cn/wechat/?lang=zh#url=' + encodeURIComponent(value);
    const history = {state: {a: 1}, replaceState(state, title, url) {
      assert.deepEqual(state, {a:1});
      assert.equal(url, 'https://tools.auspex-ai.cn/wechat/?lang=zh');
      this.called = true;
    }};
    assert.equal(readHandoff({href}, history), expected);
    assert.ok(history.called);
  }
  take(article, article.split('?')[0]);
  take('https://example.com/?jump=' + article, '');
  take('https://mp.weixin.qq.com/other', '');
  take('data:text/plain,' + article, '');
});

test('draft edits and idempotency keys remain available when browser storage is blocked', () => {
  const store = draftStorage(() => { throw Error('storage disabled'); });
  assert.equal(store.get('links'), null);
  store.set('pending','request-a');
  assert.equal(store.get('pending'),'request-a');
  store.remove('pending');
  assert.equal(store.get('pending'),null);
});

test('the attention filter includes waits, retries and checks', () => {
  for (const status of ['waiting','failed','warning','stopped']) assert.equal(needsAttention({status}), true);
  for (const status of ['queued','running','done']) assert.equal(needsAttention({status}), false);
});

test('local and hosted clients ship the same controller, styles and draft rules', async () => {
  for (const name of ['app.js', 'style.css', 'workspace.js', 'core.js', 'config.js']) {
    assert.equal(await readFile(new URL('../web/' + name, import.meta.url),'utf8'),
      await readFile(new URL('../../public/wechat/' + name, import.meta.url),'utf8'), name);
  }
});

test('draft conflict retains both inputs and current storage bypasses the stale tab cache',async()=>{
 const {mergeDrafts}=await import('../web/workspace.js');
 const data=new Map();
 const create=()=>draftStorage(()=>({getItem:key=>data.get(key),setItem:(key,v)=>data.set(key,v)}));
 const left=create(),right=create();
 left.set('links','A\nB');
 right.set('links','A\nC');
 assert.equal(left.current('links'),'A\nC');
 assert.equal(mergeDrafts(left.get('links'),left.current('links')),'A\nB\nC');
});

test('both ends agree on default retry scope and warnings require explicit recapture',async()=>{
 const {retryTarget}=await import('../extension/protocol.js');
 const {needsRetry}=await import('../web/workspace.js');
 for(const status of ['done','failed','warning','stopped','waiting']){
  assert.equal(needsRetry({status}),retryTarget({status}));
  assert.equal(retryTarget({status}),['failed','stopped'].includes(status));
  assert.equal(retryTarget({status},'warning'),status==='warning');
 }
 assert.throws(()=>validate({protocol:2,type:'retry',batchId:'test',requestId:'abcde12345-12345',scope:'all'}),/范围/);
});

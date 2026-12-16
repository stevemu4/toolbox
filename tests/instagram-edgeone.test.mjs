import test from 'node:test';
import assert from 'node:assert/strict';
import { makeInstagram } from '../server/instagram.mjs';
import { tryInstagramLease } from '../server/instagram-lease.mjs';

function memoryStore() {
  const values = new Map();
  return {
    values,
    async setJSON(key, value) { values.set(key, structuredClone(value)); },
    async get(key) { return structuredClone(values.get(key) ?? null); },
    async delete(key) { values.delete(key); },
    async list({ prefix, consistency, limit }) {
      assert.equal(consistency, 'strong');
      return { blobs: [...values.keys()].filter(k=>k.startsWith(prefix)).sort().slice(0,limit).map(key=>({key})) };
    },
  };
}

test('overlapping readers cannot both win, and a delayed release cannot remove a new holder', async () => {
  const store = memoryStore();
  let time = 100;
  const acquire = () => tryInstagramLease(store, {now:()=>time, lifetime:50});
  const wave = await Promise.all(Array.from({length:5}, acquire));
  const winners = wave.filter(Boolean);
  assert.ok(winners.length <= 1);
  for (const release of winners) await release();
  const first = await acquire();
  assert.ok(first);
  assert.equal(await acquire(), null);
  time += 51;
  const second = await acquire();
  assert.ok(second);
  await first();
  assert.equal(await acquire(), null);
  await second();
  assert.equal(store.values.size,0);
});

const origin='https://tools.auspex-ai.cn';
const parseRequest=code=>new Request(origin+'/api/instagram',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({url:'https://www.instagram.com/p/'+code+'/'})});
test('cold read, shared cache, bounded slot reuse and persistent upstream cooldown', async () => {
  const store=memoryStore();
  let calls=0;
  const url='https://test.cdninstagram.com/example.jpg';
  const fetcher=async()=>{
    calls++;
    const post={code:'Sample',media_type:1,image_versions2:{candidates:[{url,width:640,height:480}]}};
    return new Response('<script type="application/json">'+JSON.stringify({post})+'</script>',{headers:{'content-type':'text/html'}});
  };
  const handler=makeInstagram(store,fetcher);
  assert.equal((await (await handler(parseRequest('Sample'))).json()).upstreamRead,true);
  assert.equal((await (await makeInstagram(store,fetcher)(parseRequest('Sample'))).json()).cacheLayer,'edgeone-blob');
  assert.equal(calls,1);
  const old=store.values.get('catalog')[0];
  await store.setJSON('posts/'+old.slot,{code:'Replacement',photos:[{url}]});
  const image=new Request(origin+'/api/instagram?image='+encodeURIComponent(url));
  assert.equal((await handler(image)).status,403);
  old.until=0;
  assert.equal((await handler(image)).status,403);
  const blockedStore=memoryStore();
  const denied=makeInstagram(blockedStore,async()=>new Response(null,{status:429}));
  assert.equal((await denied(parseRequest('One'))).status,503);
  const after=makeInstagram(blockedStore,()=>assert.fail('should respect persisted cooldown'));
  assert.equal((await (await after(parseRequest('Two'))).json()).code,'BACKEND_COOLDOWN');
});

function fixture(code, url) {
  const post = {code,media_type:1,image_versions2:{candidates:[{url,width:640,height:480}]}};
  return new Response('<script type="application/json">'+JSON.stringify({post})+'</script>',{headers:{'content-type':'text/html'}});
}
const getImage = url => new Request(origin+'/api/instagram?image='+encodeURIComponent(url));

test('only confirmed expiry refreshes under the lease; a late prior failure cannot invalidate the replacement', async t => {
  const store = memoryStore();
  const first = 'https://test.cdninstagram.com/photo.jpg?v=1', next = first.replace('=1','=2');
  let calls = 0, status = 503;
  const handler = makeInstagram(store, async () => fixture('Sample', ++calls === 1 ? first : next));
  t.mock.method(globalThis,'fetch',async () => new Response(null,{status}));
  await handler(parseRequest('Sample'));
  for (const [result, reason] of [[503,'IMAGE_FETCH_FAILED'],[429,'IMAGE_PAUSED'],[403,'IMAGE_PAUSED']]) {
    status = result;
    assert.equal((await (await handler(getImage(first))).json()).code, reason);
    assert.equal((await (await handler(parseRequest('Sample'))).json()).upstreamRead, false);
  }
  assert.equal(calls,1);
  let deliver, start;
  const started = new Promise(resolve=>{start=resolve});
  globalThis.fetch.mock.mockImplementationOnce(async () => new Promise(resolve=>{deliver=resolve;start()}));
  const pending = handler(getImage(first));
  await started;
  status = 410;
  assert.equal((await (await handler(getImage(first))).json()).code,'IMAGE_EXPIRED');
  store.values.get('session').lastStart = 0; // Controlled inter-read gap.
  assert.equal((await (await handler(parseRequest('Sample'))).json()).photos[0].url,next);
  deliver(new Response(null,{status:410}));
  await pending;
  assert.equal((await (await handler(parseRequest('Sample'))).json()).upstreamRead, false);
  assert.equal((await handler(getImage(first))).status,403);
  globalThis.fetch.mock.mockImplementation(async () => new Response('ok',{headers:{'content-type':'image/jpeg'}}));
  assert.equal(await (await handler(getImage(next))).text(),'ok');
  assert.equal(calls,2);
});

test('same expired CDN URL after replacement does not repeatedly trigger upstream reads', async t => {
  const store = memoryStore(), url='https://test.cdninstagram.com/static.jpg';
  let calls = 0;
  const handler = makeInstagram(store, async () => { calls++; return fixture('A',url); });
  t.mock.method(globalThis,'fetch',async () => new Response(null,{status:404}));
  await handler(parseRequest('A'));
  await handler(getImage(url));
  store.values.get('session').lastStart = 0;
  await handler(parseRequest('A'));
  assert.equal((await (await handler(getImage(url))).json()).code,'IMAGE_UNCHANGED');
  await handler(parseRequest('A'));
  assert.equal(calls,2);
});

test('2/10/20 simultaneous requests yield at most one upstream reader, staggered retries reuse the result', async () => {
  for (const n of [2,10,20]) {
    const store = memoryStore();
    let calls = 0;
    const handler = makeInstagram(store, async () => {
      calls++;
      return fixture('Demo','https://test.cdninstagram.com/demo.jpg');
    });
    const first = await Promise.all(Array.from({length:n}, () => handler(parseRequest('Demo'))));
    assert(calls <= 1);
    for(const result of first) {
      if (result.ok) continue;
      assert.equal((await result.json()).code,'BUSY');
      const retry = await handler(parseRequest('Demo'));
      assert.equal(retry.status,200);
    }
    assert.equal(calls,1);
    assert.deepEqual([...store.values.keys()].filter(k=>k.startsWith('readers/')),[]);
  }
});

test('release failure reports a diagnostic but preserves committed results and does not unlock other readers', async t => {
  const store = memoryStore();
  const remove = store.delete;
  store.delete = async () => { throw Error('private data'); };
  const diagnostics = t.mock.method(console,'warn',()=>{});
  const handler = makeInstagram(store,async () => fixture('Demo','https://test.cdninstagram.com/demo.jpg'));
  assert.equal((await handler(parseRequest('Demo'))).status,200);
  assert.equal(diagnostics.mock.calls.length,2);
  assert(!JSON.stringify(diagnostics.mock.calls.map(c=>c.arguments)).includes('private'));
  assert.equal((await (await handler(parseRequest('Demo'))).json()).upstreamRead,false);
  assert.equal((await (await handler(parseRequest('Other'))).json()).code,'BUSY');
  store.delete = remove;
  const release = await tryInstagramLease(store,{now:()=>Date.now()+130000});
  assert.ok(release);
  await release();
  assert.deepEqual([...store.values.keys()].filter(k=>k.startsWith('readers/')),[]);
});

test('catalog commit failure still fails the request even if marker cleanup succeeds', async () => {
  const store = memoryStore(), write = store.setJSON;
  store.setJSON = async (k,v) => {if(k==='catalog') throw Error('write'); return write(k,v)};
  const handler = makeInstagram(store,async () => fixture('Demo','https://test.cdninstagram.com/demo.jpg'));
  assert.equal((await (await handler(parseRequest('Demo'))).json()).code,'STORAGE_UNAVAILABLE');
});

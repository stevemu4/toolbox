import test from 'node:test';
import assert from 'node:assert/strict';
import { relay } from '../server/edge.mjs';
import { pgStore } from '../infra/cloudbase/store.mjs';
const main = 'https://tools.auspex-ai.cn';
const env = {IG_KEY:'one',STATS_KEY:'two'};
const ok = () => Response.json({ok:true});
function invoke(path,opts,send,origin=main) {
  return relay({request:new Request(origin+path,opts),env},path.startsWith('/api/instagram')?'instagram':'analytics',send);
}
const post={method:'POST',headers:{origin:main,'content-type':'application/json'},body:'{"url":"照片"}'};

test('relay strips client credentials, preserves bytes and separates stages',async()=>{
  for (const [site,stage] of [[main,'prod'],['https://fiora-toolbox-dp123.edgeone.dev','preview']]) {
    const headers={...post.headers,origin:site,cookie:'s',authorization:'bad','x-toolbox-stage':'prod','x-toolbox-key':'a','eo-pages-host':'tools.auspex-ai.cn'};
    let call;
    const r=await invoke('/api/instagram',{...post,headers},(url,opts)=>{call=opts;return ok()},site);
    assert.equal(r.status,200);
    assert.equal(call.redirect,'manual');
    assert.deepEqual(call.headers,{'x-toolbox-key':'one','x-toolbox-stage':stage,'content-type':'application/json'});
    assert.equal(call.body,post.body);
  }
});
test('image URL only sent in authenticated body, responses stream',async()=>{
  const remote='https://a.cdninstagram.com/a?i=1&u=a%2Bb';
  let call;
  const r=await invoke('/api/instagram?image='+encodeURIComponent(remote),{},(url,opts)=>{
    call={url,opts};return new Response('123',{headers:{'content-type':'image/jpeg','set-cookie':'no'}})
  });
  assert.equal(call.url.includes('?'),false);
  assert.equal(call.opts.body,remote);
  assert.equal(call.opts.headers['x-toolbox-route'],'image');
  assert.equal(r.headers.get('set-cookie'),null);
  assert.equal(await r.text(),'123');
});
test('relay denies cross-origin, unknown routes, oversized bodies and respects privacy signals',async()=>{
  let calls=0;
  const send=()=>{calls++;return ok()};
  for (const [p,opts,status] of [
    ['/api/instagram',{...post,headers:{origin:'https://example.com'}},403],
    ['/api/analytics/collect',{...post,headers:{}},403],
    ['/api/analytics/other',post,405],
    ['/api/instagram',{...post,body:'a'.repeat(4097)},413],
    ['/api/analytics/collect',{...post,headers:{...post.headers,'sec-gpc':'1'}},200]
  ])assert.equal((await invoke(p,opts,send)).status,status);
  assert.equal(calls,0);
});
test('only report forwards viewer auth and approved days',async()=>{
  for(const path of ['/api/analytics/report?days=30','/api/analytics/collect']){
    let call;
    const report=path.includes('/report');
    const req={...report?{}:post,headers:{...post.headers,authorization:'Bearer test'}};
    await invoke(path,req,(u,o)=>{call=o;return ok()});
    assert.equal(call.headers['x-toolbox-key'],'two');
    assert.equal(call.headers['x-toolbox-viewer'],report?'Bearer test':undefined);
    assert.equal(call.headers['x-toolbox-days'],report?'30':undefined);
  }
});
test('Postgres treats only unique violations as immutable write conflicts',async()=>{
  for(const code of ['23505','DATABASE_23505','42501']){
    const db={from:()=>({insert:async()=>({error:{code}})})};
    await assert.rejects(pgStore(db,'preview').set('k','1',{onlyIfNew:true}),{code:code.endsWith('23505')?'PRECONDITION_FAILED':code});
  }
});

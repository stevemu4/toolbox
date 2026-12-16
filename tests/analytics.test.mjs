import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { makeAnalytics, dayKey, publicOrigin, hashAdminSecret } from '../server/analytics.mjs';
import { adminHash as defaultAdminHash } from '../server/analytics-config.mjs';
const time = Date.parse('2026-10-15T10:00:00Z'), secret = 'test-secret';
function setup() {
  const data = new Map();
  const store = { async get(k) { return JSON.parse(data.get(k) ?? "null"); }, async list({ prefix, limit = Infinity }) { return { blobs: [...data.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit).map(key => ({ key })) }; }, async set(k,v,{onlyIfNew}) { if(onlyIfNew && data.has(k)) throw Object.assign(new Error(),{code:'PRECONDITION_FAILED'}); data.set(k,v); } };
  const api = makeAnalytics(store,{adminHash:createHash('sha256').update(secret).digest('hex'), now:()=>time});
  const collect = (visitor,events,headers={}) => api(new Request('https://tools.auspex-ai.cn/api/analytics/collect',{method:'POST',headers:{Origin:'https://tools.auspex-ai.cn','Content-Type':'application/json',...headers},body:JSON.stringify({visitor,events})}));
  const report = (days=7, token=secret) => api(new Request(`https://tools.auspex-ai.cn/api/analytics/report?days=${days}`,{headers:{Authorization:'Bearer '+token}}));
  return {data,api,collect,report,store};
}
const e=(type='pageview',path='/',at=time)=>({type,path,at,id:randomUUID()});
test('page views count separately; visitors deduplicate across pages/days; concurrent retries are idempotent',async()=>{
 const t=setup(),v=randomUUID(),a=e(), b=e('pageview','/network/'), yesterday=e('pageview','/',time-3600000*20);
 await Promise.all([t.collect(v,[a,b]),t.collect(v,[a,b])]); await t.collect(v,[yesterday]); await t.collect(randomUUID(),[e()]);
 const r=await (await t.report()).json(); assert.equal(r.totals.pageviews,4);assert.equal(r.totals.visitors,2);assert.equal(r.pages.find(p=>p.path==='/').pageviews,3);assert.equal(r.daily.length,7);assert.equal(r.partial,false);
});
test('speed outcomes remain separate and unrelated sensitive fields are discarded',async()=>{
 const t=setup(),v=randomUUID(); const events=['speed_start','speed_complete','speed_failed','speed_cancel'].map(x=>({...e(x,'/network/'),ip:'203.0.113.5',speed:50,label:'private'}));
 assert.equal((await t.collect(v,events)).status,200);const r=await(await t.report()).json();assert.deepEqual(r.totals,{visitors:0,pageviews:0,starts:1,completed:1,failed:1,cancelled:1});const stored=JSON.stringify([...t.data]);assert(!stored.includes(v));assert(!stored.includes('203.0.113'));assert(!stored.includes('private'));
});
test('private report is fail-closed and range is bounded',async()=>{
 const t=setup();assert.equal((await t.report(7,'wrong')).status,401);assert.equal((await t.report(1000)).status,400);const noConfig=makeAnalytics({});assert.equal((await noConfig(new Request('https://tools.auspex-ai.cn/api/analytics/report'))).status,503);
});
test('reject foreign origin, oversized bodies, unknown paths/types, invalid timestamps and IDs',async()=>{
 const t=setup(),v=randomUUID();assert.equal((await t.collect(v,[e()],{Origin:'https://evil.example'})).status,403);
 for(const event of [e('other'),e('pageview','/?secret=x'),e('pageview','/stats/'),e('speed_start','/'),e('pageview','/',time-2*86400000),{...e(),id:'bad'}, {...e(),padding:'x'.repeat(9000)}]) assert.equal((await t.collect(v,[event])).status,400);
 assert.equal(t.data.size,0);
});
test('DNT and GPC do not write any events; browser cap applies',async()=>{
 const t=setup(),v=randomUUID();await t.collect(v,[e()],{dnt:'1'});await t.collect(v,[e()],{'sec-gpc':'1'});assert.equal(t.data.size,0);
 for(let i=0;i<10;i++)await t.collect(v,Array.from({length:20},()=>e()));assert.equal((await t.collect(v,[e()])).status,429);
});
test('Shanghai day boundary',()=>{assert.equal(dayKey(Date.parse('2026-10-15T16:00:00Z')),'2026-10-16');});
test('EdgeOne internal URL uses only allowlisted eo-pages-host; preview and production stay separate',async()=>{
 const req=(host)=>new Request('http://internal-runtime/api/analytics/collect',{headers:{'eo-pages-host':host}});
 assert.equal(publicOrigin(req('tools.auspex-ai.cn')),'https://tools.auspex-ai.cn');
 assert.equal(publicOrigin(req('fiora-toolbox-dpo1d16bfowj.edgeone.dev')),'https://fiora-toolbox-dpo1d16bfowj.edgeone.dev');
 assert.equal(publicOrigin(req('evil.example')),null);
 const t=setup();assert.equal((await t.collect(randomUUID(),[e()],{'eo-pages-host':'tools.auspex-ai.cn'})).status,200);
 assert.equal((await t.collect(randomUUID(),[e()],{'eo-pages-host':'evil.example'})).status,403);
});
test('EdgeOne parsed JSON adapter reads bounded raw bytes, rejecting oversized payloads',async()=>{
 const t=setup();const body={visitor:randomUUID(),events:[e()]};
 const adapted={url:'http://internal-runtime/api/analytics/collect',method:'POST',headers:new Headers({'eo-pages-host':'tools.auspex-ai.cn',origin:'https://tools.auspex-ai.cn'}),body,_rawBodyBuffer:Buffer.from(JSON.stringify(body))};
 assert.equal((await t.api(adapted)).status,200);
 assert.equal((await t.api({...adapted,_rawBodyBuffer:Buffer.from('x'.repeat(8193))})).status,400);
});

test('wechat pageview counts without retaining article links or titles',async()=>{
 const t=setup(),visitor=randomUUID();
 const event={...e('pageview','/wechat/'),articleUrl:'https://mp.weixin.qq.com/s/private-sample',title:'private article title'};
 assert.equal((await t.collect(visitor,[event])).status,200);
 const report=await(await t.report()).json();
 assert.equal(report.pages.find(p=>p.path==='/wechat/').pageviews,1);
 assert(!JSON.stringify([...t.data]).includes('private'));
 assert.equal((await t.collect(visitor,[e('pageview','/wechat/?article=private')])).status,400);
});

test('cross-day event quota cannot be bypassed with yesterday timestamps', async () => {
  const t = setup(), visitor = randomUUID();
  const yesterdayAt = time - 20 * 3600000;
  for (let i = 0; i < 10; i++) {
    const res = await t.collect(visitor, Array.from({ length: 20 }, () => e('pageview', '/', yesterdayAt)));
    assert.equal(res.status, 200);
  }
  const blocked = await t.collect(visitor, [e('pageview', '/', yesterdayAt)]);
  assert.equal(blocked.status, 429);
});

test('scrypt admin hash, fail-closed default config, and brute-force throttle work', async () => {
  assert.equal(defaultAdminHash, '');
  const data = new Map();
  const store = {
    async list({ prefix, limit = Infinity }) {
      return { blobs: [...data.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit).map(key => ({ key })) };
    },
    async get(k) { return JSON.parse(data.get(k) ?? 'null'); },
    async set(k, v) {
      if(data.has(k))throw Object.assign(Error(),{code:'PRECONDITION_FAILED'});
      data.set(k, v);
    },
  };
  let clock = time;
  const scryptHash = hashAdminSecret('strong-passphrase-123');
  const api = request => makeAnalytics(store, { adminHash: scryptHash, now: () => clock })(request);
  const ok = await api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1', {
    headers: { Authorization: 'Bearer strong-passphrase-123' },
  }));
  assert.equal(ok.status, 200);
  for (let i = 0; i < 10; i++) {
    const bad = await api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1', {
      headers: { Authorization: 'Bearer wrong' },
    }));
    assert.equal(bad.status, 401);
  }
  const throttled = await api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1', {
    headers: { Authorization: 'Bearer strong-passphrase-123' },
  }));
  assert.equal(throttled.status, 429);
  clock += 5 * 60 * 1000 + 1;
  const recovered = await api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1', {
    headers: { Authorization: 'Bearer strong-passphrase-123' },
  }));
  assert.equal(recovered.status, 200);
});

test('report traverses paginated store.list cursors without silent truncation', async () => {
  const keys = Array.from({ length: 5 }, (_, i) => `events/${dayKey(time)}/v${i}/pageview/home/${randomUUID()}`);
  const store = {
    async list({ prefix, cursor }) {
      const matching = keys.filter(k => k.startsWith(prefix));
      const start = cursor ? Number(cursor) : 0;
      const slice = matching.slice(start, start + 2).map(key => ({ key }));
      const next = start + 2 < matching.length ? String(start + 2) : null;
      return { blobs: slice, cursor: next, hasMore: !!next };
    },
  };
  const api = makeAnalytics(store, { adminHash: hashAdminSecret('pw'), now: () => time });
  const res = await api(new Request('https://tools.auspex-ai.cn/api/analytics/report?days=1', {
    headers: { Authorization: 'Bearer pw' },
  }));
  const report = await res.json();
  assert.equal(report.totals.pageviews, 5);
  assert.equal(report.totals.visitors, 5);
  assert.equal(report.partial, false);
});

test('concurrent batches respect legacy daily quota and a full day accepts retries', async () => {
  const t = setup(), visitor = randomUUID();
  const visitorHash = createHash('sha256').update('toolbox-analytics-v1:' + visitor).digest('hex').slice(0,32);
  const prefix = `events/${dayKey(time)}/${visitorHash}/pageview/home/`;
  for (let i=0; i<198; i++) t.data.set(prefix + randomUUID(), '1');
  const batches = [[e(), e()], [e(), e()]];
  const results = await Promise.all(batches.map(batch => t.collect(visitor, batch)));
  assert.deepEqual(results.map(r=>r.status).sort(), [200,429]);
  assert.equal((await t.collect(visitor,batches[results.findIndex(r=>r.ok)])).status,200);
  assert.equal((await (await t.report(1)).json()).totals.pageviews,200);
});

test('mixed-day batches never sacrifice a valid day to another partition’s quota, in either order', async () => {
  for (const reverse of [false, true]) {
    const t = setup(), visitor = randomUUID(), yesterday = time - 20 * 3600000;
    const past = () => e('pageview', '/', yesterday);
    for (let n = 0; n < 10; n++) assert.equal((await t.collect(visitor, Array.from({length: 20}, past))).status, 200);
    const batch = [past(), e()];
    if (reverse) batch.reverse();
    for (const attempt of [batch, [...batch].reverse()]) {
      const result = await t.collect(visitor, attempt);
      assert.equal(result.status, 429);
      const { partitions } = await result.json();
      assert.deepEqual(partitions, [
        { date: dayKey(yesterday), accepted: 0, limited: 1, unconfirmed: 0 },
        { date: dayKey(time), accepted: 1, limited: 0, unconfirmed: 0 },
      ]);
      const report = await (await t.report()).json();
      assert.deepEqual(report.daily.slice(-2).map(d => d.pageviews), [200, 1]);
      assert.equal(report.totals.visitors, 1);
    }
  }
});

test('one unavailable day returns retryable status and does not undo the other day', async () => {
  const t = setup(), visitor = randomUUID(), yesterday = time - 20 * 3600000;
  const list = t.store.list;
  t.store.list = options => {
    if (options.prefix.startsWith('quota/' + dayKey(yesterday))) throw Error('unavailable');
    return list(options);
  };
  const batch = [e('pageview', '/', yesterday), e()];
  const partial = await t.collect(visitor, batch);
  assert.equal(partial.status, 503);
  assert.deepEqual((await partial.json()).partitions, [
    { date: dayKey(yesterday), accepted: 0, limited: 0, unconfirmed: 1 },
    { date: dayKey(time), accepted: 1, limited: 0, unconfirmed: 0 },
  ]);
  t.store.list = list;
  assert.equal((await t.collect(visitor, batch)).status, 200);
  assert.equal((await (await t.report()).json()).totals.pageviews, 2);
});

test('a clock ten seconds fast preserves the event day across a midnight retry', async () => {
  const t = setup();
  let stamp = Date.parse('2026-12-10T15:59:55Z');
  const visitor = randomUUID();
  const api = makeAnalytics(t.store, { now: () => stamp });
  const post = events => api(new Request('https://tools.auspex-ai.cn/api/analytics/collect', {
    method: 'POST', headers: { origin: 'https://tools.auspex-ai.cn' },
    body: JSON.stringify({ visitor, events }),
  }));
  const start = e('speed_start', '/network/', stamp);
  const ahead = e('pageview', '/', stamp + 10000);
  const past = e('pageview', '/', stamp - 10000);
  assert.equal((await post([start, ahead, past])).status, 200);
  stamp += 12000;
  assert.equal((await post([ahead, past, start, { ...start, type: 'speed_complete', at: stamp }])).status, 200);
  const keys = [...t.data.keys()].filter(k => k.startsWith('events/'));
  assert.equal(keys.length, 4);
  assert.equal(keys.filter(k => k.includes('2026-12-11')).length, 2);
  assert.ok(keys.some(k => k.startsWith('events/2026-12-11/') && k.endsWith(ahead.id)));
});

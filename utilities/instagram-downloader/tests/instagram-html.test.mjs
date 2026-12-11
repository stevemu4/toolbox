import test from 'node:test';
import assert from 'node:assert/strict';
import {balancedJSON, mediaFromHTML, htmlMarkers, lsdToken} from '../lib/instagram-html.js';
import {denialDetails, normalize} from '../lib/instagram.js';
import {probe} from '../lib/instagram-probe.js';

const cdn = n => `https://scontent-a.cdninstagram.com/v/${n}.jpg?sig=SECRETSIG`;
const photo = n => ({media_type: 1, image_versions2: {candidates: [{url: cdn(n + 's'), width: 320, height: 320}, {url: cdn(n), width: 1440, height: 1800}]}});
const v1 = (code, media, declared = media.length) => ({items: [{code, media_type: 8, carousel_media_count: declared, user: {username: 'tester'}, carousel_media: media}]});
const sjs = obj => `<html><head><meta property="og:image" content="${cdn('cover')}"></head><body><script type="application/json" data-sjs>{"require":[["ScheduledServerJS","handle",null,[{"__bbox":{"result":{"data":{"xdt_api__v1__media__shortcode__web_info":${JSON.stringify(obj)}}}}}]]],"x":"LSD",[],{"token":"LSDSECRET"}}</script></body></html>`;

test('balancedJSON ignores braces inside strings and handles string values', () => {
  assert.deepEqual(balancedJSON('x {"a":"}{]","b":[1,{"c":2}]} tail', 2), {a: '}{]', b: [1, {c: 2}]});
  assert.equal(balancedJSON(' "a\\"b" ', 0), 'a"b');
  assert.equal(balancedJSON('{"open": 1', 0), undefined);
});

test('HTML web_info carousel: complete, original indices, largest size, videos skipped', () => {
  const html = sjs(v1('AAA', [photo(1), {media_type: 2}, photo(3)]));
  const r = mediaFromHTML(html, 'AAA');
  assert.equal(r.source, 'html:web_info'); assert.equal(r.complete, true);
  assert.deepEqual(r.photos.map(p => p.index), [1, 3]); assert.equal(r.photos[0].width, 1440); assert.equal(r.skippedVideos, 1);
  assert.equal(htmlMarkers(html).webInfo, 1); assert.equal(lsdToken(html), 'LSDSECRET');
});

test('HTML that declares more items than it carries is marked incomplete', () => {
  assert.equal(mediaFromHTML(sjs(v1('AAA', [photo(1)], 7)), 'AAA').complete, false);
});

test('HTML for a different shortcode is not accepted', () => {
  assert.equal(mediaFromHTML(sjs(v1('OTHER', [photo(1)])), 'AAA'), null);
});

test('cover-only page (og:image, no data) yields nothing', () => {
  const html = `<html><meta property="og:image" content="${cdn('cover')}"><a href="/accounts/login/">Log in</a></html>`;
  assert.equal(mediaFromHTML(html, 'AAA'), null);
  const m = htmlMarkers(html); assert.equal(m.ogImage, 1); assert.equal(m.loginWall, true); assert.equal(m.webInfo, 0);
});

test('embed contextJSON (escaped legacy shortcode_media sidecar) parses in order', () => {
  const media = {shortcode: 'EMB', owner: {username: 'tester'}, edge_sidecar_to_children: {edges: [
    {node: {is_video: false, display_url: cdn('e1'), dimensions: {width: 1080, height: 1350}, display_resources: [{src: cdn('e1s'), config_width: 640, config_height: 800}]}},
    {node: {is_video: true}},
    {node: {is_video: false, display_url: cdn('e3'), dimensions: {width: 1080, height: 1080}}}]}};
  const html = `<script>window.__x = {"contextJSON":${JSON.stringify(JSON.stringify({context: {}, gql_data: {shortcode_media: media}}))}};</script>`;
  const r = mediaFromHTML(html, 'EMB');
  assert.equal(r.source, 'embed:contextJSON'); assert.equal(r.complete, null);
  assert.deepEqual(r.photos.map(p => [p.index, p.width]), [[1, 1080], [3, 1080]]);
});

test('non-CDN image hosts are rejected by the parser', () => {
  const bad = v1('AAA', [{media_type: 1, image_versions2: {candidates: [{url: 'https://evil.test/a.jpg', width: 9, height: 9}]}}]);
  assert.throws(() => mediaFromHTML(sjs(bad), 'AAA'));
});

test('"Please wait" plus require_login is classified separately from plain throttling', async () => {
  const both = await denialDetails(new Response('{"message":"Please wait a few minutes before you try again.","require_login":true,"status":"fail"}'));
  assert.equal(both.reason, 'wait_login'); assert.equal(both.flags.requireLogin, true);
  assert.equal((await denialDetails(new Response('Please wait a few minutes before you try again.'))).reason, 'throttled');
});

test('GraphQL completeness: carousel_media_count mismatch sets complete=false', () => {
  const data = {data: {xdt_api__v1__media__shortcode__web_info: v1('AAA', [photo(1), photo(2)], 7)}};
  const post = normalize(data, 'AAA'); assert.equal(post.complete, false); assert.equal(post.declaredCount, 7);
  assert.equal(normalize({data: {xdt_api__v1__media__shortcode__web_info: v1('AAA', [photo(1)])}}, 'AAA').complete, true);
});

test('GraphQL 200 with null data carries a normalize diagnostic', () => {
  try { normalize({data: {xdt_api__v1__media__shortcode__web_info: null}}, 'AAA'); assert.fail(); }
  catch (e) { assert.equal(e.diagnostic.stage, 'normalize'); assert.deepEqual(e.diagnostic.dataKeys, ['xdt_api__v1__media__shortcode__web_info']); }
});

test('consecutive denials escalate the backoff 60 → 300 seconds', async () => {
  const {getPost,STRATEGY} = await import('../lib/instagram.js?backoff-test');
  STRATEGY.splice(0,STRATEGY.length,'graphql');
  const fake = async url => url.endsWith('.com/') ? new Response('', {headers: {'set-cookie': 'csrftoken=t'}}) : new Response('{"message":"Please wait a few minutes"}', {status: 401});
  const realNow = Date.now; let offset = 0; Date.now = () => realNow() + offset;
  try {
    await assert.rejects(getPost('B1', fake), e => e.retryAfter === 60);
    offset = 61_000;
    await assert.rejects(getPost('B2', fake), e => e.retryAfter === 300);
  } finally { Date.now = realNow; }
});

test('STRATEGY html route uses one request and accepts only complete results', async () => {
  const mod = await import('../lib/instagram.js?html-strategy');
  mod.STRATEGY.splice(0, mod.STRATEGY.length, 'html', 'graphql');
  let calls = 0;
  const ok = async () => { calls++; return new Response(sjs(v1('HTMLOK', [photo(1), photo(2)])), {headers: {'content-type': 'text/html; charset=utf-8'}}); };
  const post = await mod.getPost('HTMLOK', ok);
  assert.equal(calls, 1); assert.equal(post.source, 'html:web_info'); assert.equal(post.photos.length, 2);
  // Incomplete HTML falls through to GraphQL (home + post = 2 more requests).
  calls = 0;
  const partial = async (url) => { calls++; if (url.includes('/p/')) return new Response(sjs(v1('PART', [photo(1)], 5)), {headers: {'content-type': 'text/html'}});
    if (url.endsWith('.com/')) return new Response('', {headers: {'set-cookie': 'csrftoken=t'}});
    return Response.json({data: {xdt_api__v1__media__shortcode__web_info: v1('PART', [photo(1), photo(2), photo(3), photo(4), photo(5)])}}); };
  const full = await mod.getPost('PART', partial);
  assert.equal(calls, 3); assert.equal(full.source, 'graphql'); assert.equal(full.photos.length, 5); assert.equal(full.complete, true);
});

test('modern renamed JSON query wrappers are parsed by exact shortcode, never script execution',()=>{
 const item=v1('NEW',[photo(1),photo(2)]);
 const html='<script type="application/json">'+JSON.stringify({require:[{__bbox:{result:{data:{renamed_query:item}}}}]})+'</script>';
 const r=mediaFromHTML(html,'NEW');assert.equal(r.complete,true);assert.equal(r.photos.length,2);
 assert.equal(mediaFromHTML(html,'OTHER'),null);
});
test('modern display_uri with dimensionless candidates is usable but total remains unknown',()=>{
 const item={code:'NEW',media_type:8,carousel_media:[{media_type:1,original_width:4096,original_height:4096,display_uri:cdn('original'),image_versions2:{candidates:[{url:cdn('small')}]}}]};
 const html='<script type="application/json">'+JSON.stringify({data:{renamed:item}})+'</script>';
 const r=mediaFromHTML(html,'NEW');assert.equal(r.complete,null);assert.equal(r.photos.length,1);assert.equal(r.photos[0].url,cdn('original'));assert.equal(r.photos[0].dimensionsSource,'original');
});
test('dimensionless candidates prefer supplied unscaled image over display thumbnail',()=>{
 const item={code:'HIRES',media_type:8,carousel_media:[{media_type:1,original_width:4096,original_height:4096,display_uri:cdn('thumb'),image_versions2:{candidates:[{url:cdn('small')+'&stp=dst-jpg_e35_s320x320_tt6'},{url:cdn('full')+'&stp=dst-jpg_e35_tt6'}]}}]};
 const r=mediaFromHTML('<script type="application/json">'+JSON.stringify(item)+'</script>','HIRES');
 assert.equal(r.photos[0].url,cdn('full')+'&stp=dst-jpg_e35_tt6');assert.equal(r.photos[0].width,4096);assert.equal(r.complete,null);
});
test('opt-in HTML route accepts usable page data without claiming verified total',async()=>{
 const {getPost,STRATEGY}=await import('../lib/instagram.js?default-html');STRATEGY.splice(0,STRATEGY.length,'html','graphql');let calls=0;
 const item={code:'PAGE',media_type:8,carousel_media:[photo(1),photo(2)]};
 const data=await getPost('PAGE',async()=>{calls++;return new Response('<script type="application/json">'+JSON.stringify(item)+'</script>',{headers:{'content-type':'text/html'}});});
 assert.equal(calls,1);assert.equal(data.photos.length,2);assert.equal(data.complete,null);
});
test('page denial stops the opt-in strategy before GraphQL',async()=>{
 const {getPost,STRATEGY}=await import('../lib/instagram.js?deny-html');STRATEGY.splice(0,STRATEGY.length,'html','graphql');let calls=0;
 await assert.rejects(getPost('DENIED',async()=>{calls++;return new Response('Please wait',{status:429});}),e=>e.stopBatch===true);assert.equal(calls,1);
});
test('known carousel cover without its child list is never a complete single photo',()=>{
 const html='<script type="application/json">'+JSON.stringify({shortcode_media:{shortcode:'AAA',__typename:'GraphSidecar',display_url:'https://scontent.cdninstagram.com/cover.jpg',dimensions:{width:100,height:100}}})+'</script>';
 assert.equal(mediaFromHTML(html,'AAA'),null);
});
test('complete=null candidate outranks truncated complete=false candidate even with fewer items', () => {
  const validUnknownTotal = { code: 'RANK', media_type: 8, carousel_media: [photo(1), photo(2)] };
  const brokenLarger = { code: 'RANK', media_type: 8, carousel_media_count: 6, carousel_media: [photo(1), photo(2), photo(3)] };
  const html = `<script type="application/json">${JSON.stringify(brokenLarger)}</script><script type="application/json">${JSON.stringify(validUnknownTotal)}</script>`;
  const r = mediaFromHTML(html, 'RANK');
  assert.equal(r.complete, null);
  assert.equal(r.photos.length, 2);
});

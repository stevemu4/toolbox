import {readText, cookieNames as allCookieNames} from './instagram-io.js';
import {mediaFromHTML} from './instagram-html.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const cache = new Map();
const MAX_IMAGE = 24 * 1024 * 1024;
let blockedUntil = 0, denialStreak = 0;
// HTML navigation remains an opt-in experiment: one cloud success was followed
// by a real API denial. Do not enable it by default without repeated acceptance.
export const STRATEGY = ['graphql'];
const BACKOFF = [60, 300, 900]; // seconds; escalates on consecutive denials, resets on success

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return controller.signal;
}

export function shortcode(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 Instagram 帖子链接。'); }
  const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname) || url.username || url.password || url.port || !match) {
    throw new Error('只支持 instagram.com 的帖子链接，请勿粘贴账号主页或分享短链。');
  }
  return match[1];
}

export function imageURL(value) {
  const url = new URL(value);
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['.cdninstagram.com', '.fbcdn.net'].some(suffix => host.endsWith(suffix))) {
    throw new Error('照片地址无效，请重新解析帖子。');
  }
  return url.href;
}

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders}});
}

function failure(message, status = 502) { return Object.assign(new Error(message), {status}); }

export function anonymousCookies(headers) {
  let values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (!values.length && typeof headers.getAll === 'function') values = headers.getAll('Set-Cookie');
  if (!values.length) values = [headers.get('set-cookie') || ''];
  const cookies = new Map();
  for (const value of values) for (const part of value.split(/,(?=\s*[\w-]+=)/)) {
    const pair = part.trim().split(';')[0];
    const match = pair.match(/^(csrftoken|mid|ig_did|ig_nrcb)=(.*)$/);
    if (match && match[2]) cookies.set(match[1], match[2]);
  }
  return {cookie: [...cookies].map(([key,value])=>`${key}=${value}`).join('; '), csrf: cookies.get('csrftoken') || '', names:[...cookies.keys()]};
}

export async function denialReason(response) { return (await denialDetails(response)).reason; }

// Fixed category plus fixed boolean flags; never the raw upstream text.
export async function denialDetails(response) {
  const reader = response.body?.getReader();
  if (!reader) return {reason:'empty',flags:{}};
  let text = '', size = 0;
  try {
    const decoder = new TextDecoder();
    while (size < 8192) {
      const {done,value} = await reader.read(); if (done) break;
      const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer,value.byteOffset,value.byteLength) : new Uint8Array(value);
      text += decoder.decode(bytes.subarray(0,8192-size),{stream:true}); size += bytes.byteLength;
    }
  } catch { return {reason:'unreadable',flags:{}}; }
  finally { await reader.cancel().catch(()=>{}); }
  const flags = {
    requireLogin: /"require_login"\s*:\s*true/.test(text),
    spam: /"spam"\s*:\s*true/.test(text),
    pleaseWait: /please wait|try again later/i.test(text),
    tooMany: /too many|rate.limit/i.test(text)
  };
  // Return only a fixed category; raw upstream text can contain private data.
  let reason;
  if (/csrf/i.test(text)) reason = 'csrf';
  // "Please wait" together with require_login is how Instagram commonly rejects
  // anonymous clients it distrusts; it is not proof of a short per-IP rate limit.
  else if (flags.requireLogin && (flags.pleaseWait || flags.tooMany)) reason = 'wait_login';
  else if (flags.pleaseWait || flags.tooMany) reason = 'throttled';
  else if (/checkpoint|challenge_required|challenge_url/i.test(text)) reason = 'verification';
  else if (flags.requireLogin || /login_required|login required|not logged|log in/i.test(text)) reason = 'login';
  else reason = /<html|<!doctype/i.test(text) ? 'html' : 'other';
  return {reason, flags};
}

async function boundedJSON(response) {
  if (!response.ok) {
    if ([401, 403, 429].includes(response.status)) throw Object.assign(failure('Instagram 暂时拒绝了请求，可能需要登录或稍后再试。', 503), {diagnostic:{stage:'post',upstreamStatus:response.status}});
    throw Object.assign(failure('暂时无法获取帖子，请稍后重试。'), {diagnostic:{stage:'post',upstreamStatus:response.status,contentType:response.headers.get('content-type')}});
  }
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) { await reader.cancel(); throw failure('帖子数据过大，无法解析。'); }
      // EdgeOne readers return ArrayBuffer; Node readers return Uint8Array.
      const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
      chunks.push(bytes);
    }
    const all = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(all));
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(failure('Instagram 返回了验证页面，当前无法读取这个帖子。', 503), {diagnostic:{stage:'decode',upstreamStatus:response.status,contentType:response.headers.get('content-type'),bytes:size}});
  }
}

export function normalize(data, code) {
  const web = data?.data?.xdt_api__v1__media__shortcode__web_info;
  const post = web?.items?.[0];
  if (!post || post.code !== code) throw Object.assign(failure('无法读取帖子。请检查链接是否有效、帖子是否公开，或稍后重试。', 503),
    {diagnostic:{stage:'normalize',dataKeys:data?.data?Object.keys(data.data).slice(0,5):[],items:web?.items?.length ?? null,errors:Array.isArray(data?.errors)?data.errors.length:0,codeMatch:post?post.code===code:null}});
  const media = post.media_type === 8 ? post.carousel_media : [post];
  if (!Array.isArray(media) || media.length > 100) throw Object.assign(failure('无法识别这个帖子的图片格式。'),{diagnostic:{stage:'normalize',mediaType:post.media_type,hasCarousel:Array.isArray(post.carousel_media)}});
  const declaredCount = post.media_type === 8 ? (post.carousel_media_count ?? null) : 1;
  const photos = media.flatMap((item, i) => {
    if (item.media_type !== 1) return [];
    const candidates = (item.image_versions2?.candidates || []).filter(p => p.url && p.width > 0 && p.height > 0).sort((a,b) => b.width * b.height - a.width * a.height);
    const best = candidates[0];
    if (!best) throw failure('部分照片信息缺失，请稍后重试。');
    return [{index: i + 1, width: best.width, height: best.height, url: imageURL(best.url)}];
  });
  // complete=false means Instagram declared more carousel items than it returned.
  return {code, url: `https://www.instagram.com/p/${code}/`, author: post.user?.username || '', photos, skippedVideos: media.filter(m => m.media_type === 2).length,
    declaredCount, complete: declaredCount == null ? null : Number.isInteger(declaredCount) && declaredCount === media.length, source: 'graphql'};
}

export async function getPost(code, fetcher = fetch) {
  const previous = cache.get(code);
  if (previous && previous.until > Date.now()) return previous.value;
  if (blockedUntil > Date.now()) throw Object.assign(failure('在线服务正在暂停请求，请稍后再试。等待结束并不保证 Instagram 已解除限制。',429),{code:'RATE_LIMITED',stopBatch:true,retryAfter:Math.ceil((blockedUntil-Date.now())/1000)});
  let value;
  for (const route of STRATEGY) {
    value = route === 'html' ? await getPostFromHTML(code, fetcher) : await getPostFromGraphQL(code, fetcher);
    if (value) break;
  }
  if (!value) throw failure('无法读取帖子。请检查链接是否有效、帖子是否公开，或稍后重试。', 503);
  if (value.complete === false) throw Object.assign(failure('Instagram 返回的照片不完整，请稍后再试。',502),{code:'INCOMPLETE_MEDIA'});
  denialStreak = 0;
  if (cache.size >= 50) cache.delete(cache.keys().next().value);
  cache.set(code, {value, until:Date.now() + 5 * 60 * 1000});
  return value;
}

const setCookieNames = allCookieNames;

function pathOf(url) { try { return new URL(url).pathname; } catch { return undefined; } }

// Accept usable page media, retaining unknown completeness when no total is declared.
export async function getPostFromHTML(code, fetcher = fetch) {
  const response = await fetcher(`https://www.instagram.com/p/${code}/`, {redirect:'follow', signal: timeoutSignal(20000), headers:{'User-Agent':USER_AGENT,'Accept-Language':'en-US,en;q=0.9','Accept':'text/html','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Sec-Fetch-Site':'none'}});
  const diagnostic = {stage:'html',upstreamStatus:response.status,redirected:!!response.redirected,finalPath:pathOf(response.url)};
  if ([401,403,429].includes(response.status) || /^\/(accounts\/login|challenge|checkpoint)/.test(pathOf(response.url)||'')) {
    if (response.body) await response.body.cancel();
    blockedUntil = Date.now() + 60000;
    throw Object.assign(failure('Instagram 暂时拒绝了网页读取请求，请稍后再试。',429),{code:'UPSTREAM_DENIED',stopBatch:true,retryAfter:60,diagnostic});
  }
  if (!response.ok || !(response.headers.get('content-type') || '').includes('text/html')) {
    if (response.body) await response.body.cancel();
    console.warn('instagram_html',JSON.stringify(diagnostic));
    return null;
  }
  const html = await readText(response);
  const found = mediaFromHTML(html, code);
  if (!found || found.complete === false || !found.photos.length || found.photos.some(p=>!p.url)) { console.warn('instagram_html',JSON.stringify({...diagnostic,parsed:!!found,complete:false})); return null; }
  return {code, url:`https://www.instagram.com/p/${code}/`, author:found.author, photos:found.photos, skippedVideos:found.skippedVideos, declaredCount:found.declaredCount, complete:found.complete, source:found.source};
}

function backoffSeconds() { return BACKOFF[Math.min(denialStreak++, BACKOFF.length - 1)]; }

async function getPostFromGraphQL(code, fetcher) {
  const headers = {'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8', 'Accept':'*/*'};
  const home = await fetcher('https://www.instagram.com/', {headers, redirect:'follow', signal: timeoutSignal(15000)});
  const {cookie, csrf, names} = anonymousCookies(home.headers);
  // setCookieNames lists every cookie NAME offered (e.g. whether mid/ig_did/datr appear at all).
  const diagnostic = {revision:'session-v2',homeStatus:home.status,homeRedirected:!!home.redirected,homeFinalPath:pathOf(home.url),hasCsrf:!!csrf,cookieNames:names,setCookieNames:setCookieNames(home.headers)};
  if (home.body) await home.body.cancel();
  if ([401,403,429].includes(home.status)) throw Object.assign(failure('Instagram 暂时拒绝了请求，请稍后重试。',503), {diagnostic:{...diagnostic,stage:'homepage',upstreamStatus:home.status},code:'UPSTREAM_DENIED',stopBatch:true});
  const response = await fetcher('https://www.instagram.com/graphql/query', {
    method: 'POST', redirect: 'manual', signal: timeoutSignal(25000),
    headers: {...headers, 'Content-Type':'application/x-www-form-urlencoded', 'Cookie':cookie, 'X-CSRFToken':csrf,
      'X-IG-App-ID':'936619743392459', 'Origin':'https://www.instagram.com', 'Referer':'https://www.instagram.com/'},
    body: new URLSearchParams({doc_id:'27128499623469141', variables:JSON.stringify({shortcode:code,__relay_internal__pv__PolarisAIGMMediaWebLabelEnabledrelayprovider:false}),server_timestamps:'true'}).toString()
  });
  if ([401,403,429].includes(response.status)) {
    const {reason, flags} = await denialDetails(response);
    const details = {...diagnostic,stage:'post',upstreamStatus:response.status,reason,flags};
    console.warn('instagram_upstream',JSON.stringify(details));
    const messages = {
      csrf:'Instagram 的临时会话校验失败，当前无法获取照片。',
      throttled:'Instagram 暂时限制了在线服务的请求，请暂停重试，稍后再试。',
      wait_login:'Instagram 要求登录才能继续，在线服务的匿名请求暂时被拦下了。稍后再试，但不保证恢复。',
      verification:'Instagram 要求对在线服务的请求进行验证，当前无法读取帖子。',
      login:'Instagram 未接受在线服务的匿名请求，当前无法读取帖子。'
    };
    const throttled = reason === 'throttled' || reason === 'wait_login' || response.status === 429;
    const wait = throttled ? backoffSeconds() : 0;
    if (throttled) blockedUntil = Date.now() + wait * 1000;
    throw Object.assign(failure(messages[reason] || 'Instagram 拒绝了在线服务的请求，当前无法读取帖子。',throttled ? 429 : 503),{diagnostic:{...details,backoff:wait},code:throttled?'RATE_LIMITED':'UPSTREAM_DENIED',stopBatch:true,retryAfter:wait});
  }
  try { return normalize(await boundedJSON(response), code); }
  catch (error) { error.diagnostic = {...diagnostic, ...(error.diagnostic || {})}; throw error; }
}

async function proxyImage(request) {
  const params = new URL(request.url).searchParams;
  let remote;
  try { remote = imageURL(params.get('image') || ''); } catch { return json({error:'无效的照片地址。'},400); }
  const response = await fetch(remote, {headers:{'User-Agent':USER_AGENT},redirect:'manual',signal:timeoutSignal(30000)});
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !['image/jpeg','image/png','image/webp','image/avif'].includes(type)) {
    if (response.body) await response.body.cancel();
    return json({error:'照片链接已失效或暂时无法下载，请重新解析帖子。'},502);
  }
  if (Number(response.headers.get('content-length')) > MAX_IMAGE) { await response.body.cancel(); return json({error:'单张照片超过 24 MB。'},413); }
  const reader = response.body.getReader();
  let received = 0;
  const readable = new ReadableStream({
    async pull(controller) {
      try {
        const {done, value} = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        received += value.byteLength;
        if (received > MAX_IMAGE) {
          await reader.cancel().catch(() => {});
          controller.error(new Error('Photo too large'));
          return;
        }
        const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
        controller.enqueue(bytes);
      } catch (error) {
        await reader.cancel().catch(() => {});
        controller.error(error);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
    },
  });
  const headers = {'Content-Type':type, 'Cache-Control':'private, max-age=300', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin'};
  return new Response(readable,{headers});
}

export async function onRequest({request}) {
  try {
    if (request.method === 'GET' && new URL(request.url).searchParams.has('image')) return await proxyImage(request);
    if (request.method !== 'POST') return json({error:'请从 Instagram 照片下载页面提交帖子链接。'},405);
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return json({error:'请求来源无效。'},403);
    if (!(request.headers.get('content-type') || '').startsWith('application/json')) return json({error:'请求格式无效。'},415);
    const text = await request.text();
    if (text.length > 4096) return json({error:'链接过长。'},413);
    let code;
    try { code = shortcode(JSON.parse(text).url); } catch (error) { return json({error:error.message},400); }
    return json(await getPost(code));
  } catch (error) {
    const message = error.status ? error.message : '暂时无法连接 Instagram，请稍后重试。';
    return json({error:message,code:error.code || 'FETCH_FAILED',stopBatch:!!error.stopBatch,retryAfter:error.retryAfter || 0,diagnostic:error.diagnostic || {stage:'runtime',type:error.name}},error.status || 502,error.retryAfter?{'Retry-After':String(error.retryAfter)}:{});
  }
}

export default onRequest;

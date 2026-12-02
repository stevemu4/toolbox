const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const cache = new Map();
const MAX_IMAGE = 24 * 1024 * 1024;
let blockedUntil = 0;

function timeoutSignal(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return controller.signal;
}

export function shortcode(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 Instagram 帖子链接。'); }
  const match = url.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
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

export async function denialReason(response) {
  const reader = response.body?.getReader();
  if (!reader) return 'empty';
  let text = '', size = 0;
  try {
    const decoder = new TextDecoder();
    while (size < 8192) {
      const {done,value} = await reader.read(); if (done) break;
      const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer,value.byteOffset,value.byteLength) : new Uint8Array(value);
      text += decoder.decode(bytes.subarray(0,8192-size),{stream:true}); size += bytes.byteLength;
    }
  } catch { return 'unreadable'; }
  finally { await reader.cancel().catch(()=>{}); }
  // Return only a fixed category; raw upstream text can contain private data.
  if (/csrf/i.test(text)) return 'csrf';
  if (/please wait|too many|rate.limit|try again later/i.test(text)) return 'throttled';
  if (/checkpoint|challenge_required|challenge_url/i.test(text)) return 'verification';
  if (/login_required|login required|not logged|log in/i.test(text)) return 'login';
  return /<html|<!doctype/i.test(text) ? 'html' : 'other';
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
  const post = data?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0];
  if (!post || post.code !== code) throw failure('无法读取帖子。请检查链接是否有效、帖子是否公开，或稍后重试。', 503);
  const media = post.media_type === 8 ? post.carousel_media : [post];
  if (!Array.isArray(media) || media.length > 100) throw failure('无法识别这个帖子的图片格式。');
  const photos = media.flatMap((item, i) => {
    if (item.media_type !== 1) return [];
    const candidates = (item.image_versions2?.candidates || []).filter(p => p.url && p.width > 0 && p.height > 0).sort((a,b) => b.width * b.height - a.width * a.height);
    const best = candidates[0];
    if (!best) throw failure('部分照片信息缺失，请稍后重试。');
    return [{index: i + 1, width: best.width, height: best.height, url: imageURL(best.url)}];
  });
  return {code, url: `https://www.instagram.com/p/${code}/`, author: post.user?.username || '', photos, skippedVideos: media.filter(m => m.media_type === 2).length};
}

export async function getPost(code, fetcher = fetch) {
  const previous = cache.get(code);
  if (previous && previous.until > Date.now()) return previous.value;
  if (blockedUntil > Date.now()) throw Object.assign(failure('在线服务正在暂停请求，请稍后再试。等待结束并不保证 Instagram 已解除限制。',429),{code:'RATE_LIMITED',stopBatch:true,retryAfter:Math.ceil((blockedUntil-Date.now())/1000)});
  const headers = {'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8', 'Accept':'*/*'};
  const home = await fetcher('https://www.instagram.com/', {headers, redirect:'follow', signal: timeoutSignal(15000)});
  const {cookie, csrf, names} = anonymousCookies(home.headers);
  const diagnostic = {revision:'session-v1',homeStatus:home.status,hasCsrf:!!csrf,cookieNames:names};
  if (home.body) await home.body.cancel();
  if ([401,403,429].includes(home.status)) throw Object.assign(failure('Instagram 暂时拒绝了请求，请稍后重试。',503), {diagnostic:{stage:'homepage',upstreamStatus:home.status}});
  const response = await fetcher('https://www.instagram.com/graphql/query', {
    method: 'POST', redirect: 'manual', signal: timeoutSignal(25000),
    headers: {...headers, 'Content-Type':'application/x-www-form-urlencoded', 'Cookie':cookie, 'X-CSRFToken':csrf,
      'X-IG-App-ID':'936619743392459', 'Origin':'https://www.instagram.com', 'Referer':'https://www.instagram.com/'},
    body: new URLSearchParams({doc_id:'27128499623469141', variables:JSON.stringify({shortcode:code,__relay_internal__pv__PolarisAIGMMediaWebLabelEnabledrelayprovider:false}),server_timestamps:'true'}).toString()
  });
  if ([401,403,429].includes(response.status)) {
    const reason = await denialReason(response);
    const details = {...diagnostic,stage:'post',upstreamStatus:response.status,reason};
    console.warn('instagram_upstream',JSON.stringify(details));
    const messages = {
      csrf:'Instagram 的临时会话校验失败，当前无法获取照片。',
      throttled:'Instagram 暂时限制了在线服务的请求，请暂停重试，稍后再试。',
      verification:'Instagram 要求对在线服务的请求进行验证，当前无法读取帖子。',
      login:'Instagram 未接受在线服务的匿名请求，当前无法读取帖子。'
    };
    const throttled = reason === 'throttled' || response.status === 429;
    if (throttled) blockedUntil = Date.now() + 60000;
    throw Object.assign(failure(messages[reason] || 'Instagram 拒绝了在线服务的请求，当前无法读取帖子。',throttled ? 429 : 503),{diagnostic:details,code:throttled?'RATE_LIMITED':'UPSTREAM_DENIED',stopBatch:true,retryAfter:throttled?60:0});
  }
  const value = normalize(await boundedJSON(response), code);
  if (cache.size >= 50) cache.delete(cache.keys().next().value);
  cache.set(code, {value, until:Date.now() + 5 * 60 * 1000});
  return value;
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
  // EdgeOne ignores TransformStream's transformer argument, so enforce the
  // byte limit while explicitly pumping into its supported identity stream.
  const {readable, writable} = new TransformStream();
  const reader = response.body.getReader(), writer = writable.getWriter();
  async function pump() {
    let received = 0;
    try {
      while (true) {
        const {done, value} = await reader.read(); if (done) break;
        received += value.byteLength;
        if (received > MAX_IMAGE) throw new Error('Photo too large');
        const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
        await writer.write(bytes);
      }
      await writer.close();
    } catch (error) {
      await reader.cancel().catch(() => {});
      await writer.abort(error).catch(() => {});
    }
  }
  pump().catch(() => {});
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

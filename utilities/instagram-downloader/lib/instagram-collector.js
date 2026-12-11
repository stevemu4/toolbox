import {mediaFromHTML, htmlMarkers} from './instagram-html.js';
import {readText} from './instagram-io.js';
import {shortcode, imageURL} from './instagram-media.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const cookieNames = new Set(['csrftoken', 'mid', 'ig_did', 'ig_nrcb', 'datr']);
const fail = (message, code, status=503, extra={}) => Object.assign(new Error(message), {code, status, ...extra});
// One public-page route, one in-memory anonymous cookie jar, no automated
// account login, proxy rotation, CAPTCHA handling, or fallback after denial.
export function createCollector({fetcher=fetch, now=Date.now, cacheTTL=300000, cooldown=300000, minGap=3000, serialize=true, state=null, route='page'}={}) {
  if(!['page','embed'].includes(route))throw fail('不支持的读取方式。','INVALID_ROUTE',400);
  const cookies = new Map(), cache = new Map(), pending = new Map();
  let queue=Promise.resolve(), blockedUntil=0, lastStart=0, fetched=0;
  if(state&&typeof state==='object') {
    blockedUntil=Math.min(now()+cooldown,Number(state.blockedUntil)||0);
    lastStart=Math.min(now(),Number(state.lastStart)||0);
    for(const [name,c] of (Array.isArray(state.cookies)?state.cookies:[]).slice(0,10)) {
      if(cookieNames.has(name)&&typeof c?.value==='string'&&c.value.length<4096&&!/[\r\n;]/.test(c.value)&&c.until>now())cookies.set(name,{value:c.value,until:Math.min(c.until,now()+86400000)});
    }
  }
  function remember(headers) {
    let lines=headers.getSetCookie?.()||[];
    if(!lines.length&&headers.getAll){try{lines=headers.getAll('Set-Cookie');}catch{}}
    if(!lines.length&&headers.get('set-cookie'))lines=headers.get('set-cookie').split(/,(?=\s*[\w-]+=)/);
    for (const raw of lines) {
      const [pair,...attrs]=raw.split(';'); const at=pair.indexOf('=');
      if(at<1)continue;
      const name=pair.slice(0,at).trim(), value=pair.slice(at+1).trim();
      if(!cookieNames.has(name)||/[\r\n;]/.test(value))continue;
      const flags=Object.fromEntries(attrs.map(a=>{const i=a.indexOf('=');return i<0?[a.trim().toLowerCase(),true]:[a.slice(0,i).trim().toLowerCase(),a.slice(i+1).trim()];}));
      if(flags.domain && !['instagram.com','.instagram.com','www.instagram.com','.www.instagram.com'].includes(String(flags.domain).toLowerCase()))continue;
      if(flags.path && flags.path!=='/')continue;
      let until=now()+86400000;
      if(flags['max-age']!==undefined && Number.isFinite(Number(flags['max-age'])))until=now()+Number(flags['max-age'])*1000;
      else if(flags.expires && Number.isFinite(Date.parse(flags.expires)))until=Date.parse(flags.expires);
      if(!value||until<=now())cookies.delete(name);else cookies.set(name,{value,until});
    }
  }
  function cookieHeader() {
    for(const [name,c] of cookies)if(c.until<=now())cookies.delete(name);
    const all=new Map([...cookies].map(([n,c])=>[n,c.value]));
    return [...all].map(([n,v])=>`${n}=${v}`).join('; ');
  }
  function deny(code, diagnostic) {
    blockedUntil=now()+cooldown;
    return fail(code==='LOGIN_REQUIRED'?'Instagram 要求登录，取图后端已暂停请求。等待结束不保证恢复。':'Instagram 暂时拒绝读取，取图后端已暂停请求。',code,503,{stopBatch:true,retryAfter:Math.ceil(cooldown/1000),diagnostic});
  }
  async function load(code) {
    if(blockedUntil>now())throw fail('取图后端正在暂停请求，稍后可再尝试。','BACKEND_COOLDOWN',503,{stopBatch:true,retryAfter:Math.ceil((blockedUntil-now())/1000)});
    const wait=Math.max(0,lastStart+minGap-now());
    if(wait)await new Promise(r=>setTimeout(r,wait));
    lastStart=now(); fetched++;
    let url=`https://www.instagram.com/p/${code}/${route==='embed'?'embed/captioned/':''}`, response;
    // Include redirects in one deadline, shorter than the shared 45-second read lease.
    const signal = AbortSignal.timeout(20000);
    for(let hop=0;hop<4;hop++) {
      response=await fetcher(url,{redirect:'manual',signal,headers:{'User-Agent':UA,'Accept':'text/html','Accept-Language':'en-US,en;q=0.9','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Sec-Fetch-Site':'none',...(cookieHeader()?{Cookie:cookieHeader()}: {})}});
      remember(response.headers);
      const diagnostic={stage:'public-'+route,upstreamStatus:response.status,route,cookieNames:[...cookies.keys()]};
      if([401,403,429].includes(response.status)){await response.body?.cancel();throw deny(response.status===401?'LOGIN_REQUIRED':'UPSTREAM_DENIED',diagnostic);}
      if([301,302,303,307,308].includes(response.status)) {
        const location=response.headers.get('location');await response.body?.cancel();
        if(!location)throw fail('帖子重定向缺少地址。','INVALID_REDIRECT');
        const next=new URL(location,url);
        if(/^\/(accounts\/login|challenge|checkpoint)/.test(next.pathname))throw deny('LOGIN_REQUIRED',diagnostic);
        if(next.protocol!=='https:'||next.hostname!=='www.instagram.com'||next.username||next.password||next.port)throw fail('帖子返回了无法接受的重定向。','INVALID_REDIRECT');
        if(hop===3)throw fail('帖子重定向次数过多。','INVALID_REDIRECT');
        url=next.href;continue;
      }
      break;
    }
    if(!response.ok){await response.body?.cancel();throw fail('暂时无法读取这个帖子。','UPSTREAM_ERROR',502,{diagnostic:{stage:'public-'+route,upstreamStatus:response.status}});}
    if(!(response.headers.get('content-type')||'').includes('text/html')){await response.body?.cancel();throw fail('Instagram 返回了非网页内容。','INVALID_RESPONSE');}
    const html=await readText(response), found=mediaFromHTML(html,code);
    if(!found) {
      if(/LoginAndSignupPage|"loginForm"|challenge_required|checkpoint_required/.test(html))throw deny('LOGIN_REQUIRED',{stage:'public-'+route,upstreamStatus:200});
      throw fail('网页里没有找到这个帖子的完整图片数据。','MEDIA_NOT_FOUND',502,{diagnostic:{stage:'public-'+route,upstreamStatus:200,route,markers:htmlMarkers(html)}});
    }
    if(found.complete===false||found.photos.some(p=>p.missing))throw fail('帖子返回的图片不完整。','INCOMPLETE_MEDIA',502);
    if(found.isPrivate===true)throw fail('测试服务不读取私密账号内容。','PRIVATE_MEDIA',403);
    if(!found.photos.length)throw fail('这个帖子没有可下载的照片。','NO_PHOTOS',422);
    const post={code,url:`https://www.instagram.com/p/${code}/`,author:found.author,photos:found.photos,skippedVideos:found.skippedVideos,declaredCount:found.declaredCount,complete:found.complete,source:'anonymous:'+route+':'+found.source};
    let until=now()+cacheTTL;
    for(const p of post.photos){const expiry=new URL(imageURL(p.url)).searchParams.get('oe');if(expiry&&/^[\da-f]+$/i.test(expiry))until=Math.min(until,parseInt(expiry,16)*1000-60000);}
    if(cache.size>=50)cache.delete(cache.keys().next().value);
    if(until>now())cache.set(code,{post,until});
    return {...post,cacheHit:false};
  }
  return {
    async getPost(input) {
      const code=shortcode(input), old=cache.get(code);
      if(old&&old.until>now())return {...old.post,cacheHit:true};
      cache.delete(code);
      if(pending.has(code)) {
        if(serialize)return pending.get(code);
        throw fail('这个帖子正在获取中，请稍后再试。','BUSY',503,{retryAfter:3});
      }
      if(pending.size>=10)throw fail('取图任务较多，请稍后再试。','BUSY',503,{retryAfter:30});
      // Workers cannot await another request's I/O promise. Cloud mode rejects
      // duplicates while pending; local Node mode can safely share and queue.
      const task=serialize?queue.then(()=>load(code)):load(code);
      if(serialize)queue=task.catch(()=>{});pending.set(code,task);
      try{return await task;}finally{pending.delete(code);}
    },
    permitsImage(url) {
      try{imageURL(url);}catch{return false;}
      for(const {post,until} of cache.values())if(until>now()&&post.photos.some(p=>p.url===url))return true;
      return false;
    },
    stats:()=>({route,upstreamPostRequests:fetched,cachedPosts:cache.size,pending:pending.size,blockedSeconds:Math.max(0,Math.ceil((blockedUntil-now())/1000))}),
    exportSession:()=>({cookies:[...cookies],blockedUntil,lastStart})
  };
}

// Temporary, one-route-only diagnostic. Exact frozen baselines preserve the
// v3/v5 request chain. Unknown completeness never becomes a positive result.
import {getPost as v3} from './diagnostic-baselines/v3.js';
import {getPost as v5} from './diagnostic-baselines/v5.js';
import {mediaFromHTML, htmlMarkers} from './instagram-html.js';
import {denialDetails} from './instagram.js';
import {readBytes, readText, cookieNames} from './instagram-io.js';
export const ROUTES = ['graphql-v5','graphql-v3','post-html','embed'];
const SAMPLES = new Set(['DdWStczG5Vk','DdtYCNskjZs']);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const safeError = e => ['AbortError','TimeoutError','ResponseTooLarge','UpstreamDenied'].includes(e?.name) ? e.name : 'RequestFailed';
const safePath = value => { try { const p=new URL(value).pathname; return /\/accounts\/login/.test(p)?'login':/\/challenge|\/checkpoint/.test(p)?'verification':p==='/'?'home':p.includes('/graphql')?'graphql':'post'; } catch {return 'unknown';} };
export async function probe(code,{fetcher=fetch,routes=['graphql-v5'],images=[1,7],runtime='unknown'}={}) {
  if (!SAMPLES.has(code)) throw new Error('Unsupported sample');
  if(routes.length !== 1 || !ROUTES.includes(routes[0])) throw new Error('Select exactly one route');
  const route=routes[0], report={code,runtime,route,revision:'navigation-v2',startedAt:new Date().toISOString(),requests:[],images:[]};
  let calls=0;
  const deadline=Date.now()+65000;
  const guarded=async(url,options={})=>{
    if(++calls>4 || Date.now()>=deadline) throw Object.assign(new Error('Budget exceeded'),{name:'TimeoutError'});
    const started=Date.now();
    const signal=AbortSignal.any([AbortSignal.timeout(Math.min(25000,deadline-Date.now())),...(options.signal?[options.signal]:[])]);
    const response=await fetcher(url,{...options,signal});
    const meta={stage:url.includes('graphql')?'graphql':url.includes('cdninstagram')||url.includes('fbcdn')?'image':url.endsWith('.com/')?'home':route,status:response.status,redirected:response.redirected,finalPage:safePath(response.url),cookieNames:cookieNames(response.headers),ms:Date.now()-started};
    report.requests.push(meta);
    if([401,403,429].includes(response.status)||['login','verification'].includes(meta.finalPage)) {
      const details=await denialDetails(response);meta.denial=details;
      report.stopped='upstream_denied';
      throw Object.assign(new Error('Upstream denied'),{name:'UpstreamDenied'});
    }
    return response;
  };
  try {
    let data;
    if(route.startsWith('graphql')) data=await (route==='graphql-v3'?v3:v5)(code,guarded);
    else {
      const suffix=route==='embed'?'embed/captioned/':'';
      const response=await guarded(`https://www.instagram.com/p/${code}/${suffix}`,{redirect:'follow',headers:{'User-Agent':UA,Accept:'text/html','Sec-Fetch-Site':'none','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Accept-Language':'en-US,en;q=0.9'}});
      const html=await readText(response);report.markers=htmlMarkers(html);
      if(response.ok) data=mediaFromHTML(html,code);
    }
    if(data) {
      report.photos={source:data.source||route,shape:data.shape,photoCount:data.photos.length,indices:data.photos.map(p=>p.index),sizes:data.photos.map(p=>p.missing?null:`${p.width}x${p.height}`),declaredCount:data.declaredCount??null,complete:data.complete??null,skippedVideos:data.skippedVideos};
      // Historical baselines do not expose declared counts: explicitly cross-check
      // the known sample, never assume a count from the parser's own array length.
      const expected=code==='DdWStczG5Vk'?7:17;
      report.sampleMatches=data.photos.length===expected&&data.photos.every((p,i)=>p.index===i+1&&!p.missing);
      if(report.sampleMatches && data.complete!==false) for(const index of [...new Set(images)].slice(0,2)) {
        const photo=data.photos.find(p=>p.index===index); if(!photo?.url)continue;
        const response=await guarded(photo.url,{redirect:'manual',headers:{'User-Agent':UA}});
        const bytes=await readBytes(response,24*1024*1024);
        const type=(response.headers.get('content-type')||'').split(';')[0];
        report.images.push({index,status:response.status,type,bytes:bytes.length,jpegMagic:bytes[0]===255&&bytes[1]===216&&bytes[2]===255});
      }
    } else report.photos=null;
  } catch(e) {report.error=safeError(e);}
  report.finishedAt=new Date().toISOString();
  return report;
}

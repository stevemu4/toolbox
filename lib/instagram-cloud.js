import {onRequest as legacyRequest,shortcode} from './instagram.js';
import {readText} from './instagram-io.js';
import {collectPersisted} from './instagram-store.js';
const reply=(value,status=200,extra={})=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});
export async function onRequest({request,db}) {
  if(request.method==='GET')return legacyRequest({request});
  if(request.method!=='POST')return reply({error:'请从页面提交帖子链接。'},405);
  const origin=new URL(request.url).origin;
  if(request.headers.get('origin')&&request.headers.get('origin')!==origin)return reply({error:'请求来源无效。'},403);
  if(!(request.headers.get('content-type')||'').startsWith('application/json'))return reply({error:'请求格式无效。'},415);
  let code;
  try{const input=JSON.parse(await readText(request,4096));code=shortcode(input.url);}catch{return reply({error:'请输入有效的 Instagram 帖子链接。'},400);}
  try {
    const data=await collectPersisted({db,url:`https://www.instagram.com/p/${code}/`,route:'embed'});
    return reply(data);
  }catch(e){return reply({error:e.status?e.message:'取图请求未完成，请稍后再试。',code:e.code||'FETCH_FAILED',stopBatch:!!e.stopBatch,retryAfter:e.retryAfter||0,diagnostic:e.diagnostic||{stage:'collector',type:e.name}},e.status||502,e.retryAfter?{'Retry-After':String(e.retryAfter)}:{});}
}

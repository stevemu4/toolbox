import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {createCollector} from '../lib/instagram-collector.js';
import {readBytes} from '../lib/instagram-io.js';

const root=path.resolve(fileURLToPath(new URL('../public/',import.meta.url)));
const host=process.env.IG_GATEWAY_HOST||'127.0.0.1', port=Number(process.env.IG_GATEWAY_PORT||4318), key=process.env.IG_GATEWAY_TOKEN||'';
if(!['127.0.0.1','::1'].includes(host)&&key.length<32)throw new Error('External binding requires IG_GATEWAY_TOKEN with at least 32 characters');
const collector=createCollector();
const equal=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const send=(res,status,value,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});res.end(JSON.stringify(value));};
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
async function readInput(req){
  const chunks=[]; let size=0;
  for await(const chunk of req){
    const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=buf.length;
    if(size>4096)throw Object.assign(new Error('请求过大。'),{status:413});
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    if(url.pathname.startsWith('/api/')) {
      if(key && !equal(req.headers.authorization||'',`Bearer ${key}`))return send(res,401,{error:'Unauthorized'});
      if(!key) {
        // Local browser preview: reject cross-site requests and DNS rebinding.
        const allowedHosts=[`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`];
        if(!allowedHosts.includes(req.headers.host))return send(res,403,{error:'Invalid host'});
        if(req.headers.origin&&!allowedHosts.map(h=>'http://'+h).includes(req.headers.origin))return send(res,403,{error:'Invalid origin'});
      }
      if(url.pathname==='/api/health')return send(res,200,{status:'running',...collector.stats()});
      if(url.pathname!=='/api/instagram')return send(res,404,{error:'Not found'});
      if(req.method==='POST') {
        if(!(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,{error:'Expected JSON'});
        const input=await readInput(req);
        if(typeof input.url!=='string')return send(res,400,{error:'请输入帖子链接。'});
        return send(res,200,await collector.getPost(input.url));
      }
      if(req.method==='GET'&&url.searchParams.has('image')) {
        const remote=url.searchParams.get('image');
        if(!collector.permitsImage(remote))return send(res,403,{error:'照片不在当前取图结果中，请重新获取帖子。'});
        const upstream=await fetch(remote,{headers:{'User-Agent':UA},redirect:'manual',signal:AbortSignal.timeout(30000)});
        const type=(upstream.headers.get('content-type')||'').split(';')[0];
        if(!upstream.ok||!['image/jpeg','image/png','image/webp','image/avif'].includes(type)){await upstream.body?.cancel();return send(res,502,{error:'照片暂时无法下载，请稍后重新获取。'});}
        if(Number(upstream.headers.get('content-length'))>24*1024*1024){await upstream.body?.cancel();return send(res,413,{error:'单张照片超过 24 MB。'});}
        const bytes=await readBytes(upstream,24*1024*1024);
        res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':'private,max-age=60','X-Content-Type-Options':'nosniff'});return res.end(bytes);
      }
      return send(res,405,{error:'Method not allowed'});
    }
    if(key)return send(res,404,{error:'Not found'}); // Server mode exposes API only.
    if(!['GET','HEAD'].includes(req.method))return send(res,405,{error:'Method not allowed'});
    let relative;
    try { relative = decodeURIComponent(url.pathname); } catch { return send(res,400,{error:'Invalid URL encoding'}); }
    if(relative==='/'||relative==='/instagram'||relative==='/instagram/')relative='/instagram/index.html';
    const file=path.resolve(root,'.'+relative);
    if(!file.startsWith(root+path.sep))return send(res,403,{error:'Forbidden'});
    const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'}[path.extname(file)];
    if(!type)return send(res,404,{error:'Not found'});
    let bytes=await readFile(file);
    if(type.startsWith('text/html'))bytes=Buffer.from(bytes.toString().replace('</body>','<div style="position:fixed;bottom:8px;left:8px;background:#fff3cd;padding:8px 14px;border-radius:8px;z-index:9999;font:14px sans-serif">本机实验预览 · 未上线</div></body>'));
    res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(req.method==='HEAD'?undefined:bytes);
  } catch(e) {
    const status=e.status||(e.code==='ENOENT'?404:e instanceof SyntaxError?400:502);
    send(res,status,{error:e.status?e.message:status===400?'请求格式无效。':'请求未完成，请稍后再试。',code:e.code||'REQUEST_FAILED',stopBatch:!!e.stopBatch,retryAfter:e.retryAfter||0,...(e.diagnostic?{diagnostic:e.diagnostic}:{})},e.retryAfter?{'Retry-After':String(e.retryAfter)}:{});
  }
});
server.requestTimeout=45000;server.headersTimeout=10000;
server.listen(port,host,()=>console.log(`Instagram gateway: http://${host}:${port}/instagram/ (${key?'authenticated API':'local preview'})`));

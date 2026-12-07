import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=new URL('./web/',import.meta.url);
const files={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/core.js':'core.js','/style.css':'style.css','/config.js':'config.js'};
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8'};
const server=http.createServer(async(req,res)=>{
  if(req.headers.host!=='127.0.0.1:8765'){res.writeHead(403);res.end('Invalid host');return;}
  if(req.url==='/health'){res.writeHead(200,{'Content-Type':'text/plain'});res.end('wechat-archive-local-v2');return;}
  const file=files[req.url];
  if(!file||req.method!=='GET'){res.writeHead(404);res.end('Not found');return;}
  try{res.writeHead(200,{'Content-Type':types[file.split('.').pop()],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});res.end(await readFile(new URL(file,root)));}
  catch{res.end('File unavailable');}
});
server.on('error',e=>{console.error(e.code==='EADDRINUSE'?'8765 端口已被使用。请关闭其他服务，或使用已经启动的本工具。':e.message);process.exitCode=1;});
server.listen(8765,'127.0.0.1',()=>console.log('推文存档已启动：http://127.0.0.1:8765\n只监听本机；关闭这个终端窗口即可停止网页服务。'));

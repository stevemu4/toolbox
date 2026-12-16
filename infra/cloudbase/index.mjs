import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import tcb from '@cloudbase/node-sdk';
import {makeAnalytics} from './server/analytics.mjs';
import {pgStore} from './store.mjs';

const origin = 'https://tools.auspex-ai.cn';
const app = tcb.init({env:process.env.STATS_ENV});
const db = app.rdb();
const {STATS_KEY, ANALYTICS_ADMIN_HASH, TEST_HASH} = process.env;
http.createServer(async (req,res)=>{
  res.setHeader('content-type','application/json; charset=utf-8');
  res.setHeader('cache-control','no-store');
  const end = (status, data) => { res.statusCode=status; res.end(data); };
  try {
    const key=req.headers['x-toolbox-key'];
    if (req.method!=='POST' || !STATS_KEY || !/^[a-f0-9]{64}$/.test(key||'') ||
      !timingSafeEqual(Buffer.from(key),Buffer.from(STATS_KEY))) return end(403,'{}');
    const stage=req.headers['x-toolbox-stage'];
    if (!['prod','preview'].includes(stage)) return end(400,'{}');
    const route=req.headers['x-toolbox-route'];
    if (!['report','collect'].includes(route)) return end(404,'{}');
    let chunks=[],size=0;
    for await(const chunk of req) {
      size+=chunk.length;
      if(size>8192) return end(413,'{}');
      chunks.push(chunk);
    }
    const report=route==='report';
    const days=encodeURIComponent(req.headers['x-toolbox-days']||'7');
    const request=new Request(origin+'/api/analytics/'+route+'?days='+days,{
      method:report?'GET':'POST',
      headers:{origin,authorization:req.headers['x-toolbox-viewer']||'','content-type':'application/json'},
      ...(report?{}:{body:Buffer.concat(chunks)})
    });
    const handle=makeAnalytics(pgStore(db,stage),{adminHash:stage==='prod'?ANALYTICS_ADMIN_HASH:TEST_HASH});
    const response=await handle(request);
    end(response.status,await response.text());
  } catch(e) { console.warn('stats_http',e.name);end(503,'{"error":"统计暂不可用"}'); }
}).listen(9000,'0.0.0.0');

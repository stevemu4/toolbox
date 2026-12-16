const worker = 'https://fiora-toolbox-instagram.stevemu4.workers.dev/api/instagram';
const stats = 'https://mammoth-centipede-d3dj8o954ba2c8-1459464693.ap-shanghai.app.tcloudbase.com/toolbox-stats-v1';
function json(status, data) {
  return new Response(JSON.stringify(data), {status, headers: {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
}

export async function relay({request,env},service,send=fetch) {
  const url = new URL(request.url);
  const production = url.hostname === 'tools.auspex-ai.cn';
  const allowed = production || /^fiora-toolbox-(?:nomuq780|dp[a-z0-9]+)\.edgeone\.dev$/.test(url.hostname);
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const post = request.method === 'POST';
  const ig = service==='instagram';
  const report = !ig && url.pathname === '/api/analytics/report';
  if (!allowed || (origin && origin !== url.origin) || (site && !['same-origin','none'].includes(site)) ||
      (!ig && post && origin !== url.origin)) return json(403,{error:'来源不允许'});
  if (ig ? url.pathname !== '/api/instagram' || (!post && request.method !== 'GET') :
       report ? request.method !== 'GET' : !post || url.pathname !== '/api/analytics/collect')
    return json(405,{error:'请求方式无效'});
  if (!ig && post && (request.headers.get('dnt')==='1'||request.headers.get('sec-gpc')==='1'))
    return json(200,{ok:true,ignored:true});
  if (post && !/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return json(415,{error:'请求格式无效'});
  const key=ig?env.IG_KEY:env.STATS_KEY;
  if (!key) return json(503,{error:'服务暂未配置'});
  const headers={'x-toolbox-key':key,'x-toolbox-stage':production?'prod':'preview'};
  const target=ig?worker:stats;
  let body;
  if (!ig) {
    headers['x-toolbox-route']=report?'report':'collect';
    if (report) {
      const days=url.searchParams.get('days') || '7';
      if (!['1','7','30'].includes(days)) return json(400,{error:'时间范围无效'});
      headers['x-toolbox-days']=days;
      const auth=request.headers.get('authorization');
      if (auth && auth.length<1024) headers['x-toolbox-viewer']=auth;
    }
  } else if (!post) {
    const image=url.searchParams.get('image');
    if (!image || image.length>8192) return json(400,{error:'无效的图片地址'});
    body=image;
    headers['x-toolbox-route']='image';
    headers['content-type']='text/plain';
  }
  try {
    if(post) {
      const max=ig?4096:8192;
      if(Number(request.headers.get('content-length'))>max) return json(413,{error:'请求过大'});
      const reader=request.body?.getReader();
      if(!reader) return json(400,{error:'请求无效'});
      const bytes=new Uint8Array(max);
      let used=0;
      for(;;) {
        const {value,done}=await reader.read();
        if(done) break;
        if(used+value.byteLength>max) { await reader.cancel(); return json(413,{error:'请求过大'}); }
        bytes.set(new Uint8Array(value),used);used+=value.byteLength;
      }
      body=new TextDecoder().decode(bytes.subarray(0,used));
      headers['content-type']='application/json';
    }
    const upstream=await send(target,{method:'POST',headers,body,redirect:'manual'});
    const type=(upstream.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    const photo=ig && !post && upstream.status===200 && /^image\/(jpeg|webp|png|avif)$/.test(type);
    if (!photo && !type.startsWith('application/json')) return json(502,{error:'上游暂时不可用，请稍后重试。',status:upstream.status});
    const out={'content-type':type,'cache-control':photo?'private, max-age=300':'no-store','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin'};
    if(upstream.headers.get('retry-after')) out['retry-after']=upstream.headers.get('retry-after');
    return new Response(upstream.body,{status:upstream.status,headers:out});
  } catch {return json(502,{error:'暂时无法连接服务，请稍后重试。'});}
}

import {createCollector} from './instagram-collector.js';
import {shortcode} from './instagram.js';

export function createStore(db) {
  if(!db?.prepare)throw Object.assign(new Error('取图缓存尚未配置。'),{status:503,code:'STORAGE_UNAVAILABLE'});
  return {
    async get(key,now=Date.now()){const row=await db.prepare('SELECT json_value FROM instagram_state WHERE key = ? AND expires_at > ?').bind(key,now).first();return row?JSON.parse(row.json_value):null;},
    async set(key,value,until){await db.prepare('INSERT INTO instagram_state (key,json_value,expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET json_value=excluded.json_value, expires_at=excluded.expires_at').bind(key,JSON.stringify(value),until).run();},
    async acquire(owner,now){return !!await db.prepare("INSERT INTO instagram_state (key,json_value,expires_at) VALUES ('lease',?,?) ON CONFLICT(key) DO UPDATE SET json_value=excluded.json_value,expires_at=excluded.expires_at WHERE instagram_state.expires_at <= ? RETURNING key").bind(owner,now+45000,now).first();},
    async release(owner){await db.prepare("DELETE FROM instagram_state WHERE key='lease' AND json_value=?").bind(owner).run();},
    async cleanup(now){await db.prepare('DELETE FROM instagram_state WHERE expires_at <= ?').bind(now).run();await db.prepare("DELETE FROM instagram_state WHERE key IN (SELECT key FROM instagram_state WHERE key LIKE 'post:%' ORDER BY expires_at DESC LIMIT -1 OFFSET 50)").run();}
  };
}

export async function collectPersisted({db,url,fetcher=fetch,now=Date.now,collectorOptions={},route='page'}) {
  const code=shortcode(url);
  if(!['page','embed'].includes(route))throw Object.assign(new Error('不支持的读取方式。'),{status:400,code:'INVALID_ROUTE'});
  const store=createStore(db),key='post:anonymous:'+route+':'+code,sessionKey='session:anonymous';
  let cached=await store.get(key,now());
  if(cached)return {...cached,cacheHit:true,cacheLayer:'d1',upstreamRead:false};
  const owner=crypto.randomUUID();
  if(!await store.acquire(owner,now()))throw Object.assign(new Error('取图服务正在处理另一个请求，请稍后再试。'),{status:503,code:'BUSY',retryAfter:3});
  let collector;
  try {
    cached=await store.get(key,now());
    if(cached)return {...cached,cacheHit:true,cacheLayer:'d1',upstreamRead:false};
    const state=await store.get(sessionKey,now());
    const sessionReused=!!state?.cookies?.some(([,c])=>c.until>now());
    collector=createCollector({...collectorOptions,fetcher,now,serialize:false,state,route});
    const post=await collector.getPost(url);
    // Reuse successful anonymous reads for an hour, bounded by the CDN URL's
    // own expiry. This reduces upstream traffic; it does not unblock new posts.
    let until=now()+3600000;
    for(const p of post.photos){const expiry=new URL(p.url).searchParams.get('oe');if(expiry&&/^[\da-f]+$/i.test(expiry))until=Math.min(until,parseInt(expiry,16)*1000-60000);}
    if(until>now())await store.set(key,post,until);
    return {...post,cacheLayer:'none',upstreamRead:true,sessionReused};
  } finally {
    try{if(collector)await store.set(sessionKey,collector.exportSession(),now()+86400000);await store.cleanup(now());}
    finally{await store.release(owner);}
  }
}

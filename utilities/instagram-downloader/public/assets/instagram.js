import {instagramAnalytics as analytics} from './instagram-analytics.js';
import {zipPhotos} from './photo-zip.js';
const $=id=>document.getElementById(id);
let entries=[],controller=null,busy=false,retryUntil=0,retryTimer=null;
try{retryUntil=Number(sessionStorage.getItem('instagram-retry-until'))||0;}catch{}
function syncRetry(){const left=Math.max(0,Math.ceil((retryUntil-Date.now())/1000));$('parse').disabled=busy||left>0;$('parse').textContent=left?`稍后重试（${left}s）`:'获取照片 ↗';if(!left&&retryTimer){clearInterval(retryTimer);retryTimer=null;}}
function pauseRequests(seconds){retryUntil=Math.max(retryUntil,Date.now()+Math.min(3600,Math.max(0,Number(seconds)||0))*1000);try{sessionStorage.setItem('instagram-retry-until',String(retryUntil));}catch{}if(!retryTimer)retryTimer=setInterval(syncRetry,1000);syncRetry();}
const objectURLs=new Set();
function status(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error);}
function downloadStatus(text,error=false){$('download-status').textContent=text;$('download-status').classList.toggle('error',error);}
function syncSelection(){const n=entries.filter(e=>e.checked).length;$('summary').textContent=`共 ${entries.length} 张照片 · 已选 ${n} 张`;$('download').textContent=`打包下载${n?`（${n}）`:''}`;$('download').disabled=busy||!n;}
function setBusy(value){busy=value;$('parse').disabled=value;$('links').disabled=value;$('cancel').hidden=!value;$('select-all').disabled=value;$('select-none').disabled=value;document.querySelectorAll('.single-download').forEach(b=>b.disabled=value);syncSelection();syncRetry();}
function extract(text){
  const found=text.match(/https:\/\/[^\s<>\[\]()，]+/g)||[];
  if(!found.length)throw new Error('请先粘贴完整的 Instagram 帖子链接。');
  const unique=new Map();
  for(const value of found){let url;try{url=new URL(value);}catch{throw new Error('链接格式不正确。');}const m=url.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);if(!['instagram.com','www.instagram.com','m.instagram.com'].includes(url.hostname)||!m)throw new Error('请使用 Instagram 帖子链接，暂不支持主页或分享短链。');unique.set(m[1],`https://www.instagram.com/p/${m[1]}/`);}
  if(unique.size>10)throw new Error('一次最多处理 10 个帖子，请分批粘贴。');
  return [...unique.values()];
}
const proxy=photo=>'/api/instagram?image='+encodeURIComponent(photo.url);
function addError(url,message){const p=document.createElement('p');p.className='post-error';p.textContent=`${url}：${message}`;$('posts').append(p);}
function addPost(post){
  const section=document.createElement('section'),heading=document.createElement('div');heading.className='post-heading';
  const title=document.createElement('strong');title.textContent=post.author?'@'+post.author:post.code;heading.append(title);
  const detail=document.createElement('span');detail.textContent=`${post.photos.length} 张照片${post.skippedVideos?` · 已跳过 ${post.skippedVideos} 个视频`:''}${post.complete===null?' · 网页未提供总数，完整性未确认':''}${post.complete===false?` · 原帖共 ${post.declaredCount} 项，这次只读到一部分`:''}`;heading.append(detail);
  const source=document.createElement('a');source.href=post.url;source.target='_blank';source.rel='noopener noreferrer';source.textContent='查看原帖 ↗';heading.append(source);section.append(heading);
  const grid=document.createElement('div');grid.className='photo-grid';
  for(const photo of post.photos){
    const entry={...photo,code:post.code,checked:true};entries.push(entry);
    const card=document.createElement('div');card.className='photo-card';
    const label=document.createElement('label');label.className='photo-label';
    const input=document.createElement('input');input.type='checkbox';input.checked=true;input.setAttribute('aria-label',`选择 ${post.code} 第 ${photo.index} 张照片`);input.addEventListener('change',()=>{entry.checked=input.checked;syncSelection();});entry.input=input;
    const img=document.createElement('img');img.alt=`${post.author||post.code} 的第 ${photo.index} 张照片`;img.loading='lazy';img.referrerPolicy='no-referrer';img.src=proxy(photo);img.addEventListener('error',()=>{const tip=document.createElement('span');tip.className='image-error';tip.textContent='预览未加载，可重试下载';label.append(tip);},{once:true});
    const meta=document.createElement('div');meta.className='photo-meta';const number=document.createElement('span');number.textContent=String(photo.index).padStart(2,'0');const size=document.createElement('small');size.textContent=`${photo.width} × ${photo.height}`;meta.append(number,size);label.append(img,input,meta);card.append(label);
    const button=document.createElement('button');button.className='single-download';button.type='button';button.textContent='下载这张 ↓';button.disabled=busy;button.addEventListener('click',()=>download([entry],false));card.append(button);grid.append(card);
  }
  section.append(grid);$('posts').append(section);syncSelection();
}
function save(blob,name){const url=URL.createObjectURL(blob);objectURLs.add(url);const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>{URL.revokeObjectURL(url);objectURLs.delete(url);},60000);}
async function readPhoto(entry,signal){
  const response=await fetch(proxy(entry),{signal});if(!response.ok){let message='下载失败，请重新获取照片后重试。';try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
  const type=response.headers.get('content-type')?.split(';')[0],ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/avif':'avif'}[type];
  if(!ext)throw new Error('服务器没有返回照片。');const blob=await response.blob();if(!blob.size||blob.size>24*1024*1024)throw new Error('照片文件为空或过大。');return {name:`${entry.code}/${String(entry.index).padStart(2,'0')}.${ext}`,blob};
}
async function download(selected,archive){
  if(busy||!selected.length)return;controller=new AbortController();setBusy(true);const files=[];let total=0;const eventId=analytics.start('download');
  try{
    for(let i=0;i<selected.length;i++){downloadStatus(`正在准备 ${i+1} / ${selected.length} 张照片…`);const file=await readPhoto(selected[i],controller.signal);total+=file.blob.size;if(total>200*1024*1024)throw new Error('本次照片超过 200 MB，请减少选择并分批下载。');files.push(file);}
    if(controller.signal.aborted)throw new DOMException('Aborted','AbortError');
    downloadStatus('照片已就绪，正在打包…');const blob=archive?await zipPhotos(files):files[0].blob;
    if(controller.signal.aborted)throw new DOMException('Aborted','AbortError');
    save(blob,archive?`instagram-${new Date().toISOString().slice(0,10)}.zip`:files[0].name.replace('/','_'));
    analytics.finish('download','ready',eventId,files.length);
    downloadStatus(`已准备好 ${files.length} 张照片，请在浏览器下载列表中查看。`);
  }catch(error){analytics.finish('download',error.name==='AbortError'?'cancel':'failed',eventId);downloadStatus(error.name==='AbortError'?'已停止下载。':error.message,true);}finally{controller=null;setBusy(false);}
}
$('link-form').addEventListener('submit',async event=>{
  event.preventDefault();if(busy||retryUntil>Date.now())return;let urls;try{urls=extract($('links').value);}catch(error){status(error.message,true);return;}
  entries=[];$('posts').replaceChildren();$('empty').hidden=true;$('results').hidden=false;downloadStatus('');controller=new AbortController();setBusy(true);let failed=0,completed=0;
  try{for(let i=0;i<urls.length;i++){
    const eventId=analytics.start('parse');
    status(`正在获取第 ${i+1} / ${urls.length} 个帖子的照片…`);
    try{const response=await fetch('/api/instagram',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:urls[i]}),signal:controller.signal});let data;try{data=await response.json();}catch{throw new Error('下载服务暂时不可用，请稍后再试。');}if(!response.ok){if(data.retryAfter)pauseRequests(data.retryAfter);throw Object.assign(new Error(data.error||'获取照片失败。'),{stopBatch:data.stopBatch});}addPost(data);completed++;analytics.finish('parse','success',eventId,data.photos.length);}
    catch(error){analytics.finish('parse',error.name==='AbortError'?'cancel':'failed',eventId);if(error.name==='AbortError')throw error;failed++;addError(urls[i],error.message);if(error.stopBatch){for(const remaining of urls.slice(i+1))addError(remaining,'本批次已暂停，未发起请求。');break;}}
  }status(`已处理 ${completed+failed} 个帖子，找到 ${entries.length} 张照片${failed?`；${failed} 个帖子未能读取，请查看下方提示`:''}${completed+failed<urls.length?`；${urls.length-completed-failed} 个未尝试`:''}。`,failed>0);
  }catch(error){status(error.name==='AbortError'?'已停止，已获取的照片可以继续下载。':error.message,true);}finally{controller=null;setBusy(false);}
});
$('cancel').addEventListener('click',()=>controller?.abort());
$('select-all').addEventListener('click',()=>{entries.forEach(e=>{e.checked=true;e.input.checked=true;});syncSelection();});
$('select-none').addEventListener('click',()=>{entries.forEach(e=>{e.checked=false;e.input.checked=false;});syncSelection();});
$('download').addEventListener('click',()=>download(entries.filter(e=>e.checked),true));
window.addEventListener('pagehide',()=>{controller?.abort();for(const url of objectURLs)URL.revokeObjectURL(url);});

if(retryUntil>Date.now())pauseRequests(0);

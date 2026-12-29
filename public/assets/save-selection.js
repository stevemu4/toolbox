import {commitBatch,draft,snapshot,listBatches} from './batch-store.js';
const action=document.getElementById('save-selection');
const notice=document.getElementById('saved-selection');
let writing=false,previous='',lastLink='';
action.addEventListener('save-picks',async event=>{
  const tasks=event.detail;
  if(writing||!tasks.length)return;
  const name='照片 · '+new Date().toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  writing=true;
  notice.textContent='正在保存选择…';
  try {
    const item=draft(name,'photos',tasks.map(t=>t.url));
    for(const t of tasks)if(t.photos.length)item.selections[t.url]=t.photos.map(snapshot);
    const signature=JSON.stringify([item.urls,item.selections]);
    const old=previous===signature && lastLink && (await listBatches()).find(b=>b.id===lastLink&&JSON.stringify([b.urls,b.selections])===signature);
    const saved=old||await commitBatch(item);
    previous=signature;lastLink=saved.id;
    const link=document.createElement('a');
    link.href='/batches/#id='+encodeURIComponent(saved.id);
    link.textContent='打开批次或改名';
    notice.replaceChildren(old?'这份选择已经保存 · ':'已保存到本机 · ',link);
  } catch { notice.textContent='未能保存到本机，请检查浏览器存储权限。'; }
  finally {writing=false;}
});

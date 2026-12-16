import {commitBatch,draft,snapshot} from './batch-store.js';
const action=document.getElementById('save-selection');
const notice=document.getElementById('saved-selection');
let writing=false;
action.addEventListener('save-picks',async event=>{
  const tasks=event.detail;
  if(writing||!tasks.length)return;
  const name=prompt('为这次选择命名。链接与勾选仅保存在当前浏览器。','照片 · '+new Date().toLocaleDateString('zh-CN'));
  if(name===null)return;
  if(!name.trim()||name.trim().length>60){
    notice.textContent='请输入 1 至 60 个字的名称。';
    return;
  }
  writing=true;
  try {
    const item=draft(name,'photos',tasks.map(t=>t.url));
    for(const t of tasks)if(t.photos.length)item.selections[t.url]=t.photos.map(snapshot);
    const saved=await commitBatch(item);
    const link=document.createElement('a');
    link.href='/batches/#id='+encodeURIComponent(saved.id);
    link.textContent='打开「'+saved.title+'」';
    notice.replaceChildren('已保存到本机 · ',link);
  } catch { notice.textContent='未能保存到本机，请检查浏览器存储权限。'; }
  finally {writing=false;}
});

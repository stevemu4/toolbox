import {listBatches} from './batch-store.js';
import {inspectDraft} from '../wechat/workspace.js?v=5';

const id = new URLSearchParams(location.hash.slice(1)).get('batch');
const panel = document.getElementById('import-batch');
const links = document.getElementById('links');
async function offer() {
  const batch = (await listBatches()).find(b=>b.id===id && b.kind==='articles');
  if (!batch) throw Error('此浏览器中找不到文章批次。');
  const incoming = inspectDraft(batch.urls.join('\n'));
  if (incoming.error || incoming.links.length!==batch.urls.length) throw Error('文章清单不完整，请返回工作台检查。');
  panel.append(document.createTextNode(batch.title+' · '+batch.urls.length+' 篇 '));
  const add=document.createElement('button');
  add.type='button';
  add.className='secondary';
  add.textContent='合并到当前草稿';
  const notice=document.createElement('p');
  add.onclick=()=>{
    const draft=inspectDraft(links.value);
    const updated=[links.value.trimEnd(),...incoming.links.filter(url=>!draft.links.includes(url))].filter(Boolean).join('\n');
    const error=inspectDraft(updated).error;
    if(error){notice.textContent=error;return;}
    links.value=updated;
    links.dispatchEvent(new Event('input',{bubbles:true}));
    add.remove();
    notice.textContent='已合并并去重。核对链接后再开始。';
    links.focus();
    history.replaceState(null,'',location.pathname);
  };
  panel.append(add,notice);
}
if(id){
  panel.hidden=false;
  offer().catch(error=>{panel.textContent='无法导入。'+error.message;});
}

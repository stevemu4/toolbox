import {EXTENSION_ID} from './config.js';
import {parseLinks} from './core.js';
const $=id=>document.getElementById(id);
const storage={getItem:key=>localStorage.getItem('wechat-archive:'+key),setItem:(key,value)=>localStorage.setItem('wechat-archive:'+key,value),removeItem:key=>localStorage.removeItem('wechat-archive:'+key)};
let extensionVersion='',connected=false,busy=false,activeId=null,batches=[],selected=storage.getItem('selected')||'',polling=false;
$('links').value=storage.getItem('links')||'';
$('interaction').value=storage.getItem('interaction')==='review'?'review':'auto';
function send(type,data={}){
  return new Promise((resolve,reject)=>{
    if(!globalThis.chrome?.runtime?.sendMessage)return reject(Error('请使用已安装扩展的 Chrome 打开此网页'));
    const timer=setTimeout(()=>reject(Error('连接超时；任务可能已接收，请重新检测进度，不必重复创建')),20000);
    try{chrome.runtime.sendMessage(EXTENSION_ID,{protocol:2,type,...data},r=>{
      clearTimeout(timer);const e=chrome.runtime.lastError;
      if(e)return reject(Error('扩展未连接：请确认扩展已安装、已启用，并在同一个 Chrome 个人资料中打开网页'));
      if(!r?.ok)return reject(Error(r?.error||'扩展未返回结果'));resolve(r);
    });}catch(e){clearTimeout(timer);reject(e);}
  });
}
function node(tag,text,cls){const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;}
function render(){
  $('connection').textContent=connected?`● 扩展 ${extensionVersion} 已连接 · 本机暂存`:'○ 扩展未连接';
  $('count').textContent=`识别到 ${parseLinks($('links').value).length} 篇文章`;
  const b=batches.find(b=>b.id===selected)||batches[0];if(b)selected=b.id;
  $('batches').replaceChildren(...batches.map(b=>{const o=node('option',`${new Date(b.createdAt).toLocaleString()} · ${b.jobs.length} 篇`);o.value=b.id;return o;}));$('batches').value=selected;
  $('start').disabled=!connected||busy||!!activeId||!parseLinks($('links').value).length;
  $('downloads').disabled=!connected||busy;
  $('stop').disabled=!connected||busy||!activeId;
  $('retry').disabled=!connected||busy||!!activeId||!b?.jobs.some(j=>['failed','stopped','warning'].includes(j.status))||b?.archiveMode!=='zip'||['downloading','downloaded','cleanup-pending'].includes(b?.package?.status);
  const jobs=b?.jobs||[];const complete=jobs.filter(j=>['done','warning','failed','stopped'].includes(j.status)).length;
  $('progress').max=Math.max(1,jobs.length);$('progress').value=complete;
  $('summary').textContent=b?`${activeId===b.id?(jobs.some(j=>j.status==='waiting')?'等待你展开文章':'处理中'):'处理记录'} · 已生成 ${jobs.filter(j=>j.status==='done').length} · 需检查 ${jobs.filter(j=>j.status==='warning').length} · 失败 ${jobs.filter(j=>j.status==='failed').length} · ${complete}/${jobs.length}`:'等待开始';
  const box=$('archive');box.replaceChildren();
  if(b?.archiveMode==='zip'){
    const pkg=b.package||{},labels={collecting:'正在收集本批内容',building:'正在打包 ZIP…',ready:'ZIP 已准备好',downloading:'正在下载 ZIP…',downloaded:'ZIP 已下载 · 临时内容已清理','cleanup-pending':'ZIP 已下载 · 临时内容待清理','needs-build':'临时内容已保留，可重新打包'};
    box.hidden=false;box.append(node('strong',labels[pkg.status]||'准备 ZIP'));
    if(pkg.bytes)box.append(node('p',`${pkg.count} 个文件 · ${pkg.bytes<1048576?Math.max(1,Math.round(pkg.bytes/1024))+' KB':(pkg.bytes/1024/1024).toFixed(1)+' MB'}`,'hint'));
    if(['ready','downloading'].includes(pkg.status)){
      const button=node('button',pkg.status==='downloading'?'下载中…':'下载本批 ZIP');button.disabled=!connected||busy||!!activeId||pkg.status==='downloading';button.onclick=()=>act('downloadZip',{batchId:b.id});box.append(button);
    }
    if(pkg.status==='needs-build'){
      const button=node('button','重新打包 ZIP');button.disabled=!connected||busy||!!activeId;button.onclick=()=>act('buildZip',{batchId:b.id});box.append(button);
    }
    if(pkg.receipt){const button=node('button','在文件夹中显示 ZIP','secondary');button.disabled=!connected||busy;button.onclick=()=>act('show',{batchId:b.id,downloadId:pkg.receipt.id});box.append(button);}
    if(pkg.error)box.append(node('p',pkg.error,'warn'));
    box.append(node('p',pkg.status==='downloaded'?'文件已保存到你的电脑。本批临时截图和 ZIP 已清理，需要再次生成请重新采集。':'文件仅暂存在当前 Chrome 中。下载成功后自动清理；取消或失败会保留，供你重试。','hint'));
  }else{box.hidden=true;}
  const expanded=new Set([...$('jobs').querySelectorAll('details[open]')].map(d=>d.dataset.url));
  $('jobs').replaceChildren(...jobs.map(j=>{
    const li=node('li','');li.append(node('div',j.title||j.url,'job-title'),node('div',j.message,'job-state '+(j.status==='failed'?'error':j.status==='warning'?'warn':'')));
    const link=node('a','打开原文');link.href=j.url;link.target='_blank';link.rel='noopener';li.append(link);
    if(j.status==='waiting'){
      link.remove();const actions=node('div','','actions');
      const focus=node('button','去原文章点开','secondary'),resume=node('button','已展开，继续截图');
      for(const button of [focus,resume])button.disabled=busy||!connected;
      focus.onclick=()=>act('focusArticle',{batchId:b.id,token:j.interaction.token});
      resume.onclick=()=>act('resume',{batchId:b.id,token:j.interaction.token});
      actions.append(focus,resume);li.append(actions);
    }
    if(j.imageCheck)li.append(node('p',`普通图片 ${j.imageCheck.total} 张 · 背景 / SVG 资源 ${j.imageCheck.decorativeTotal??'旧版未检查'} · 未完整加载 ${j.imageCheck.missing+(j.imageCheck.decorativeMissing||0)} 张`,'hint'));
    if(j.files?.length){const details=node('details','');details.dataset.url=j.url;details.open=expanded.has(j.url);details.append(node('summary',`${b.archiveMode==='zip'?'已生成':'已完成下载'} ${j.files.length} 个文件（含重试历史）`));for(const f of j.files){const row=node('p','');row.append(node('span',f.filename.split(/[/\\]/).pop()+(f.width?` · ${f.width} × ${f.height}`:'')+' '));if(Number.isInteger(f.id)){const button=node('button','在文件夹中显示','text');button.onclick=()=>act('show',{batchId:b.id,downloadId:f.id});row.append(button);}details.append(row);}li.append(details);}
    return li;
  }));
  if(b)$('batch-status')?.remove();
  if(b){const p=node('p',`${b.message} · 批次 ${b.id}`,'hint');p.id='batch-status';$('jobs').after(p);}
  storage.setItem('selected',selected);
}
async function refresh(){
  if(polling)return;polling=true;
  try{const ping=await send('ping');if(Number(ping.version?.split('.')[0])<2 || (Number(ping.version?.split('.')[0])===2 && Number(ping.version?.split('.')[1])<4))throw Error('请安装或更新至 2.4 版扩展，再点击重新检测');extensionVersion=ping.version;const r=await send('status');connected=true;$('notice').textContent='';batches=r.state.batches;activeId=r.activeId;render();}
  catch(e){connected=false;render();$('notice').textContent=e.message;$('setup').open=true;}
  finally{polling=false;}
}
async function act(type,data={}){
  busy=true;render();
  try{const r=await send(type,data);if(r.batchId){selected=r.batchId;storage.removeItem('pending');} $('notice').textContent=type==='stop'?'正在停止，请等待当前操作结束':type==='show'?'已请求在本机文件夹中显示':'';await refresh();}
  catch(e){$('notice').textContent=e.message;}
  finally{busy=false;render();}
}
function submit(type){
  const data=type==='start'?{text:$('links').value,options:{segments:$('segments').checked,pace:Number($('pace').value),interaction:$('interaction').value}}:{batchId:selected,interaction:$('interaction').value};
  const signature=JSON.stringify({type,...data});let pending;
  try{pending=JSON.parse(storage.getItem('pending'));}catch{}
  if(pending?.signature!==signature)pending={signature,requestId:crypto.randomUUID()};
  storage.setItem('pending',JSON.stringify(pending));act(type,{...data,requestId:pending.requestId});
}
$('links').oninput=()=>{storage.setItem('links',$('links').value);render();};
$('start').onclick=()=>submit('start');$('retry').onclick=()=>submit('retry');
$('stop').onclick=()=>act('stop',{batchId:activeId});$('downloads').onclick=()=>act('downloads');$('reconnect').onclick=refresh;
$('batches').onchange=()=>{selected=$('batches').value;render();};
$('interaction').onchange=()=>storage.setItem('interaction',$('interaction').value);
render();refresh();setInterval(()=>{if(!document.hidden)refresh();},3000);

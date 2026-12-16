import {createCapture} from './capture.js';
import {createInteractionGate} from './interaction.js';
import {parseLinks} from './core.js';
import {createArchiveStore} from './archive-store.js';
import {createArchiveManager, retainBatchHistory} from './archive.js';
navigator.locks.request('wechat-archive-runner',{ifAvailable:true},async lock=>{
if(!lock){document.getElementById('state').textContent='另一个采集运行页已打开。正在关闭重复页面。';const tab=await chrome.tabs.getCurrent();if(tab)await chrome.tabs.remove(tab.id);return;}
let state={batches:[]},active=null,stopping=false;
const gate=createInteractionGate();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function compactArchiveState(snapshot){
  const copy=structuredClone(snapshot);
  for(const b of copy.batches||[]){
    for(const j of b.jobs||[]){
      if(j.imageCheck&&(j.imageCheck.images||j.imageCheck.decorative)){
        j.imageCheck={
          total:j.imageCheck.total||0,missing:j.imageCheck.missing||0,
          backgroundCount:j.imageCheck.backgroundCount||0,svgImageCount:j.imageCheck.svgImageCount||0,
          decorativeTotal:j.imageCheck.decorativeTotal??0,decorativeMissing:j.imageCheck.decorativeMissing||0,
        };
      }
    }
  }
  return copy;
}
let writes=Promise.resolve(),readError;
const save=async()=>{
  if(readError)throw readError;
  document.getElementById('state').textContent=active?`${active.id}\n${active.jobs.map(j=>`${j.title||j.url}\n${j.message}`).join('\n\n')}`:'当前没有运行中的任务。可回到网页开始。';
  const snapshot=compactArchiveState(state);
  writes=writes.catch(()=>{}).then(async()=>{
    try{
      await chrome.storage.local.set({archiveState:snapshot});
    }catch(error){
      // Recover from quota pressure by pruning downloaded history batches and retrying once.
      const trimmed={...snapshot,batches:snapshot.batches.filter((b,i)=>i<5||(b.archiveMode==='zip'&&b.package?.status!=='downloaded'))};
      if(trimmed.batches.length<snapshot.batches.length){
        await chrome.storage.local.set({archiveState:trimmed});
        const removed=new Set(snapshot.batches.filter(b=>!trimmed.batches.includes(b)).map(b=>b.id));
        state.batches=state.batches.filter(b=>!removed.has(b.id));
        return;
      }
      throw error;
    }
  });
  await writes;
};
const archiveStore=createArchiveStore();
const archive=createArchiveManager({store:archiveStore,downloads:chrome.downloads,onChange:()=>save(),save:(blob,filename,onStarted)=>createCapture({options:{},isStopping:()=>false,update:save}).saveBlob(blob,filename,onStarted)});
async function readHistory(){
  try{
    const old=await chrome.storage.local.get('archiveState');
    if(Object.hasOwn(old,'archiveState') && !Array.isArray(old.archiveState?.batches))throw Error('批次索引格式异常');
    state=old.archiveState??{batches:[]};
    readError=null;
    for(const b of state.batches)if(['running','stopping'].includes(b.status)){
      b.status='interrupted';b.message='上次采集中断，请重试未完成项目';
      for(const j of b.jobs)if(['running','queued','waiting'].includes(j.status)){j.status='stopped';j.message='采集页关闭或 Chrome 退出，可重试';if(j.interaction){j.interaction.state='interrupted';delete j.interaction.token;}}
    }
    for(const b of state.batches)if(b.archiveMode==='zip'){try{await archive.recover(b);}catch(e){b.message='恢复临时 ZIP 失败：'+e.message;}}
    await save().catch(e=>{document.getElementById('state').textContent='初始化保存状态失败：'+e.message;});
  }catch(e){
    readError=Error('历史读取失败，已暂停写入。请重新检测连接：'+e.message);
    document.getElementById('state').textContent=readError.message;
  }
}
const ready=readHistory();
async function buildArchive(b){
  await archive.build(b,async()=>{
    const report={...b,package:undefined};
    const receipt=await archive.stage(b.id,new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),`${b.folder}/任务结果_${b.requests.length}.json`);
    b.reports=(b.reports||[]).filter(file=>file.filename!==receipt.filename);
    b.reports.push(receipt);
  });
  b.message=b.package.status==='ready'?'ZIP 已准备好，请点击下载；下载完成后自动清理临时内容':b.package.error;
}
async function runBatch(b){
  let blank,windowId,api;
  try{
    const w=await chrome.windows.create({url:'about:blank',type:'normal',width:1100,height:950,focused:true});
    windowId=w.id;blank=w.tabs?.[0]?.id;
    api=createCapture({windowId,options:b.options,storeBlob:(blob,filename)=>archive.stage(b.id,blob,filename),isStopping:()=>stopping,waitForInteraction:async(j,reason)=>{
      const waiting=gate.wait(j,reason);
      // Register a rejection handler immediately, even if stop arrives while saving state.
      const outcome=waiting.then(()=>null,e=>e);
      j.status='waiting';j.message=reason+'。请在原文章页点击展开，等待内容显示后，回到网页点击「已展开，继续截图」。';
      try{await save();}catch(e){gate.cancel(e);await outcome;throw e;}
      const error=await outcome;if(error)throw error;
    },update:async(j,message,status)=>{
      j.message=message;if(status)j.status=status;j.updatedAt=new Date().toISOString();await save();
    }});
    for(let i=0;i<b.jobs.length;i++){
      if(stopping)break;
      const j=b.jobs[i];if(j.status!=='queued')continue;
      j.attempt++;await api.runArticle(j,i,b.folder);await save();
      if(i<b.jobs.length-1&&!stopping)await delay(1200);
    }
    b.status=stopping?'stopped':'complete';b.message=stopping?'任务已停止，已生成内容将打包':'采集结束，正在打包';
  }catch(e){b.status=stopping?'stopped':'interrupted';b.message=e.message;}
  finally{
    for(const j of b.jobs)if(['queued','running','waiting'].includes(j.status)){j.status='stopped';j.message='尚未完成，可重试';}
    b.finishedAt=new Date().toISOString();await save();
    // Include the audit report in the ZIP; no per-file browser downloads.
    stopping=false;
    try{
      await buildArchive(b);
    }catch(e){b.package={status:'needs-build',error:e.message};b.message='打包未完成，临时内容已保留：'+e.message;}
    if(blank)await chrome.tabs.remove(blank).catch(()=>{});
    active=null;await save();
  }
}
async function handle(m){
  await ready;
  if(m.type==='ready')return {ok:true};
  // Only a successful status refresh may unlock mutations after a read failure.
  if(readError && m.type==='status')await readHistory();
  if(readError)throw readError;
  if(m.type==='status')return {ok:true,state,activeId:active?.id||null};
  if(m.type==='downloads'){await chrome.tabs.create({url:'chrome://downloads/'});return {ok:true};}
  const b=state.batches.find(b=>b.id===m.batchId);
  if(['resume','focusArticle'].includes(m.type)){
    const pending=gate.current();
    if(active?.id!==m.batchId||!pending||pending.token!==m.token)throw Error('这条展开请求已失效，请刷新进度');
    const tab=await chrome.tabs.get(pending.job.tabId);
    if(parseLinks(tab.url||'')[0]!==pending.job.url)throw Error('该标签页已跳转，请回到原文章再继续');
    if(m.type==='focusArticle'){
      await chrome.windows.update(tab.windowId,{focused:true});await chrome.tabs.update(tab.id,{active:true});
    }else gate.resume(m.token);
    return {ok:true};
  }
  if(['downloadZip','buildZip'].includes(m.type)){
    if(!b||b.archiveMode!=='zip')throw Error('此批次没有临时 ZIP，请重新开始采集');
    if(active?.id===b.id)throw Error('请等待此批次采集结束');
    if(m.type==='downloadZip')await archive.download(b);
    else {if(['downloaded','cleanup-pending'].includes(b.package?.status))throw Error('临时内容已清理，请重新采集');await buildArchive(b);}
    return {ok:true};
  }
  if(m.type==='show'){
    const file=b?.jobs.flatMap(j=>j.files||[]).concat(b?.reports||[],b?.package?.receipt?[b.package.receipt]:[]).find(f=>f.id===m.downloadId);
    if(!file)throw Error('下载记录不属于这个批次');
    const [item]=await chrome.downloads.search({id:file.id});
    if(!item||!item.exists||item.state!=='complete')throw Error('本机文件已删除、移动或下载记录已清理');
    await chrome.downloads.show(file.id);return {ok:true};
  }
  if(m.type==='stop'){
    if(active?.id!==m.batchId)throw Error('这个批次没有运行');
    if(active.status!=='running')throw Error('采集已结束或正在停止，无法再次停止');
    stopping=true;active.status='stopping';active.message='正在停止，等待当前操作释放';gate.cancel(Error('任务已停止'));await save();return {ok:true};
  }
  if(!['start','retry'].includes(m.type))throw Error('未知操作');
  const duplicate=state.batches.find(b=>b.requests.includes(m.requestId));
  if(duplicate)return {ok:true,batchId:duplicate.id,duplicate:true};
  if(active)throw Error('已有批次运行中，请等待或停止');
  const previousBatches = state.batches;
  let next;
  if(m.type==='retry'){
    if(!b)throw Error('找不到批次');
    if(b.archiveMode!=='zip')throw Error('旧版批次已下载到本机；请点击开始保存创建 ZIP 批次');
    if(archive.isDownloading(b.id))throw Error('ZIP 正在下载，请等待完成');
    if(['downloaded','cleanup-pending'].includes(b.package?.status))throw Error('此批次临时内容已清理，请重新开始采集');
    if(!b.jobs.some(j=>['failed','stopped','warning'].includes(j.status)))throw Error('没有需要重试的文章');
    // Leave jobs retryable when the temporary ZIP cannot be invalidated.
    next=structuredClone(b);
    await archive.invalidate(next);
    for(const j of next.jobs)if(['failed','stopped','warning'].includes(j.status)){
      j.history||=[];j.history.push({attempt:j.attempt,status:j.status,message:j.message,fileIds:(j.files||[]).map(f=>f.id)});
      // Keep old receipts available in the UI and JSON.
      j.status='queued';j.message='等待重试';j.failureCode=null;
    }
    next.requests.push(m.requestId);
    if(m.interaction)next.options.interaction=m.interaction;
    state.batches=previousBatches.map(batch=>batch===b?next:batch);
  }else{
    const id=crypto.randomUUID();
    next={id,archiveMode:'zip',package:{status:'collecting'},requests:[m.requestId],createdAt:new Date().toISOString(),folder:'微信推文存档/'+new Date().toISOString().replace(/[:.]/g,'-')+'_'+id.slice(0,8),options:m.options,jobs:m.urls.map(url=>({url,status:'queued',message:'等待处理',attempt:0,files:[]}))};
    state.batches=retainBatchHistory([next,...state.batches]);
  }
  next.status='running';next.message='开始采集';active=next;stopping=false;
  try {
    await save();
  } catch (error) {
    // No article has started. Release the slot and leave the request reusable.
    active=null;
    state.batches=previousBatches;
    if(m.type==='retry') b.package={status:'needs-build',error:'上次提交未保存，可重试或重新打包'};
    await save().catch(()=>{});
    throw error;
  }
  void runBatch(next).catch(async e=>{next.status='interrupted';next.message=e.message;active=null;await save();});
  return {ok:true,batchId:next.id};
}
// Only the service worker may dispatch commands; external pages never address this listener directly.
let serial=Promise.resolve();
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.target!=='runner'||sender.id!==chrome.runtime.id||sender.tab||(sender.url&&sender.url!==chrome.runtime.getURL('background.js')))return;
  const p=serial.then(()=>handle(m));serial=p.catch(()=>{});
  p.then(reply,e=>reply({ok:false,error:e.message}));return true;
});
chrome.tabs.onRemoved.addListener(tabId=>{if(gate.current()?.job.tabId===tabId)gate.cancel(Error('等待展开的文章页已关闭，请重试'));});
await new Promise(()=>{}); // Keep the exclusive lock for this page's lifetime.
}).catch(e=>{document.getElementById('state').textContent='运行页初始化失败：'+e.message;});

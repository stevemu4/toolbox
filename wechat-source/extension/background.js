import {trusted,validate,ENTRY_URL} from './protocol.js';
let serial=Promise.resolve();
const runnerURL=chrome.runtime.getURL('runner.html');
async function ensureRunner(){
  const contexts=await chrome.runtime.getContexts({contextTypes:['TAB'],documentUrls:[runnerURL]});
  let tab=contexts.length?{id:contexts[0].tabId}:null;
  if(!tab) tab=await chrome.tabs.create({url:runnerURL,active:false});
  await chrome.storage.session.set({runnerTabId:tab.id});
  await chrome.tabs.update(tab.id,{autoDiscardable:false});
  for(let i=0;i<60;i++){
    try { const r=await chrome.runtime.sendMessage({target:'runner',type:'ready'}); if(r?.ok)return; } catch {}
    await new Promise(r=>setTimeout(r,100));
  }
  throw Error('采集页未就绪，请重新打开扩展');
}
async function hasRunner(){
  const contexts=await chrome.runtime.getContexts({contextTypes:['TAB'],documentUrls:[runnerURL]});
  return contexts.length>0;
}
async function handle(message,sender){
  if(!trusted(sender))throw Error('来源未获允许');
  const m=validate(message);
  if(m.type==='ping')return {ok:true,version:chrome.runtime.getManifest().version,extensionId:chrome.runtime.id};
  if(m.type==='status' && !(await hasRunner())){
    const {archiveState}=await chrome.storage.local.get('archiveState');
    const state=archiveState||{batches:[]};
    const needsRecovery=state.batches.some(b=>['running','stopping'].includes(b.status) ||
      ['building','collecting','downloading','cleanup-pending'].includes(b.package?.status));
    if(!needsRecovery)return {ok:true,state,activeId:null};
  }
  await ensureRunner();
  return await chrome.runtime.sendMessage({...m,target:'runner'});
}
chrome.runtime.onMessageExternal.addListener((m,sender,reply)=>{
  const p=serial.then(()=>handle(m,sender)); serial=p.catch(()=>{});
  p.then(reply,e=>reply({ok:false,error:e.message})); return true;
});
chrome.action.onClicked.addListener(()=>chrome.tabs.create({url:ENTRY_URL}));
chrome.tabs.onRemoved.addListener(tabId=>{
  const cleanup=async()=>{
    const session=await chrome.storage.session.get('runnerTabId');if(session.runnerTabId!==tabId)return;
    await chrome.storage.session.remove('runnerTabId');
    const {archiveState}=await chrome.storage.local.get('archiveState');if(!archiveState)return;
    for(const b of archiveState.batches)if(['running','stopping'].includes(b.status)){
      b.status='interrupted';b.message='采集运行页已关闭，可重试未完成项目';
      for(const j of b.jobs)if(['running','queued','waiting'].includes(j.status)){
        if(j.tabId){
          await chrome.debugger.sendCommand({tabId:j.tabId},'Emulation.clearDeviceMetricsOverride').catch(()=>{});
          await chrome.debugger.detach({tabId:j.tabId}).catch(()=>{});
        }
        j.status='stopped';j.message='采集页已关闭，可重试';if(j.interaction){j.interaction.state='interrupted';delete j.interaction.token;}
      }
    }
    const pending=await chrome.downloads.search({state:'in_progress'});
    for(const d of pending)if(d.url?.startsWith('blob:'+chrome.runtime.getURL('')))await chrome.downloads.cancel(d.id).catch(()=>{});
    await chrome.storage.local.set({archiveState});
  };
  serial=serial.then(cleanup).catch(()=>{});
});

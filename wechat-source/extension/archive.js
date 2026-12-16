import {makeZip} from './zip.js';
// Batches are ordered newest first. Unclaimed ZIPs never consume a history slot.
export function retainBatchHistory(batches) {
  let archived = 0;
  return batches.filter(batch => {
    if (batch.archiveMode === 'zip' && batch.package?.status !== 'downloaded') return true;
    return ++archived <= 30;
  });
}

// Only the latest successful attempt is required. Earlier attempts remain in the ZIP
// when available but missing remnants must not prevent a successful recapture.
export function checkStaged(batch, entries) {
  const files = new Map(entries.filter(entry => entry.batchId === batch.id)
    .map(entry => [entry.filename, entry.blob?.size]));
  const missing = [];
  for (const [index, job] of (batch.jobs ?? []).entries()) {
    if (!['done','warning'].includes(job.status)) continue;
    const receipts = (job.files ?? []).filter(file => !job.folder ||
      file.filename?.startsWith(job.folder + '/'));
    const absent = receipts.filter(file => !file.bytes || files.get(file.filename) !== file.bytes);
    const complete = ['.png','.txt'].every(ext => receipts.some(file => file.filename?.endsWith(ext)));
    if (!absent.length && complete) continue;
    job.status = 'failed';
    job.failureCode = 'missing-staged-file';
    const names = absent.map(file => file.filename?.split('/').pop()).join('、');
    job.message = '暂存不完整，请补采本篇' + (names ? '：' + names : '（缺截图或正文回执）');
    missing.push(index + 1);
  }
  if (missing.length) throw Error('第 ' + missing.join('、') + ' 篇暂存不完整，请补采或重新打包其余内容。');
}

// Successful browser download completion is the only signal that permits automatic deletion.
export function createArchiveManager({store,downloads,save,onChange=async()=>{}}){
 const running=new Map();
 const summary=p=>({status:p.status,filename:p.filename,bytes:p.blob.size,count:p.count,downloadId:p.downloadId,error:p.error});
 async function clearCompleted(b,p,receipt){
   b.package={...summary(p),status:'downloaded',receipt,error:null};
   // Persist the completion receipt before removing data, so a crash can safely resume cleanup.
   await onChange(b);
   try{await store.clearBatch(b.id);}
   catch(e){b.package.status='cleanup-pending';b.package.error='ZIP 已下载，临时文件待清理：'+e.message;}
   await onChange(b);
 }
 async function failure(b,p,error){p.status='ready';delete p.downloadId;p.error=error.message;await store.putPackage(p);b.package=summary(p);await onChange(b);}
 function track(b,p,operation){
   const task=operation().catch(e=>failure(b,p,e).catch(()=>{})).finally(()=>running.delete(b.id));running.set(b.id,task);return task;
 }
 return {
  stage:(batchId,blob,filename)=>store.putFile(batchId,filename,blob),
  async build(b,writeReport){
   if(running.has(b.id))throw Error('ZIP 正在下载，请等待完成');
   b.package={status:'building'};await onChange(b);
   try{
   let entries=await store.files(b.id);
   checkStaged(b,entries);
   if(writeReport){
     await writeReport();
     entries=await store.files(b.id);
     checkStaged(b,entries);
   }
   if(!entries.length)throw Error('没有可打包文件，请重新采集');
   if (!entries.some(entry=>!entry.filename.endsWith('.json'))) {
     b.package={status:'report-only',error:'没有生成文章文件，仅保留任务报告。请重试未完成文章。'};
     await onChange(b);
     return;
   }
   const blob=await makeZip(entries),p={batchId:b.id,blob,filename:b.folder.split('/').pop()+'.zip',count:entries.length,status:'ready'};
   await store.putPackage(p);b.package=summary(p);await onChange(b);
   }catch(e){b.package={status:'needs-build',error:e.message};await onChange(b);throw e;}
  },
  async invalidate(b){await store.removePackage(b.id);b.package={status:'collecting'};},
  async download(b){
   if(running.has(b.id))return;
   if(['downloaded','cleanup-pending'].includes(b.package?.status))throw Error('ZIP 已下载，临时内容已清理或正在清理；请查看本机下载文件');
   if(b.package?.status!=='ready')throw Error('请先确认暂存文件并重新打包');
   const p=await store.getPackage(b.id);if(!p)throw Error('临时 ZIP 不存在，请重新生成或采集');
   p.status='downloading';p.error=null;await store.putPackage(p);b.package=summary(p);await onChange(b);
   void track(b,p,async()=>{
     const receipt=await save(p.blob,p.filename,async id=>{p.downloadId=id;await store.putPackage(p);b.package=summary(p);await onChange(b);});
     if(receipt.state!=='complete')throw Error('下载尚未完成，临时 ZIP 已保留');
     await clearCompleted(b,p,receipt);
   });
  },
  async recover(b){
   const p=await store.getPackage(b.id);
   if(['downloaded','cleanup-pending'].includes(b.package?.status)){
     // A persisted receipt means the completed download was verified before cleanup began.
     if(b.package.receipt?.state==='complete'){await store.clearBatch(b.id);b.package.status='downloaded';b.package.error=null;await onChange(b);}return;
   }
   if(!p && b.package?.status==='report-only')return;
   if(p && b.package?.status==='needs-build' && p.status!=='downloading')return;
   if(!p){if(b.archiveMode==='zip'&&!['running','stopping'].includes(b.status)){b.package={status:'needs-build'};await onChange(b);}return;}
   if(p.status==='downloading'&&p.downloadId!==undefined){
     const [item]=await downloads.search({id:p.downloadId});
     if(item?.state==='complete'){await clearCompleted(b,p,{id:item.id??p.downloadId,filename:item.filename,bytes:item.fileSize,state:item.state});return;}
     if(item?.state==='in_progress'){
       await downloads.cancel(p.downloadId); // A revoked old blob URL must not race a fresh download.
     }
     await failure(b,p,Error('上次下载中断，ZIP 已保留，请重新下载'));return;
   }
   p.status='ready';await store.putPackage(p);b.package=summary(p);await onChange(b);
  },
  isDownloading:batchId=>running.has(batchId),
  settled:batchId=>running.get(batchId)||Promise.resolve(),
 };
}

export function createArchiveStore(name='wechat-archive-files-v1'){
 let opening;
 function db(){return opening||=(new Promise((resolve,reject)=>{
   const r=indexedDB.open(name,1);
   r.onupgradeneeded=()=>{const files=r.result.createObjectStore('files',{keyPath:['batchId','filename']});files.createIndex('batch','batchId');r.result.createObjectStore('packages',{keyPath:'batchId'});};
   r.onsuccess=()=>resolve(r.result);r.onerror=()=>{opening=null;reject(r.error);};
 }));}
 async function transaction(stores,mode,action){const database=await db();return new Promise((resolve,reject)=>{
   const tx=database.transaction(stores,mode);let result;
   tx.oncomplete=()=>resolve(typeof result==='function'?result():result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('临时存储操作中断'));
   try{result=action(tx);}catch(e){tx.abort();reject(e);}
 });}
 return {
  async putFile(batchId,filename,blob){
    await transaction(['files'],'readwrite',tx=>{tx.objectStore('files').put({batchId,filename,blob});});
    return {filename,bytes:blob.size,state:'staged'};
  },
  async files(batchId){return transaction(['files'],'readonly',tx=>{const r=tx.objectStore('files').index('batch').getAll(batchId);return ()=>r.result;});},
  async getPackage(batchId){return transaction(['packages'],'readonly',tx=>{const r=tx.objectStore('packages').get(batchId);return ()=>r.result;});},
  async putPackage(pkg){return transaction(['packages'],'readwrite',tx=>{tx.objectStore('packages').put(pkg);});},
  async removePackage(batchId){return transaction(['packages'],'readwrite',tx=>{tx.objectStore('packages').delete(batchId);});},
  async clearBatch(batchId){return transaction(['files','packages'],'readwrite',tx=>{
    tx.objectStore('packages').delete(batchId);const r=tx.objectStore('files').index('batch').openCursor(batchId);
    r.onsuccess=()=>{const cursor=r.result;if(cursor){cursor.delete();cursor.continue();}};
  });},
 };
}

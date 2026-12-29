/**
 * @typedef {{index:number,width:number,height:number,path:string,checked:boolean,missing?:boolean}} Choice
 * @typedef {{id:string, revision:number, title:string, updated:number, kind:'photos'|'articles',
 *   urls:string[], selections:Record<string,Choice[]>, exports:{at:number,count:number,partial:boolean}[]}} Batch
 */
const name = 'toolbox-workbench';
const table = 'batches';

/** @returns {Promise<IDBDatabase>} */
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(table, {keyPath: 'id'});
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

/** @returns {Promise<Batch[]>} */
export async function listBatches() {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(table);
      const request = tx.objectStore(table).getAll();
      tx.oncomplete = () => resolve(request.result.sort((a,b) => b.updated - a.updated));
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

/** @param {string} title @param {Batch['kind']} kind @param {string[]} urls @returns {Batch} */
export function draft(title, kind, urls) {
  return {id:crypto.randomUUID(), revision:0, title:title.trim(), kind, urls,
    updated:Date.now(), selections:{}, exports:[]};
}

/**
 * Verify the revision and update in the same transaction. A closed tab cannot
 * recreate a deleted batch or overwrite a second tab's newer selection.
 * Undo only restores an absent key. Advance past the deleted revision so older
 * open tabs cannot silently overwrite a restored record.
 * @param {Batch} data @param {boolean} [remove] @param {boolean} [undo] @returns {Promise<Batch>}
 */
export async function commitBatch(data, remove=false, undo=false) {
  const next = structuredClone(data);
  if (!next.title || next.title.length>60 || !next.urls.length ||
      next.urls.length > (next.kind === 'photos' ? 10 : 100)) throw Error('请检查名称和链接数量。');
  const db = await open();
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction(table, 'readwrite');
      const store = tx.objectStore(table);
      const request = store.get(next.id);
      let conflict = false;
      request.onsuccess = () => {
        if (undo ? (remove || !!request.result || next.revision < 2) : (request.result?.revision ?? 0) !== next.revision) {
          conflict = true;
          tx.abort();
          return;
        }
        next.revision++;
        next.updated=Date.now();
        if (remove) store.delete(next.id);
        else store.put(next);
      };
      tx.onabort = () => reject(conflict ? Error('另一页已修改或移除此批次。本页未覆盖它，请另存副本或刷新。') : tx.error);
      tx.oncomplete = () => resolve(next);
    });
  } finally { db.close(); }
}

/** @param {{url:string,index:number,width?:number,height?:number,missing?:boolean,input:HTMLInputElement}} photo
 * @returns {Choice} */
export function snapshot(photo) {
  // Signed query parameters can expire and must never be retained.
  return {path:new URL(photo.url).pathname, index:photo.index, width:photo.width || 0,
    height:photo.height || 0, checked:photo.input.checked, missing:Boolean(photo.missing)};
}

/** @param {Choice[]} previous @param {Choice} entry */
export function findChoice(previous, entry) {
  return previous.find(old => old.index === entry.index && old.path === entry.path &&
    old.width === entry.width && old.height === entry.height);
}

/** Mixed pastes are committed together, even if the second write fails.
 * @param {Batch[]} items @returns {Promise<Batch[]>} */
export async function createBatches(items) {
  if(!items.length || items.some(b=>b.revision!==0 || !b.title || !b.urls.length ||
    b.title.length>60 || b.urls.length>(b.kind==='photos'?10:100))) throw Error('请核对批次名称和数量。');
  const db=await open();
  const records=items.map(b=>({...b,revision:1}));
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(table,'readwrite');
      tx.oncomplete=()=>resolve(records);
      tx.onabort=()=>reject(tx.error);
      for(const row of records)tx.objectStore(table).add(row);
    });
  }finally{db.close();}
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import 'fake-indexeddb/auto';

test('2.4.1 archive survives candidate upgrade and simulated Chrome receipt, byte for byte',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'toolbox-upgrade-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  const load=async(version,root)=>{
    const folder='wechat-archive-extension-'+version;
    const zip=join(root,folder+'.zip');
    if(root==='tests/fixtures')assert.equal(
      createHash('sha256').update(await readFile(zip)).digest('hex'),
      '17b616214f167ea9b7e96b2fd4c7c50434db25f9b4dc26355a2a84212873d64b'
    );
    if(process.platform==='darwin')execFileSync('/usr/bin/ditto',['-x','-k',zip,dir]);
    else execFileSync('unzip',['-q',zip,'-d',dir]);
    const f=pathToFileURL(join(dir,folder)).href+'/';
    const {createArchiveStore}=await import(f+'archive-store.js');
    const {createArchiveManager}=await import(f+'archive.js');
    const manifest=JSON.parse(await readFile(join(dir,folder,'manifest.json'),'utf8'));
    return {createArchiveManager,createArchiveStore,manifest};
  };
  const {version}=JSON.parse(await readFile('wechat-source/extension/manifest.json','utf8'));
  const v1=await load('2.4.1','tests/fixtures'),oldStore=v1.createArchiveStore(),old=v1.createArchiveManager({store:oldStore});
  const b={id:'old',folder:'demo',status:'complete',archiveMode:'zip',jobs:[{status:'done',folder:'demo/001',files:[]}]};
  for(const name of ['article.png','body.txt']){
    b.jobs[0].files.push(await old.stage(b.id,new Blob(['article']),'demo/001/'+name));
  }
  await old.build(b);
  const prev=await oldStore.getPackage('old');
  assert.equal(prev.status,'ready');
  const v2=await load(version,'public/downloads'),newStore=v2.createArchiveStore();
  let claimed;
  const fresh=v2.createArchiveManager({store:newStore,save:async(blob,filename,onStarted)=>{
    await onStarted(1);claimed=await blob.arrayBuffer();return {id:1,state:'complete',filename};
  }});
  const current=structuredClone(b);
  await fresh.recover(current);
  assert.equal(current.package.status,'ready');
  assert.equal((await newStore.files('old')).length,2);
  await fresh.download(current);
  await fresh.settled('old');
  assert.deepEqual(claimed,await prev.blob.arrayBuffer());
  assert.equal(current.package.status,'downloaded');
  assert.equal((await newStore.files('old')).length,0);
  assert.equal(v1.manifest.key,v2.manifest.key);
});

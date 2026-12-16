import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {zipPhotos} from '../public/assets/photo-zip.js';

// These are research materials only. No manifest enters the live download path.
for(const [id,code,numbers] of [['A','NorthCoast',[1]],['B','ValleyNotes',[1,4]]]){
  test('handoff '+id+' matches the ZIP tree without inferring gaps',async t=>{
    const temp=await mkdtemp(join(tmpdir(),'toolbox-review-'));
    t.after(()=>rm(temp,{force:true,recursive:true}));
    const {HANDOFF_PHOTOS:input,HANDOFF_OUT:out}=process.env;
    if(out && !input)throw Error('Supply HANDOFF_PHOTOS for participant archives');
    const note=await readFile('docs/implementation/handoff/'+id+'.txt','utf8');
    assert.ok(note.includes('https://www.instagram.com/p/'+code+'/'));
    assert.doesNotMatch(note,/\?|cdninstagram|签名/);
    if(id==='A'){
      assert.match(note,/传输失败　03/);
      assert.match(note,/未尝试　04/);
      assert.match(note,/主动未选　05/);
    }else{
      assert.match(note,/原帖总项数　未知/);
      assert.match(note,/主动未选　03/);
    }
    const names=numbers.map(n=>code+'/'+String(n).padStart(2,'0')+'.jpg');
    assert.deepEqual(note.split('\n').filter(line=>line.endsWith('.jpg')),names);
    const files=await Promise.all(names.map(async(name,i)=>({
      name,blob:new Blob([input?await readFile(join(input,'pic'+(i+(id==='B'?2:0))+'.jpg')):name])
    })));
    for(const annotated of [false,true]){
      const entries=annotated?[...files,{name:'Readme.txt',blob:new Blob([note])}]:files;
      const archive=await zipPhotos(entries);
      const file=join(out||temp,id+(annotated?'-notes':'-plain')+'.zip');
      await writeFile(file,new Uint8Array(await archive.arrayBuffer()),{flag:'wx'});
      execFileSync('unzip',['-t',file]);
      const listing=execFileSync('unzip',['-Z1',file],{encoding:'utf8'}).trim().split('\n');
      assert.deepEqual(listing,annotated?[...names,'Readme.txt']:names);
      if(annotated)assert.equal(execFileSync('unzip',['-p',file,'Readme.txt'],{encoding:'utf8'}),note);
    }
  });
}

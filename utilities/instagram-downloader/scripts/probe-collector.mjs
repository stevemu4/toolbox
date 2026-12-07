import {mkdir,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readBytes} from '../lib/instagram-io.js';
import {zipPhotos} from '../public/assets/photo-zip.js';
const run=promisify(execFile);
const args=Object.fromEntries(process.argv.slice(2).map(a=>{a=a.replace(/^--/,'');const i=a.indexOf('=');return i<0?[a,true]:[a.slice(0,i),a.slice(i+1)];}));
let config={base:args.base||'http://127.0.0.1:4318',out:args.out||'../evidence/local-collector'};
if(args.stdin) {
  console.log('Ready for probe configuration on stdin (hidden).');
  if(process.stdin.isTTY)process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');process.stdin.resume();
  const line=await new Promise((resolve,reject)=>{let text='';const listener=data=>{text+=data;if(text.length>8192)reject(new Error('Config too large'));if(text.includes('\n')){process.stdin.off('data',listener);resolve(text.split('\n')[0]);}};process.stdin.on('data',listener);});
  if(process.stdin.isTTY)process.stdin.setRawMode(false);process.stdin.pause();config={...config,...JSON.parse(line)};
}
const headers=config.token?{'OAI-Sites-Authorization':`Bearer ${config.token}`} : {};
await mkdir(config.out,{recursive:true});
const report={startedAt:new Date().toISOString(),base:config.base,route:config.route||'page',posts:[],browserAcceptance:false};
for(const [code,expected] of (config.samples||[['DdFdrK9jxgc',5],['DdWStczG5Vk',7],['DdtYCNskjZs',17]])) {
  const row={code,expected};report.posts.push(row);
  try {
    const start=Date.now();const response=await fetch(config.base+'/api/instagram',{method:'POST',headers:{...headers,'Content-Type':'application/json',Origin:config.base},body:JSON.stringify({url:`https://www.instagram.com/p/${code}/`,route:config.route||'page'}),signal:AbortSignal.timeout(45000)});
    row.status=response.status;row.ms=Date.now()-start;
    const data=await response.json();
    if(!response.ok){row.errorCode=data.code;row.retryAfter=data.retryAfter||0;row.error=data.error;row.diagnostic=data.diagnostic;report.stopped='post request failed; no automatic retry';console.log(JSON.stringify(row));break;}
    row.count=data.photos.length;row.complete=data.complete;row.source=data.source;row.cacheHit=data.cacheHit;row.cacheLayer=data.cacheLayer;row.upstreamRead=data.upstreamRead;row.sessionReused=data.sessionReused;row.sampleMatches=data.code===code&&row.count===expected&&data.photos.every((p,i)=>p.index===i+1);
    row.declaredCount=data.declaredCount;row.experiment=data.experiment;
    if(!row.sampleMatches||data.complete===false){report.stopped='sample count or order mismatch';console.log(JSON.stringify(row));break;}
    row.downloads=[];const files=[];
    const chosen=config.allImages?data.photos:[data.photos[0],data.photos.at(-1)];
    for(const p of chosen) {
      const r=await fetch(config.base+'/api/instagram?image='+encodeURIComponent(p.url),{headers,signal:AbortSignal.timeout(30000)});
      const bytes=await readBytes(r,24*1024*1024),type=(r.headers.get('content-type')||'').split(';')[0];
      const valid=r.ok&&type==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
      if(!valid)throw new Error('Invalid image response: '+r.status+' '+type);
      const name=`${code}-${p.index}.jpg`,file=`${config.out}/${name}`;await writeFile(file,bytes);
      const python=config.python||process.env.IG_TEST_PYTHON||'python3';
      const {stdout}=await run(python,['-c','from PIL import Image; import sys,json; im=Image.open(sys.argv[1]); im.verify(); im=Image.open(sys.argv[1]); im.load(); print(json.dumps([im.width,im.height]))',file],{timeout:20000});
      const [width,height]=JSON.parse(stdout);
      if(!width||!height)throw new Error('Decode failed');
      row.downloads.push({index:p.index,status:r.status,type,bytes:bytes.length,width,height,advertised:[p.width,p.height],decoded:true});files.push({name,blob:new Blob([bytes])});
    }
    const zip=new Uint8Array(await(await zipPhotos(files)).arrayBuffer()),zipFile=`${config.out}/${code}.zip`;await writeFile(zipFile,zip);await run('/usr/bin/unzip',['-t',zipFile],{timeout:10000});row.zipVerified=true;row.pass=true;
    console.log(JSON.stringify(row));
  } catch(e){row.pass=false;row.error=e.name+': '+e.message;report.stopped='validation error';console.log(JSON.stringify(row));break;}
}
report.finishedAt=new Date().toISOString();report.pass=report.posts.length===(config.samples?.length||3)&&report.posts.every(p=>p.pass);
await writeFile(config.out+'/report.json',JSON.stringify(report,null,2));console.log(JSON.stringify({pass:report.pass,report:config.out+'/report.json'}));process.exitCode=report.pass?0:1;

import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const origin=process.argv[2],output=process.argv[3];
if(!origin?.startsWith('https://')||!output)throw Error('Usage: node scripts/verify-live.mjs https://domain output.json');
const hash=b=>createHash('sha256').update(b).digest('hex');
function walk(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)])}
const results=await Promise.all(walk('dist').map(async file=>{
 const pathname='/'+file.slice(5).replace(/index\.html$/,'');
 const resolve=process.env.VERIFY_RESOLVE_IP?['--resolve',`${new URL(origin).hostname}:443:${process.env.VERIFY_RESOLVE_IP}`]:[];
 const result=spawnSync('curl',['--max-time','25','--silent','--show-error','--fail',...resolve,origin+pathname],{maxBuffer:2e6});
 return {pathname,ok:result.status===0&&hash(result.stdout)===hash(readFileSync(file)),status:result.status,sha256:hash(readFileSync(file)),error:result.status?result.stderr.toString():undefined};
}));
writeFileSync(output,JSON.stringify({origin,resolveIp:process.env.VERIFY_RESOLVE_IP||null,time:new Date().toISOString(),results},null,2));
console.log(JSON.stringify({passed:results.filter(r=>r.ok).length,total:results.length,failed:results.filter(r=>!r.ok).map(r=>r.pathname)}));
if(results.some(r=>!r.ok))process.exitCode=1;

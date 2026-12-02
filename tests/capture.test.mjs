import test from 'node:test';
import assert from 'node:assert/strict';
import {createCapture} from '../extension/capture.js';
const originalTimer=globalThis.setTimeout;
globalThis.setTimeout=(fn)=>{queueMicrotask(fn);return 1;};
test.after(()=>{globalThis.setTimeout=originalTimer;});
function harness({height=4000,missing=0,decorativeMissing=0,blank=false,invalid=false,failLong=false,downloadFailure=false,expansion=false}={}){
 let viewportY=0;
 globalThis.OffscreenCanvas=class {constructor(w,h){this.width=w;this.height=h;}getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(blank?[255,255,255,255]:[20,80,40,255])};}};}async convertToBlob(){const data=Buffer.alloc(24);data.writeUInt32BE(this.width,16);data.writeUInt32BE(this.height,20);return new Blob([data]);}};
 globalThis.createImageBitmap=async()=>({width:2000,height:1700,close(){}});
 let stopped=false,downloads=[],commands=[],attached=0,detached=0,calls=0,searches=0,cancelled=0,removed=[],created=0;
 const job={url:'https://mp.weixin.qq.com/s/AbC',attempt:1,files:[]};
 globalThis.chrome={
  tabs:{create:async()=>{created++;return {id:1,windowId:3};},get:async()=>({id:1,status:'complete',url:job.url}),remove:async id=>removed.push(id)},
  scripting:{executeScript:async({func,args})=>{
   calls++;const s=func.toString();let result;
   if(func.name==='inspectInteraction'){
     if(args[0]==='expand'){expansion=false;result={clicked:true,confirmed:true,kind:'details'};}
     else result={height,visibleImages:10,candidates:expansion?1:0,signals:[],svgCount:0};
   }
   else if(s.includes("()=>!!document.querySelector"))result=true;
   else if(s.includes('const text=document.body.innerText'))result=invalid?'verification':'ok';
   else if(s.includes('height:Math.ceil'))result={height:850,view:850,y:0};
   else if(func.name==='inspectMedia')result={total:10,missing,images:[],backgroundCount:decorativeMissing,decorativeMissing};
   else if(s.includes('bottom:root.getBoundingClientRect')){viewportY=Math.min(args[0].y,Math.max(0,height+20-850));result={x:0,y:viewportY,width:1000,height:850,bottom:height+20};}
   else if(s.includes('author:document.querySelector'))result={title:'测试文章',author:'测试',date:'2026-09-17',text:'测试正文',url:job.url,rect:{x:100,y:20,width:800,height},interactive:false};
   return [{result}];
  }},
  debugger:{attach:async()=>{attached++;},detach:async()=>{detached++;},sendCommand:async(_,method,params)=>{
   commands.push({method,params});if(method!=='Page.captureScreenshot')return {};
   if(failLong&&commands.filter(c=>c.method==='Page.captureScreenshot').length===1)throw Error('capture size limit');
   const data=Buffer.alloc(24);data.writeUInt32BE(2000,16);data.writeUInt32BE(1700,20);return {data:data.toString('base64')};
  }},
  downloads:{download:async({filename})=>{downloads.push(filename);return downloads.length;},search:async({id})=>{
   searches++;return [{state:downloadFailure?'interrupted':searches%2===1?'in_progress':'complete',error:'NETWORK_FAILED',filename:'/Downloads/'+downloads[id-1],fileSize:42}];
  },cancel:async()=>{cancelled++;}}
 };
 const api=createCapture({windowId:3,options:{segments:false,pace:1},isStopping:()=>stopped,update:async(j,message,status)=>{j.message=message;if(status)j.status=status;}});
 return {api,job,stop:()=>{stopped=true;},stats:()=>({downloads,commands,attached,detached,calls,searches,cancelled,removed,created})};
}
test('download receipt waits for complete, records 2x size and detaches',async()=>{
 const h=harness();await h.api.runArticle(h.job,0,'test');const s=h.stats();
 assert.equal(h.job.status,'done');assert.equal(s.downloads.length,2);assert.equal(h.job.files[0].width,1600);assert.equal(h.job.files[0].height,8000);assert.equal(s.searches,4);assert.equal(s.detached,1);assert.deepEqual(s.removed,[1]);
});
test('long screenshot failure falls back to full segment coverage',async()=>{
 const h=harness({failLong:true});await h.api.runArticle(h.job,0,'test');
 assert.equal(h.job.status,'warning');const files=h.job.files.filter(f=>f.clip);assert.equal(files.length,3);assert.equal(files.reduce((n,f)=>n+f.clip.height,0),4000);assert.equal(h.stats().detached,1);
});
test('very long article bypasses whole image, segments complete',async()=>{
 const h=harness({height:31000});await h.api.runArticle(h.job,0,'test');
 assert.equal(h.job.status,'warning');assert.equal(h.job.files.filter(f=>f.clip).reduce((n,f)=>n+f.clip.height,0),31000);assert(!h.stats().downloads.some(f=>f.includes('完整长图')));
});
test('missing images fail before any screenshot and keep article open',async()=>{
 const h=harness({missing:2});await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'failed');assert(h.job.message.includes('普通图片 2 张'));assert.equal(h.stats().downloads.length,0);assert.deepEqual(h.stats().removed,[]);
});
test('verification leaves page open and never attaches debugger',async()=>{
 const h=harness({invalid:true});await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'failed');assert.equal(h.job.failureCode,'verification');assert.equal(h.stats().attached,0);assert.deepEqual(h.stats().removed,[]);
});
test('interrupted download fails article, cancels and detaches',async()=>{
 const h=harness({downloadFailure:true});await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'failed');assert(h.stats().cancelled>0);assert.equal(h.stats().detached,1);assert.equal(h.job.files.length,0);
});
test('stop before article creates no page or download',async()=>{
 const h=harness();h.stop();await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'stopped');assert.equal(h.stats().downloads.length,0);assert.equal(h.stats().attached,0);assert.equal(h.stats().created,0);
});
test('confirmed automatic expansion precedes capture and is logged',async()=>{
 const h=harness({expansion:true});await h.api.runArticle(h.job,0,'test');
 assert.equal(h.job.status,'done');assert.equal(h.job.interaction.state,'auto-expanded');assert.equal(h.job.interaction.clicks.length,1);assert.equal(h.job.interaction.layoutStable,true);
});

test('unloaded SVG/background assets fail before any PNG is exported',async()=>{
 const h=harness({decorativeMissing:2});await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'failed');assert(h.job.message.includes('背景 / SVG 图片 2 张'));assert.equal(h.stats().downloads.length,0);assert.deepEqual(h.stats().removed,[]);
});
test('blank article does not fall back to exporting more empty segments',async()=>{
 const h=harness({blank:true});await h.api.runArticle(h.job,0,'test');assert.equal(h.job.status,'failed');assert.equal(h.job.failureCode,'blank-capture');assert.equal(h.stats().downloads.length,0);assert.deepEqual(h.stats().removed,[]);assert.equal(h.stats().detached,1);
});

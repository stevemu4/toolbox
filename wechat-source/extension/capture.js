import {safeName,capturePlan,parseLinks} from './core.js';
import {inspectInteraction} from './interaction.js';
import {inspectMedia} from './media.js';
import {captureViewportImage,blankCapture} from './viewport.js';
export function createCapture(ctx){
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const check=()=>{if(ctx.isStopping())throw Error('任务已停止');};
const update=ctx.update, options=ctx.options, taskWindow=ctx.windowId;
// A getter keeps cancellation live across awaits.
async function pageCall(tabId,func,args=[]){
  check();const response=await chrome.scripting.executeScript({target:{tabId},func,args});return response[0]?.result;
}
async function waitPage(tabId){
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){check();const t=await chrome.tabs.get(tabId);if(t.status==='complete')return;await delay(400);}
  throw new Error('网页加载超时，请检查网络后重试');
}
async function assertArticle(tabId,j){
  const tab=await chrome.tabs.get(tabId);
  if(parseLinks(tab.url||'')[0]!==j.url)throw Error('文章页面已跳转，请回到原文后重试');
  const valid=await pageCall(tabId,()=>!!document.querySelector('#js_content')&&!!document.querySelector('#activity-name'));
  if(!valid)throw Error('原文正文已消失，请检查页面后重试');
}
function compactImageCheck(info){
  if(!info)return null;
  const trim=u=>typeof u==='string'&&!u.startsWith('data:')?u.slice(0,240):'[inline]';
  const failedImages=(info.images||[]).filter(i=>!i.loaded).slice(0,20).map(i=>trim(i.src));
  const failedDecorative=(info.decorative||[]).filter(i=>!i.loaded).slice(0,20).map(i=>trim(i.src));
  return {
    total:info.total||0,missing:info.missing||0,
    backgroundCount:info.backgroundCount||0,svgImageCount:info.svgImageCount||0,
    decorativeTotal:info.decorativeTotal??0,decorativeMissing:info.decorativeMissing||0,
    ...(failedImages.length?{failedImages}:{}),
    ...(failedDecorative.length?{failedDecorative}:{}),
  };
}
async function prepareInteraction(tabId,j,pauseDebugger){
  let scan=await pageCall(tabId,inspectInteraction,['scan']);
  if(!scan)throw Error('未获得展开检查结果');
  j.interaction={mode:options.interaction||'auto',state:'checked',clicks:[],before:scan};
  let uncertain=false;
  if(options.interaction!=='review'){
    for(let n=0;n<8&&scan.candidates;n++){
      await update(j,'尝试展开已识别的正文控件…');
      const result=await pageCall(tabId,inspectInteraction,['expand']);
      j.interaction.clicks.push(result);
      await delay(1200);await assertArticle(tabId,j);
      scan=await pageCall(tabId,inspectInteraction,['scan']);
      // A synthetic click may not trigger SVG/SMIL or delayed JS. Never claim it worked without evidence.
      if(!result.clicked||!result.confirmed){uncertain=true;break;}
    }
  }
  const needsHuman=options.interaction==='review'||uncertain||scan.candidates>0||scan.signals.length>0;
  if(needsHuman){
    const reason=options.interaction==='review'?'已选择每篇先手动展开':uncertain?'自动展开未确认生效':scan.signals.join('；')||'仍有未展开控件';
    if(!ctx.waitForInteraction)throw Error('此文章需要手动展开，请升级采集运行页后重试');
    if(pauseDebugger)await pauseDebugger.detach();
    await ctx.waitForInteraction(j,reason);
    check();await assertArticle(tabId,j);
    if(pauseDebugger)await pauseDebugger.reattach();
    j.interaction.state='user-confirmed';j.interaction.confirmedAt=new Date().toISOString();delete j.interaction.token;
    await update(j,'已确认展开，等待动画与版式稳定…','running');
  }else j.interaction.state=j.interaction.clicks.length?'auto-expanded':'no-detected-control';
  // Give animations time, then require stable height and visible-image count across multiple samples.
  if(needsHuman||j.interaction.clicks.length){
    await delay(2000);let previous='',stable=0;
    for(let n=0;n<16;n++){
      check();scan=await pageCall(tabId,inspectInteraction,['scan']);
      const signature=JSON.stringify([scan.height,scan.visibleImages]);
      stable=signature===previous?stable+1:0;previous=signature;
      if(stable>=3)break;await delay(700);
    }
    j.interaction.layoutStable=stable>=3;
  }
  j.interaction.after=scan;await update(j,'展开检查结束，准备加载图片…','running');
}
async function saveBlob(blob,filename,onStarted){
  check();const url=URL.createObjectURL(blob);let id;
  try{
    id=await chrome.downloads.download({url,filename,saveAs:false,conflictAction:'uniquify'});
    if(onStarted)await onStarted(id);
    const deadline=Date.now()+300000;
    while(Date.now()<deadline){
      check();const [d]=await chrome.downloads.search({id});
      if(d?.state==='complete')return {id,filename:d.filename,bytes:d.fileSize,state:d.state};
      if(d?.state==='interrupted')throw new Error('下载中断：'+(d.error||'请重试'));
      await delay(250);
    }
    throw new Error('保存超时，请检查下载提示或保存位置弹窗');
  } catch(e){if(id!==undefined)await chrome.downloads.cancel(id).catch(()=>{});throw e;}
  finally {URL.revokeObjectURL(url);}
}
const saveOutput=ctx.storeBlob||saveBlob;
async function runArticle(j,index,folder){
  let tabId,attached=false,ok=false;
  const command=(method,params={})=>{check();return chrome.debugger.sendCommand({tabId},method,params);};
  try{
    await update(j,'正在打开文章…','running');
    check();
    let tab;
    if(j.tabId){try{const old=await chrome.tabs.get(j.tabId);if(parseLinks(old.url||'')[0]===j.url&&old.windowId===j.tabWindowId)tab=await chrome.tabs.update(j.tabId,{active:true});}catch{}}
    if(!tab)tab=await chrome.tabs.create({windowId:taskWindow,url:j.url,active:true});
    tabId=tab.id;j.tabId=tabId;j.tabWindowId=tab.windowId;await update(j,'正在等待网页…');
    await waitPage(tabId);await delay(1000);
    const valid=await pageCall(tabId,()=>{
      if(!document.body)return 'unsupported';
      const text=document.body.innerText;
      if(/环境异常|完成验证|安全验证|访问过于频繁/.test(text)&&!document.querySelector('#js_content'))return 'verification';
      if(/该内容已被发布者删除|此内容因违规无法查看|内容已删除|该内容无法查看/.test(text)&&!document.querySelector('#js_content'))return 'unavailable';
      return document.querySelector('#js_content')&&document.querySelector('#activity-name')?'ok':'unsupported';
    });
    if(valid!=='ok'){j.failureCode=valid;throw Error(valid==='verification'?'需要微信验证：请在保留的文章页面手动完成，再重试':valid==='unavailable'?'文章已删除或不可用':'未识别到标准正文；可能需要验证或不支持此版式，请查看保留页面');}
    const attachViewport=async()=>{
      await chrome.debugger.attach({tabId},'1.3');attached=true;
      await command('Emulation.setDeviceMetricsOverride',{width:1000,height:850,deviceScaleFactor:2,mobile:false});
      await delay(500);
    };
    const detachViewport=async()=>{
      if(!attached)return;
      await chrome.debugger.sendCommand({tabId},'Emulation.clearDeviceMetricsOverride').catch(()=>{});
      await chrome.debugger.detach({tabId}).catch(()=>{});
      attached=false;
    };
    await attachViewport();
    await prepareInteraction(tabId,j,{detach:detachViewport,reattach:attachViewport});
    await pageCall(tabId,()=>{document.querySelectorAll('#js_content img').forEach(img=>{img.loading='eager';});});
    await update(j,'滚动加载图片…');
    const deadline=Date.now()+480000;let y=0,bottomPass=0;
    while(true){
      check();if(Date.now()>deadline)throw new Error('文章过长或图片加载过慢（超过 8 分钟）；请稍后重试');
      const pos=await pageCall(tabId,y=>{
        window.scrollTo(0,y);
        const c=document.querySelector('#js_content');
        if(!c)throw Error('正文已消失，请检查文章页面');
        return {height:Math.ceil(Math.min(document.documentElement.scrollHeight,c.getBoundingClientRect().bottom+scrollY+24)),view:innerHeight,y:scrollY};
      },[y]);
      await delay(options.pace);
      if(pos.y+pos.view>=pos.height-4){if(++bottomPass>=3)break;}else bottomPass=0;
      y=Math.min(y+650,Math.max(0,pos.height-pos.view));
    }
    await update(j,'检查图片加载情况…');
    let info;
    for(let attempt=0;attempt<16;attempt++){
      info=await pageCall(tabId,inspectMedia);
      if(info.missing===0&&(info.decorativeMissing||0)===0)break;
      if(attempt>=2&&(info.decorativeMissing||0)>0)break;
      await delay(500);
    }
    if(info.missing||(info.decorativeMissing||0)){
      j.imageCheck=compactImageCheck(info);
      throw Error(`正文资源未加载完整：普通图片 ${info.missing} 张，背景 / SVG 图片 ${info.decorativeMissing||0} 张。已保留原文章，请检查网络和展开状态后重试`);
    }
    await pageCall(tabId,async()=>{
      const imgs=[...document.querySelectorAll('#js_content img')].filter(i=>i.complete&&i.naturalWidth>0);
      await Promise.race([Promise.all(imgs.map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,5000))]);
      await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,3000))]);
      window.scrollTo(0,0);
    });await delay(500);
    const meta=await pageCall(tabId,()=>{
      const content=document.querySelector('#js_content'),title=document.querySelector('#activity-name');
      if(!content||!title)throw Error('正文已消失，请检查文章页面');
      const c=content.getBoundingClientRect(),t=title.getBoundingClientRect();
      const left=Math.max(0,Math.floor(Math.min(c.left,t.left)-16));
      const right=Math.min(document.documentElement.clientWidth,Math.ceil(Math.max(c.right,t.right)+16));
      const top=Math.max(0,Math.floor(t.top+scrollY-20));
      const bottom=Math.min(document.documentElement.scrollHeight,Math.ceil(c.bottom+scrollY+24));
      return {title:title.innerText.trim()||document.title,author:document.querySelector('#js_name')?.innerText.trim()||'',date:document.querySelector('#publish_time')?.innerText.trim()||'',text:content.innerText,url:location.href,rect:{x:left,y:top,width:right-left,height:bottom-top},interactive:!!content.querySelector('video,audio,iframe,mp-video,mpvoice,svg')};
    });
    if(!Number.isFinite(meta.rect.width)||!Number.isFinite(meta.rect.height)||meta.rect.width<=0||meta.rect.height<=0)throw new Error('文章尺寸异常，无法截图');
    j.title=meta.title;j.imageCheck=compactImageCheck(info);j.rect=meta.rect;j.source=meta.url;j.files||=[];j.failureCode=null;
    const path=`${folder}/${String(index+1).padStart(3,'0')}_${safeName(meta.title)}/第${j.attempt}次`;
    const plan=capturePlan(meta.rect,options.segments);const notes=[];
    if(j.interaction?.state==='user-confirmed')notes.push('按用户确认的展开状态截图，交互内容请核对');
    if(j.interaction?.layoutStable===false)notes.push('展开后版式未稳定，可能仍有动画，请检查截图');
    if(info.backgroundCount)notes.push('含 CSS 背景图，请人工检查其完整性');
    if(info.images.some(i=>/wx_fmt=gif|\.gif(?:[?]|$)/i.test(i.src)))notes.push('含动图，仅保存静态画面');
    if(info.missing)notes.push(`${info.missing}/${info.total} 张图片未加载完整，请检查截图`);
    if(!plan.longOK)notes.push('文章过长，已改存完整覆盖正文的分段图');
    if(meta.interactive)notes.push('含视频、音频、内嵌或交互元素，截图仅保存当前静态画面');
    for(let i=0;i<plan.out.length;i++){
      const shot=plan.out[i];await update(j,`正在保存 ${shot.name} · ${i+1}/${plan.out.length}`);
      try{
        const captured=await captureViewportImage({rect:shot.clip,command,pageCall,tabId,check,
          progress:async(offset,total)=>update(j,`逐屏采集 ${shot.name} · ${Math.round(offset/total*100)}%`)});
        j.captureQuality||=[];j.captureQuality.push({name:shot.name,...captured.quality});
        if(blankCapture(captured.quality)){
          j.failureCode='blank-capture';
          throw Error('检测到正文大面积空白，已停止导出并保留原文章。请确认背景图和交互内容已显示后重试');
        }
        const header=new DataView(await captured.blob.slice(16,24).arrayBuffer());
        const receipt=await saveOutput(captured.blob,`${path}/${shot.name}.png`);
        receipt.width=header.getUint32(0);receipt.height=header.getUint32(4);receipt.clip=shot.clip;
        j.files.push(receipt);await update(j,`已生成 ${shot.name}（${receipt.width} × ${receipt.height}）`);
        if(receipt.width!==Math.round(shot.clip.width*2)||receipt.height!==Math.round(shot.clip.height*2))notes.push('截图实际像素与预期 2 倍尺寸不一致，请检查清晰度');
      }catch(e){
        if(shot.name==='完整长图'&&!ctx.isStopping()&&j.failureCode!=='blank-capture'){
          notes.push('完整长图未成功：'+e.message+'；已改存分段图');
          if(!plan.out.some(s=>s.name.startsWith('分段_')))plan.out.push(...capturePlan(meta.rect,true).out.filter(s=>s.name.startsWith('分段_')));
        }else throw e;
      }
    }
    const txt=`${meta.title}\n公众号：${meta.author}\n发布时间：${meta.date}\n原链接：${j.url}\n保存时间：${new Date().toLocaleString()}\n图片：${info.total} 张，未完整加载：${info.missing} 张\n${notes.join('\n')}\n\n—— 正文文字（图片内文字不包含在此文本中）——\n\n${meta.text}`;
    j.files.push(await saveOutput(new Blob([txt],{type:'text/plain;charset=utf-8'}),`${path}/正文与来源.txt`));
    j.folder=path;await update(j,notes.length?'已生成 · '+notes.join('；'):'已生成 · 长图、正文'+(options.segments?'及分段图':''),notes.length?'warning':'done');ok=true;j.failureCode=null;
  }catch(e){if(j.interaction?.state==='waiting'){j.interaction.state='interrupted';delete j.interaction.token;}j.failureCode||=ctx.isStopping()?'stopped':'capture';await update(j,e.message,ctx.isStopping()?'stopped':'failed');}
  finally{
    if(attached){await chrome.debugger.sendCommand({tabId},'Emulation.clearDeviceMetricsOverride').catch(()=>{});await chrome.debugger.detach({tabId}).catch(()=>{});}
    if(ok&&(j.status==='done'||j.status==='warning')&&tabId){await chrome.tabs.remove(tabId).catch(()=>{});j.tabId=null;}
  }
}

return {runArticle,saveBlob};
}

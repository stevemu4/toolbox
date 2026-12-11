// Capture only the current viewport. Expanding the viewport for a full-page shot
// can reflow SVG / responsive articles and lose their user-expanded state.
export function viewportSlice(rect, offset, view) {
  const top=rect.y+offset;
  const height=Math.min(rect.height-offset,view.height-(top-view.y));
  const x=rect.x-view.x,y=top-view.y;
  if(x<-.5||y<-.5||x+rect.width>view.width+.5||height<1)throw Error('截图区域移出了可见窗口，请保持文章窗口打开后重试');
  return {x:Math.max(0,x),y:Math.max(0,y),width:rect.width,height};
}
export function mostlyWhite(data) {
  let white=0,total=0;
  for(let i=0;i<data.length;i+=4){total++;if(data[i+3]<8||(data[i]>247&&data[i+1]>247&&data[i+2]>247))white++;}
  return total>0&&white/total>.99;
}
export function blankCapture(quality) {
  return quality.tiles>=3&&quality.blankTiles/quality.tiles>=.8;
}
export async function captureViewportImage({rect,command,pageCall,tabId,check,progress}) {
  const canvas=new OffscreenCanvas(Math.round(rect.width*2),Math.round(rect.height*2));
  const context=canvas.getContext('2d');
  let offset=0;const quality={tiles:0,blankTiles:0};
  try{
    while(offset<rect.height){
      check();
      const view=await pageCall(tabId,async({x,y})=>{
        window.scrollTo(x,y);
        await new Promise(r=>setTimeout(r,450));
        await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,500))]);
        const root=document.querySelector('#js_content');
        if(!root)throw Error('正文已消失，请检查文章页面');
        return {x:scrollX,y:scrollY,width:document.documentElement.clientWidth||innerWidth,height:innerHeight,bottom:root.getBoundingClientRect().bottom+scrollY};
      },[{x:0,y:rect.y+offset}]);
      if(view.bottom+24<rect.y+rect.height-4)throw Error('截图时正文发生收起或高度变化，请重新展开后重试');
      const slice=viewportSlice(rect,offset,view);
      await progress?.(offset,rect.height);
      const result=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});
      const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
      const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      try{
        const sx=bitmap.width/view.width,sy=bitmap.height/view.height;
        if(Math.abs(sx-2)>.05||Math.abs(sy-2)>.05)throw Error('截图窗口像素比例发生变化，请保持窗口大小后重试');
        context.drawImage(bitmap,slice.x*sx,slice.y*sy,slice.width*sx,slice.height*sy,0,offset*2,slice.width*2,slice.height*2);
        const sample=new OffscreenCanvas(80,Math.max(1,Math.round(slice.height/slice.width*80)));
        const sc=sample.getContext('2d',{willReadFrequently:true});
        sc.drawImage(bitmap,slice.x*sx,slice.y*sy,slice.width*sx,slice.height*sy,0,0,sample.width,sample.height);
        quality.tiles++;if(mostlyWhite(sc.getImageData(0,0,sample.width,sample.height).data))quality.blankTiles++;
      }finally{bitmap.close();}
      offset+=slice.height;
    }
    const blob=await canvas.convertToBlob({type:'image/png'});
    return {blob,quality};
  }finally{
    canvas.width=1;canvas.height=1;
  }
}

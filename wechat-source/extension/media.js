// Self-contained function, injected by the extension only after the user starts a task.
export async function inspectMedia() {
  const el=document.querySelector('#js_content');
  if(!el)return {total:0,missing:0,images:[],backgroundCount:0,svgImageCount:0,decorativeTotal:0,decorativeMissing:0,decorative:[]};
  const visible=e=>e.getClientRects().length>0;
  const imgs=[...el.querySelectorAll('img')].filter(i=>visible(i)&&(i.currentSrc||i.getAttribute('data-src')||i.getAttribute('src')));
  const images=imgs.map(i=>({src:i.currentSrc||i.getAttribute('data-src'),width:i.naturalWidth,height:i.naturalHeight,loaded:i.complete&&i.naturalWidth>0}));
  const resources=new Set();let backgroundCount=0,svgImageCount=0;
  for(const e of [el,...el.querySelectorAll('*')]){
    if(!visible(e))continue;
    for(const pseudo of [null,'::before','::after']){
      const background=getComputedStyle(e,pseudo).backgroundImage;
      if(background&&background!=='none'){
        const urls=[...background.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(m=>m[1].trim()).filter(u=>u&&!u.startsWith('#'));
        if(urls.length){
          if(!pseudo)backgroundCount++;
          for(const u of urls)resources.add(u);
        }
      }
    }
    if(e.namespaceURI==='http://www.w3.org/2000/svg'&&e.localName==='image'){
      const src=(e.getAttribute('href')||e.getAttribute('xlink:href')||'').trim();
      if(src&&!src.startsWith('#')){resources.add(src);svgImageCount++;}
    }
  }
  const decorative=await Promise.all([...resources].map(src=>new Promise(resolve=>{
    const image=new Image();let timer;
    const finish=loaded=>{clearTimeout(timer);image.onload=null;image.onerror=null;resolve({src,loaded});};
    timer=setTimeout(()=>finish(false),15000);
    image.onload=()=>finish(image.naturalWidth>0);image.onerror=()=>finish(false);image.src=src;
  })));
  return {total:images.length,missing:images.filter(i=>!i.loaded).length,images,backgroundCount,svgImageCount,
    decorativeTotal:decorative.length,decorativeMissing:decorative.filter(i=>!i.loaded).length,decorative};
}

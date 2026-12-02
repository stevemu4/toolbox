// Self-contained: serialized by chrome.scripting.executeScript into the article.
export function inspectInteraction(action='scan') {
  const root=document.querySelector('#js_content');
  if(!root)throw Error('正文不存在，无法检查展开状态');
  const prompt=/^(?:点击|轻触|点此)?(?:开启|展开(?:全文|长图|内容)?|查看(?:全文|长图)|解锁(?:全文|长图))$/;
  const label=e=>(e.getAttribute('aria-label')||e.textContent||'').replace(/\s+/g,'').trim();
  const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0';};
  const candidates=[];
  for(const d of root.querySelectorAll('details:not([open])')){
    const summary=d.querySelector(':scope > summary');
    if(summary&&visible(summary)&&prompt.test(label(summary))&&!summary.closest('a,form'))candidates.push({el:summary,target:d,kind:'details'});
  }
  for(const el of root.querySelectorAll('button[aria-expanded="false"][aria-controls], [role="button"][aria-expanded="false"][aria-controls]')){
    if(!visible(el)||!prompt.test(label(el))||el.closest('a,form')||el.hasAttribute('href')||el.disabled)continue;
    const ids=el.getAttribute('aria-controls').trim().split(/\s+/);
    const target=ids.length===1?document.getElementById(ids[0]):null;
    if(target&&root.contains(target))candidates.push({el,target,kind:'aria'});
  }
  // Never click unlabelled SVGs, arbitrary images, links, purchases or verification controls.
  const signals=[];
  const svgCount=root.querySelectorAll('svg').length;
  if(svgCount)signals.push('正文含 SVG，可能存在点击动画或隐藏长图');
  if([...root.querySelectorAll('*')].some(e=>visible(e)&&e.children.length===0&&!e.closest('details[open], [aria-expanded="true"]')&&prompt.test(label(e))))signals.push('发现点击开启 / 展开提示');
  if(root.querySelector('details:not([open])'))signals.push('正文含折叠区域');
  const beforeHeight=Math.round(root.getBoundingClientRect().height);
  if(action==='expand'){
    // One control per call. Caller rescans after waiting so nested content is handled in order.
    const c=candidates[0];
    if(!c)return {clicked:false};
    c.el.scrollIntoView({block:'center'});
    const r=c.el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!hit||!(hit===c.el||c.el.contains(hit)))return {clicked:false,reason:'展开控件被遮挡，需手动处理'};
    c.el.click();
    return {clicked:true,kind:c.kind,label:label(c.el),beforeHeight,
      confirmed:c.kind==='details'?c.target.open:c.el.getAttribute('aria-expanded')==='true'&&visible(c.target)};
  }
  return {height:beforeHeight,svgCount,signals,candidates:candidates.length,
    visibleImages:[...root.querySelectorAll('img')].filter(visible).length};
}

// Separate gate from message dispatch: a pending human action must never block stop/status.
export function createInteractionGate() {
  let pending=null;
  return {
    wait(job,reason){
      if(pending)throw Error('已有文章等待处理');
      const token=crypto.randomUUID();
      let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});
      pending={job,token,resolve,reject};
      job.interaction={...job.interaction,state:'waiting',token,reason};
      return promise;
    },
    current(){return pending;},
    resume(token){if(!pending||pending.token!==token)throw Error('这条展开请求已失效，请刷新进度');const p=pending;pending=null;p.resolve();},
    cancel(error){if(pending){const p=pending;pending=null;p.reject(error);}}
  };
}

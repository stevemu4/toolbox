// One task owns the instrument. A change of intent never starts a probe.
const additionalChecks = [$('ai-ipstack'),$('ai-udp'),$('ai-dns')];
const screens = {speed:'网络测速',ai:'AI 连接检测',suite:'综合体检'};
/** @typedef {keyof typeof screens} Task */
/** @type {Task} */
let task='speed';
/** @type {Task|null} */
let resultTask=null;
let measuringAI=false;
let savedScope='',savedServices='',planned='',timer=0;
/** @type {Map<string, [string,string]>} */
const briefResults=new Map();
function selectionKey(){
  return [...selectedTargetIds].sort().join(',')+'|'+$('ai-profile').value;
}
/** @param {string} text */
function notify(text){
  clearTimeout(timer);
  $('notice').hidden=false;
  $('notice').textContent=text;
  timer=window.setTimeout(()=>{$('notice').hidden=true;},2800);
}
function displayRecords(){
  const n=history.length,m=aiHistory.length;
  $('record-count').textContent=[n?'测速 '+n+' 次':'',m?'AI '+m+' 次':''].filter(Boolean).join(' · ');
  $('library').hidden=!n&&!m;
  $('history').hidden=!n;
  $('trend-section').hidden=!n&&!m;
}
/** @param {boolean} open */
function preferences(open){
  $('preferences').hidden=!open;
  $('tune').setAttribute('aria-expanded',String(open));
  $('choose').setAttribute('aria-expanded',String(open&&$('ai-custom').hasAttribute('open')));
  const title=$('tune').querySelector('span');
  if(title)title.textContent=open?'收起设置':'调整设置';
}
function resetAdditionalChecks(){
  for(const field of additionalChecks)field.checked=false;
}
function paintContext(){
  const deep=$('ai-profile').value==='deep', running=!!activeKind;
  const hasAI=task!=='speed',speed=task!=='ai';
  const extra=additionalChecks.filter(x=>x.checked).length;
  const same=task===resultTask;
  const aiVisible=hasAI&&same&&measuringAI;
  const validAI=aiVisible&&!running&&!!latestAiSummary;
  const chosen=AI_TARGETS.filter(t=>selectedTargetIds.has(t.id));
  const labels=chosen.map(t=>t.name);
  const matching=validAI&&selectionKey()===savedServices;
  $('ai-context').textContent=matching?'本次检测':running?'正在检测':'将检测 '+chosen.length+' 项服务';
  $('verdict-title').textContent=validAI&&!matching?'上次检测结果':'本轮诊断';
  $('tune').hidden=running&&$('preferences').hidden;
  $('choose').hidden=running;
  $('service').dataset.compact=String(chosen.length>3&&!matching);
  $('mode-help').hidden=!speed||running;
  if(task==='suite')$('mode-help').textContent='先测国内和海外网速，再测 '+labels.slice(0,3).join('、')+(labels.length>3?' 等 '+labels.length+' 项服务':'');
  if(task==='speed'&&!running){
    const mode=modes[$('mode').value], range=$('target').value;
    const mb=(range==='global'?0:$('mode').value==='light'?1:4)+(range==='cn'?0:(mode.down+mode.up)/1e6);
    $('mode-help').textContent=($('target').selectedOptions[0]?.textContent||'')+' · '+mode.name+' · 测试数据 ≤'+mb+' MB';
  }
  $('quick-hint').hidden=!hasAI||running;
  $('quick-hint').textContent=(deep?'深度':'快速')+(task==='suite'?' · 测试数据 ≤'+(deep?60:9)+' MB':' · 只测连接，不检查账号')+(extra?' · 已加选 '+extra+' 项隐私检测':'');
  $('session').hidden=!same;
  const aiState=$('ai-state');
  if(validAI && aiState.parentElement!==$('ai-more'))$('ai-cards').before(aiState);
  else if(!validAI && aiState.parentElement!==$('session'))$('speed-summary').before(aiState);
  aiState.hidden=!aiVisible||running;
  $('ai-results').hidden=!validAI;
  $('check-route').hidden=!validAI;
  $('ai-progress').hidden=!(running&&aiVisible);
  $('check-progress').hidden=!running;
  $('speed-summary').hidden=!speed||running;
  $('measurement').hidden=!speed;
  $('route-view').hidden=!speed||savedScope==='cn'||running;
  $('suite-quick').hidden=running||deep;
  $('suite-deep').hidden=running||!deep;
  $('ai-run').textContent=validAI&&savedServices===selectionKey()?'再测一次':(deep?'开始深度检测':'开始检测');
  $('start').textContent=task==='speed'&&same?(latestRecord||$('status').textContent==='国内测速完成'?'再测一次':'重新测速'):'开始测速';
  for(const link of document.querySelectorAll('a[data-task]')){
    if(running&&link.getAttribute('data-task')!==task)link.setAttribute('aria-disabled','true');
    else link.removeAttribute('aria-disabled');
  }
  if(running){
    const phase=task==='suite'?(measuringAI?'2/2 · ':'1/2 · '):'';
    $('check-progress').textContent=phase+($(aiVisible?'ai-status':'status').textContent||'正在连接…');
  }
}
function beginAIPhase(){
  measuringAI=true;
  $('ai-total').textContent='';
  $('ai-status').textContent='正在连接…';
  paintContext();
}
function reflectActivity(){
  if(activeKind){
    resultTask=activeKind;
    briefResults.clear();
    savedScope=task==='suite'?'both':$('international').hidden?'cn':$('domestic').hidden?'global':'both';
    savedServices=selectionKey();
    planned=task==='speed'?'':AI_TARGETS.filter(t=>selectedTargetIds.has(t.id)).map(t=>t.name).join('、');
    measuringAI=task==='ai';
    for(const id of ['ai-more','check-route','report-download','route-view','measurement'])$(id).removeAttribute('open');
    $('verdict-panel').hidden=true;
    $('ai-status').textContent='';
    $('ai-total').textContent='';
    $('ai-results').hidden=true;
    $('ai-progress').value=0;
    for(const row of document.querySelectorAll('.service-state')){row.textContent='等待中';row.className='service-state';}
  }else if(resultTask!=='speed'){
    resetAdditionalChecks();
    if(measuringAI&&latestAiSummary){
      for(const row of document.querySelectorAll('#quick-list .service-state'))briefResults.set(row.id,[row.textContent||'',row.className]);
    }
    if(measuringAI&&!latestAiSummary){
      for(const row of document.querySelectorAll('.service-state')){row.textContent='未完成';row.className='service-state';}
    }
    if(measuringAI&&latestAiSummary)$('ai-more').querySelector('summary')?.replaceChildren('各项结果与延迟曲线 · '+planned.split('、').length+' 项');
  }
  paintContext();
}
function installRecovery(){
  const bar=$('undo-bar'),button=$('restore-ai');
  /** @type {{records:AiCheckRecord[],salt:string|null}|null} */
  let removed=null;
  let timeout=0;
  function expire(){
    removed=null;
    clearTimeout(timeout);
    bar.hidden=true;
  }
  $('ai-clear').addEventListener('click',()=>{
    if(active||!aiHistory.length)return;
    try{
      const latest=localStorage.getItem(AI_KEY);
      const salt=localStorage.getItem(AI_KEY+'-salt');
      if(latest&&JSON.parse(latest)[0]?.isoDate!==aiHistory[0]?.isoDate){
        loadAiHistory();renderAiHistory();notify('另一页更新了记录，请核对后再清除');return;
      }
      localStorage.removeItem(AI_KEY);
      removed={records:aiHistory,salt};
      try{localStorage.removeItem(AI_KEY+'-salt')}catch{ /* A stale salt contains no address. */ }
      aiHistory=[];
      renderAiHistory();
      $('ai-delta').textContent='';
      $('undo-message').textContent='已清除 '+removed.records.length+' 条 AI 记录';
      bar.hidden=false;
      button.focus({preventScroll:true});
      timeout=window.setTimeout(expire,12000);
    }catch{notify('未能清除，原记录已保留')}
  });
  button.addEventListener('click',()=>{
    if(!removed)return;
    try{
      if(active||localStorage.getItem(AI_KEY)!==null){
        notify('已有新检测，未覆盖新记录');return;
      }
      localStorage.setItem(AI_KEY,JSON.stringify(removed.records));
      aiHistory=removed.records;
      if(removed.salt)try{localStorage.setItem(AI_KEY+'-salt',removed.salt)}catch{ /* restored summaries remain usable */ }
      expire();renderAiHistory();displayRecords();
      $('library').setAttribute('open','');$('ai-log').setAttribute('open','');
      $('ai-log').querySelector('summary')?.focus({preventScroll:true});
      notify('已恢复 AI 记录');
    }catch{notify('恢复失败，请检查本机存储权限')}
  });
  // Give more time when the pointer is over the undo control.
  bar.addEventListener('pointerenter',()=>clearTimeout(timeout));
  bar.addEventListener('pointerleave',()=>{clearTimeout(timeout);timeout=window.setTimeout(expire,12000)});
  window.addEventListener('pagehide',expire);
}

function setupInstruments(){
  const scale=$('scale');
  const stops=[0,5,10,25,50,100,250,500,1000];
  const polar=(/** @type {number} */ fraction, /** @type {number} */ radius)=>{
    const angle=(179+182*fraction)*Math.PI/180;
    return [240+radius*Math.cos(angle),231+radius*Math.sin(angle)];
  };
  const arc=(/** @type {number} */ radius)=>{
    const [x,y]=polar(0,radius),[a,b]=polar(1,radius);
    return 'M'+x+' '+y+' A'+radius+' '+radius+' 0 1 1 '+a+' '+b;
  };
  for(const radius of [222,188,128])scale.append(svgEl('path',{d:arc(radius),fill:'none',stroke:'#ffffff30','stroke-dasharray':radius===128?'1 5':'none'}));
  const sweep=svgEl('path',{d:arc(222),pathLength:1,stroke:'#ff743c','stroke-width':3,fill:'none','stroke-dasharray':'1 1','stroke-dashoffset':1});
  scale.append(sweep);
  for(let i=0;i<=120;i++){
    const [x1,y1]=polar(i/120,214),[x2,y2]=polar(i/120,i%15===0?181:i%5===0?195:204);
    const line=svgEl('line',{x1,y1,x2,y2,'stroke-width':i%15===0?4:i%5===0?2.5:1.55,
      stroke:i>=105?'#ff7338':i%5===0?'#f8f5ee':'#a6a49e'});
    scale.append(line);
    if(i%15===0){
      const [x,y]=polar(i/120,i===120?149:160);
      const mark=svgEl('text',{x,y:y+(i===0?-10:7),'text-anchor':'middle','font-size':21,fill:i===120?'#ff9569':'#f1efe9'});
      mark.textContent=String(stops[i/15]);scale.append(mark);
    }
  }
  const pointer=svgEl('path',{d:'M24 231 L240 225 L250 231 L240 237 Z',fill:'#ff6529'});
  scale.append(pointer,svgEl('circle',{cx:240,cy:231,r:18,fill:'#131311',stroke:'#ff6529','stroke-width':4}),svgEl('circle',{cx:240,cy:231,r:6,fill:'#ff6529'}));
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let last=0,frame=0;
  /** @param {number} speed @param {string} exact */
  function setDial(speed,exact){
    cancelAnimationFrame(frame);
    const from=last, start=performance.now();
    const update=(/** @type {number} */ now)=>{
      const progress=reduced.matches||from===speed||!speed?1:Math.min(1,Math.max(0,(now-start)/210));
      last=from+(speed-from)*(1-(1-progress)**3);
      const i=Math.min(stops.length-2,Math.max(0,stops.filter(n=>last>=n).length-1));
      const amount=Math.min(1,(i+(last-stops[i])/(stops[i+1]-stops[i]))/8);
      pointer.setAttribute('transform','rotate('+(182*amount-1)+' 240 231)');
      sweep.setAttribute('stroke-dashoffset',String(1-amount));
      $('dial-value').textContent=progress===1?exact:fmt(last);
      if(progress<1)frame=requestAnimationFrame(update);
    };
    update(start);
  }
  let previous='';
  function paintSpeed(){
    const running=activeKind==='speed'||(activeKind==='suite'&&!measuringAI);
    const up=$('up').textContent||'—',down=$('down').textContent||'—';
    const local=savedScope==='cn'|| (down==='—' && $('ping').textContent==='—' && !$('domestic').hidden);
    const uploading=running && up!=='—' && !local;
    const value=(local?$('cn-down').textContent:uploading?up:down)||'—';
    const statusText=$('status').textContent||'';
    const idle=task!==resultTask||statusText==='等待开始';
    const speed=Math.max(0,parseFloat(value)||0);
    const display=idle?'0.0':value;
    $('dial-caption').textContent=idle?'等待测速':value==='—'?(running?'正在测量':'暂无读数'):local?'国内下载':uploading?'海外上传':'海外下载';
    $('dial-value').classList.toggle('long',display.length>5);
    if(previous!==display){setDial(idle?0:speed,display);previous=display}
    $('side-name').textContent=local&&!idle?'直连基准':uploading?'下载':'上传';
    $('side-speed').textContent=idle?'—':local?$('cn-ref').textContent:uploading?down:up;
    $('side-ping').textContent=idle?'—':$(local?'cn-ping':'ping').textContent;
    const feedback=$('speed-feedback');
    feedback.hidden=idle;
    const cn=$('cn-down').textContent;
    const complete=savedScope==='both'&&cn&&cn!=='—'?'国内下载 '+cn+' Mbps · 已保存':'已保存到本机';
    feedback.textContent=(statusText==='测速完成，已保存到本机'?complete:statusText)+'  ›';
    feedback.setAttribute('aria-label',feedback.textContent+' 展开或收起测速详情');
    const progress=/** @type {HTMLProgressElement} */ ($('meter-progress'));
    progress.hidden=!running;
    progress.value=parseFloat($('progress-value').textContent||'0')||0;

  }
  const changes=new MutationObserver(paintSpeed);
  for(const id of ['cn-down','cn-ref','cn-ping','ping','up','down','status','international','domestic','start','progress-value'])changes.observe($(id),{childList:true,attributes:true,attributeFilter:['hidden']});

  if(location.hash==='#measurement')$('measurement').setAttribute('open','');
  paintSpeed();

  function services(){
    const chosen=AI_TARGETS.filter(t=>selectedTargetIds.has(t.id));
    const list=$('quick-list');
    list.replaceChildren(...chosen.map(t=>{
      const row=node('div',undefined,'service-row');
      const logo=node('span',undefined,'service-icon '+t.family);
      logo.setAttribute('aria-hidden','true');
      const svg=svgEl('svg',{viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.9,'stroke-linecap':'round','stroke-linejoin':'round'});
      const path=t.id.endsWith('-api')?'M7 6l-5 6 5 6m10-12 5 6-5 6M14 4l-4 16':
        t.family==='google'?'M12 2Q11 11 2 12Q11 13 12 22Q13 13 22 12Q13 11 12 2Z':
        t.family==='anthropic'?'M12 2v20M2 12h20M3.3 7l17.4 10M7 3.3l10 17.4M3.3 17L20.7 7M7 20.7L17 3.3':
        'M4 17L3 21l5-2q3 1 5 1a9 8.5 0 1 0-9-5Z M8 10h8m-8 4h5';
      svg.append(svgEl('path',{d:path}));logo.append(svg);
      const name=node('strong',t.name);
      const detail=t.layer==='opaque-web'?'网页可达性':t.layer==='api-gateway'?'匿名鉴权响应':'边缘连接';
      name.append(node('small',detail));
      const read=node('span','待检测','service-state');read.id='brief-'+t.id;
      const cached=selectionKey()===savedServices&&resultTask===task?briefResults.get(read.id):null;
      if(cached){read.textContent=cached[0];read.className=cached[1];}
      row.append(logo,name,read);
      return row;
    }));
  }
  function routeTask(hash=location.hash){
    if(activeKind){
      const activeHash=task==='speed'?'#overview':'#'+task;
      if(location.hash!==activeHash)window.history.replaceState(null,'',activeHash);
      notify('请先停止当前检测，再切换项目');
      return;
    }
    if((hash==='#top'||hash==='#content')&&document.body.dataset.task)return;
    task=['#ai','#ai-custom','#privacy-tests','#ai-results','#egress-results'].includes(hash)?'ai':hash==='#suite'?'suite':'speed';
    for(const a of document.querySelectorAll('a[data-task]')){
      if(a.getAttribute('data-task')===task)a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    }
    document.body.dataset.task=task;
    $('task-name').textContent=screens[task];
    $('speed-meter').hidden=task==='ai';
    $('service').hidden=task!=='ai';
    $('ai-options').hidden=task==='speed';
    $('speed-options').hidden=task!=='speed';
    $('base-settings').hidden=task!=='speed';
    $('ai-help').hidden=task==='speed';
    $('speed-help').hidden=task==='ai';
    for(const id of Object.keys(screens))$(id+'-actions').hidden=id!==task;
    if(task==='speed')resetAdditionalChecks();
    if(task==='ai')services();
    preferences(['#privacy-tests','#ai-custom','#notes','#cn-base'].includes(hash));
    if(['#ai-custom','#privacy-tests'].includes(hash))$(hash.slice(1)).setAttribute('open','');
    if(hash==='#cn-base')$('base-settings').setAttribute('open','');
    if(hash==='#records')$('library').setAttribute('open','');
    if(hash==='#measurement')$('measurement').setAttribute('open','');
    if(hash==='#route')$('route-view').setAttribute('open','');
    refreshClaudeReminder();
    paintContext();paintSpeed();
    if(hash&&hash!=='#overview'&&hash!=='#ai'&&hash!=='#suite')document.getElementById(hash.slice(1))?.scrollIntoView({block:'start'});
  }
  window.addEventListener('hashchange',()=>routeTask());
  /** In embedded previews the address belongs to the parent document.
   * @param {string} hash */
  function navigateTask(hash){
    if(location.protocol!=='about:'&&location.hash!==hash)window.history.pushState(null,'',hash);
    routeTask(hash);
  }
  // Scrolling within a task should not create a new mode in browser history.
  for(const a of document.querySelectorAll('a[href="#top"],a[href="#content"]'))a.addEventListener('click',e=>{
    if(e instanceof MouseEvent && (e.ctrlKey||e.metaKey||e.shiftKey||e.altKey))return;
    e.preventDefault();
    const destination=a.getAttribute('href')==='#top'?$('top'):$('content');
    destination.setAttribute('tabindex','-1');
    destination.focus({preventScroll:true});
    destination.scrollIntoView({block:'start'});
  });
  for(const a of document.querySelectorAll('a[data-task]'))a.addEventListener('click',e=>{
    if(e instanceof MouseEvent && (e.ctrlKey||e.metaKey||e.shiftKey||e.altKey))return;
    e.preventDefault();
    if(activeKind&&a.getAttribute('data-task')!==task){notify('请先停止当前检测，再切换项目');return}
    const href=a.getAttribute('href');
    if(!activeKind&&href&&a.getAttribute('data-task')!==task)navigateTask(href);
    window.scrollTo(0,0);
  });
  const closeOptions=()=>{
    preferences(false);paintContext();
    const focusId=activeKind?(activeKind==='speed'?'stop':activeKind+'-stop'):'tune';
    $(focusId).focus({preventScroll:true});
    $('overview').scrollIntoView({block:'nearest'});
  };
  $('tune').addEventListener('click',()=>{
    preferences($('preferences').hidden);
    if(activeKind&&$('preferences').hidden)$(activeKind==='speed'?'stop':activeKind+'-stop').focus({preventScroll:true});
    paintContext();
  });
  $('pref-done').addEventListener('click',closeOptions);
  $('ai-custom').addEventListener('toggle',()=>{
    $('choose').setAttribute('aria-expanded',String(!$('preferences').hidden&&$('ai-custom').hasAttribute('open')));
  });
  $('choose').addEventListener('click',()=>{
    if(!$('preferences').hidden&&$('ai-custom').hasAttribute('open')){closeOptions();return}
    preferences(true);$('ai-custom').setAttribute('open','');
    $('target-summary').focus({preventScroll:true});$('ai-custom').scrollIntoView({block:'nearest'});
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!$('preferences').hidden&&!$('claude-reminder').hasAttribute('open'))closeOptions();
  });
  $('speed-feedback').addEventListener('click',e=>{
    e.preventDefault();
    const details=/** @type {HTMLDetailsElement} */ ($('measurement'));
    details.open=!details.open;
    if(details.open)details.scrollIntoView({block:'start'});
  });
  $('base-link').addEventListener('click',e=>{
    e.preventDefault();if(active)return;
    navigateTask('#cn-base');
  });
  $('node-preset-add').addEventListener('click',()=>{
    if(!$('label').value.trim())notify('先填写线路备注');
    else if(nodePresets.includes($('label').value.trim()))notify('已加入常用备注');
  });
  $('forget-label').addEventListener('click',()=>notify('已从常用备注移除'));
  new MutationObserver(()=>{const msg=$('copy-status').textContent;if(msg)notify(msg)}).observe($('copy-status'),{childList:true});
  new MutationObserver(displayRecords).observe($('ai-history'),{childList:true});
  new MutationObserver(displayRecords).observe($('history'),{childList:true});
  const stages=new MutationObserver(()=>{paintContext();paintSpeed()});
  for(const id of ['status','ai-status'])stages.observe($(id),{childList:true});
  for(const id of ['mode','target','ai-profile','privacy-tests','ai-target-picks']){
    $(id).addEventListener('change',()=>{
      if(['ai-profile','ai-target-picks'].includes(id))services();
      paintContext();paintSpeed();
    });
  }
  window.addEventListener('pageshow',e=>{
    if(e.persisted){resetAdditionalChecks();$('privacy-mask').checked=true;$('privacy-mask').dispatchEvent(new Event('change'));paintContext()}
  });
  resetAdditionalChecks();displayRecords();routeTask();installRecovery();

  const chart=$('ai-chart');
  const move=(/** @type {number} */ step)=>showRound(roundIndex+step);
  $('prev-round').addEventListener('click',()=>move(-1));
  $('next-round').addEventListener('click',()=>move(1));
  chart.addEventListener('keydown',event=>{
    if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
      event.preventDefault();move(event.key==='ArrowRight'?1:-1);
    }
  });
  function point(/** @type {PointerEvent} */ event){
    if(!chartData)return;
    const x=event.clientX-chart.getBoundingClientRect().left;
    showRound(1+Math.round((chartData.count-1)*(x-64)/Math.max(chart.clientWidth-82,1)));
  }
  chart.addEventListener('pointermove',point);chart.addEventListener('pointerdown',point);

  const headings=Array.from(document.querySelectorAll('#node-compare-table th'));
  const markSort=()=>headings.forEach((th,i)=>{
    if(i===compareColumn)th.setAttribute('aria-sort',compareAscending?'ascending':'descending');
    else th.removeAttribute('aria-sort');
  });
  headings.forEach((th,i)=>{
    const sort=node('button',th.textContent||'');
    sort.type='button';
    sort.addEventListener('click',()=>{
      compareAscending=compareColumn===i?!compareAscending:[0,3,4].includes(i);
      compareColumn=i;
      renderTrends();markSort();
    });
    th.replaceChildren(sort);
  });
  markSort();

  if(typeof ResizeObserver!=='undefined'){
    let lastWidth=0;
    new ResizeObserver(()=>{
      const w=$('ai-chart').clientWidth;
      if(w>0 && w!==lastWidth && chartData && !$('ai-chart-box').hidden){
        lastWidth=w;
        renderAiChart(chartData.samples,chartData.count,chartData.drift);
      }
    }).observe($('ai-chart'));
  }
}
if(typeof document.querySelectorAll==='function' && typeof MutationObserver!=='undefined')setupInstruments();

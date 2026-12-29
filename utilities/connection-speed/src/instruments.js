// The dashboard mirrors existing results. No probes or persistence of its own.
const showAIOptions=(/** @type {boolean} */ show)=>{
  $('ai-options').hidden=!show;
  $('ai-edit').setAttribute('aria-expanded',String(show));
  $('ai-edit').textContent=show?'收起设置':'检测设置';
};
function startPresentation(){
  $('ai-edit').hidden=false;
  $('latest-ai').hidden=true;
  $('show-exits').hidden=true;
  showAIOptions(false);
}
function setupInstruments() {
  $('ai-edit').addEventListener('click',()=>showAIOptions($('ai-options').hidden));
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
    const running=activeKind==='speed'||(activeKind==='suite' && $('progress-value').textContent!=='100%');
    const up=$('up').textContent||'—',down=$('down').textContent||'—';
    const local=$('international').hidden || (down==='—' && $('ping').textContent==='—' && !$('domestic').hidden);
    const uploading=running && up!=='—' && !local;
    const value=(local?$('cn-down').textContent:uploading?up:down)||'—';
    const statusText=$('status').textContent||'';
    const idle=statusText==='等待开始';
    const speed=Math.max(0,parseFloat(value)||0);
    const display=idle?'0.0':value;
    $('dial-caption').textContent=idle?'等待测速':value==='—'?(running?'正在测量':'暂无读数'):local?'国内下载':uploading?'海外上传':'海外下载';
    $('dial-value').classList.toggle('long',display.length>5);
    if(previous!==display){setDial(speed,display);previous=display}
    $('side-name').textContent=local&&!idle?'直连基准':uploading?'下载':'上传';
    $('side-speed').textContent=idle?'—':local?$('cn-ref').textContent:uploading?down:up;
    $('side-ping').textContent=$(local?'cn-ping':'ping').textContent;
    const feedback=$('speed-feedback');
    feedback.hidden=idle;
    feedback.textContent=(statusText==='测速完成，已保存到本机'?'已保存 · 查看测速详情':statusText)+'  ›';
    const progress=/** @type {HTMLProgressElement} */ ($('meter-progress'));
    progress.hidden=!running;
    progress.value=parseFloat($('progress-value').textContent||'0')||0;
    if(running)$('measurement').setAttribute('open','');
  }
  const changes=new MutationObserver(paintSpeed);
  for(const id of ['cn-down','cn-ref','cn-ping','ping','up','down','status','international','domestic','start','progress-value'])changes.observe($(id),{childList:true,attributes:true,attributeFilter:['hidden']});
  $('speed-feedback').addEventListener('click',()=>$('measurement').setAttribute('open',''));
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
      name.append(node('small',detail+' · 快测 '+(t.family==='anthropic'?3:6)+' 次'));
      const read=node('span','待检测','service-state');read.id='brief-'+t.id;
      row.append(logo,name,read);
      return row;
    }));
    $('quick-hint').textContent=(includesClaude()?'Cloudflare 采样 6 次，Claude 采用低频检测。':'快测共 6 轮，不使用账号凭据。');
    const extra=['ai-ipstack','ai-udp','ai-dns'].filter(id=>/** @type {HTMLInputElement} */($(id)).checked).length;
    if(extra)$('quick-hint').prepend('已启用 '+extra+' 项隐私检测。');
    context();
    $('suite-desc').textContent='国内外测速、负载延迟和 '+chosen.length+' 个 AI 目标'+(extra?'，含 '+extra+' 项隐私检测':'');
  }
  const context=()=>{
    const extra=['ai-ipstack','ai-udp','ai-dns'].filter(id=>/** @type {HTMLInputElement} */($(id)).checked).length;
    $('ai-context').textContent=selectedTargetIds.size+' 个目标 · '+($('ai-profile').value==='quick'?'快速检测':'深度检测')+(extra?' · '+extra+' 项隐私检测':'');
  };
  $('ai-profile').addEventListener('change',context);
  new MutationObserver(context).observe($('ai-run'),{attributes:true,attributeFilter:['disabled']});
  services();
  for(const id of ['ai-target-picks','privacy-tests'])$(id).addEventListener('change',services);
  $('ai-options').addEventListener('change',()=>{
    if(!$('ai-results').hidden)$('ai-context').textContent+=' · 下次生效';
  });
  // Keep the quick selector and the advanced form on a single source of truth.
  const menu=$('pick-menu'),trigger=$('choose');
  const originals=Array.from(document.querySelectorAll('#ai-target-picks input')).map(e=>/** @type {HTMLInputElement} */(e));
  function reflectSelection(){
    $('pick-label').textContent='选择目标 · '+selectedTargetIds.size;
    originals.forEach((source,i)=>{
      const copy=/** @type {HTMLInputElement} */($('pick-'+i));
      copy.checked=source.checked;
      copy.disabled=source.disabled;
    });
  }
  const hidePicker=(restore=false)=>{
    menu.hidden=true;trigger.setAttribute('aria-expanded','false');
    if(restore)trigger.focus({preventScroll:true});
  };
  let timer=0;
  const notify=(/** @type {string} */ text)=>{
    clearTimeout(timer);
    $('notice').hidden=false;$('notice').textContent=text;
    timer=window.setTimeout(()=>{$('notice').hidden=true;},2600);
  };
  originals.forEach((source,i)=>{
    const label=node('label'),copy=node('input');
    copy.type='checkbox';copy.id='pick-'+i;
    label.append(copy,node('span',AI_TARGETS[i].name));$('pick-items').append(label);
    copy.addEventListener('change',()=>{
      const attempted=copy.checked; source.checked=attempted;source.dispatchEvent(new Event('change',{bubbles:true}));
      if(attempted!==source.checked)notify('请至少保留一个检测目标');
      reflectSelection();
    });
  });
  reflectSelection();
  $('ai-target-picks').addEventListener('change',()=>reflectSelection());
  new MutationObserver(()=>{reflectSelection();if(active)hidePicker()}).observe($('ai-run'),{attributes:true,attributeFilter:['disabled']});
  trigger.addEventListener('click',()=>{
    if(!menu.hidden){hidePicker(true);return}
    reflectSelection();menu.hidden=false;trigger.setAttribute('aria-expanded','true');
    const box=trigger.getBoundingClientRect();
    menu.classList.toggle('above',box.bottom+menu.offsetHeight+12>innerHeight && box.top>innerHeight-box.bottom);
    $('pick-0').focus({preventScroll:true});
    const area=menu.getBoundingClientRect();
    if(area.bottom>innerHeight||area.top<0)menu.scrollIntoView({block:'nearest'});
  });
  const inside=(/** @type {Event} */ event)=>event.composedPath().some(el=>el===menu||el===trigger);
  document.addEventListener('pointerdown',event=>{if(!menu.hidden&&!inside(event))hidePicker()});
  document.addEventListener('focusin',event=>{if(!menu.hidden&&!inside(event))hidePicker()});
  document.addEventListener('keydown',event=>{if(!menu.hidden&&event.key==='Escape'){event.preventDefault();hidePicker(true)}});
  $('pick-done').addEventListener('click',()=>hidePicker(true));
  menu.querySelector('a')?.addEventListener('click',()=>{hidePicker();showAIOptions(true);$('ai-custom').setAttribute('open','')});
  $('node-preset-add').addEventListener('click',()=>{
    const value=$('label').value.trim();
    if(!value)notify('先填写线路备注');
    else if(nodePresets.includes(value))notify('本页已添加「'+value+'」');
  });
  $('forget-label').addEventListener('click',()=>notify('已从常用备注移除'));
  new MutationObserver(()=>{const msg=$('copy-status').textContent;if(msg)notify(msg)}).observe($('copy-status'),{childList:true});
  const links=Array.from(document.querySelectorAll('a[data-nav]'));
  function syncNav(){
    const position=(/** @type {string} */ id)=>$(id).getBoundingClientRect().top;
    const edge=Math.min(innerHeight*.3,190);
    const tail=scrollY+innerHeight>=document.documentElement.scrollHeight-2;
    const current=tail || position('records')<=edge?'records':
      position('route')<=edge || (!$('ai-options').hidden && $('privacy-tests').hasAttribute('open') && position('privacy-tests')<=edge && position('ai-status')>0)?'privacy-tests':
      position('ai')<=edge?'ai':'overview';
    for(const a of links){
      if(a.getAttribute('data-nav')===current) a.setAttribute('aria-current','location');
      else a.removeAttribute('aria-current');
    }
  }
  let pending=false;
  function refresh(){if(!pending){ pending=true;requestAnimationFrame(()=>{pending=false;syncNav()}); }}
  window.addEventListener('scroll',refresh,{passive:true});
  window.addEventListener('resize',()=>{refresh();if(!menu.hidden)hidePicker(true)});
  document.querySelector('[data-nav="privacy-tests"]')?.addEventListener('click',()=>{showAIOptions(true);$('privacy-tests').setAttribute('open','')});
  window.addEventListener('hashchange',()=>{
    if(location.hash==='#privacy-tests'||location.hash==='#ai-custom'){
      showAIOptions(true);
      const dest=$(location.hash.slice(1));dest.setAttribute('open','');dest.scrollIntoView();
    }
  });
  if(location.hash==='#ai-custom')$('ai-custom').setAttribute('open','');
  syncNav();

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

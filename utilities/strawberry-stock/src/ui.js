const $=id=>document.getElementById(id);
let state=structuredClone(INITIAL);
const number=n=>n===null?'待补':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1}).format(n);
const md=s=>s?s.slice(5).replace('-','/'):'待补';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const beijingToday=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const weekday=s=>['周日','周一','周二','周三','周四','周五','周六'][new Date(s+'T00:00:00Z').getUTCDay()];
const fmtCups=n=>n===null?'待补':number(n/10000)+' 万杯';
const groupName={tea:'草莓冰柠茶',milk:'草莓冰柠奶',shared:'茶 + 奶（按配方加权）',unknown:'待确认用途'};
const fields=[['stock','首批销售箱','number'],['pack','最小规格净含量','number'],['sales','每销售箱个数','number'],['incoming','每来货箱个数','number'],['kit','每套全家桶销售箱','number'],['group','对应产品','group'],['teaDose','茶单杯用量','number'],['milkDose','奶单杯用量','number'],['yield','应产率 %','number'],['production','补货生产天数','number'],['transport','备仓运输天数','number'],['moq','起订来货箱数','number'],['basis','备货依据','basis']];
function editor(){
  $('editHead').innerHTML='<tr><th>原料 / 用量单位</th>'+fields.map(f=>`<th>${f[1]}</th>`).join('')+'</tr>';
  $('editRows').innerHTML=state.materials.map(m=>'<tr><td>'+esc(m.name)+`<small>净含量及用量：${esc(m.unit)}</small></td>`+fields.map(([key,,type])=>{
    const attr=`data-id="${esc(m.id)}" data-key="${esc(key)}" aria-label="${esc(m.name+' '+fields.find(f=>f[0]===key)[1])}"`;
    if(type==='group'||type==='basis'){
      const options=type==='group'?Object.entries(groupName):['待确认','疑似铺货下限','按铺货下限','按销售'].map(x=>[x,x]);
      return `<td><select ${attr}>${options.map(([v,t])=>`<option value="${esc(v)}" ${m[key]===v?'selected':''}>${esc(t)}</option>`).join('')}</select></td>`;
    }
    const integer=['stock','sales','incoming','kit','production','transport','moq'].includes(key);
    return `<td><input ${attr} type="number" min="${['pack','sales','incoming','yield'].includes(key)?(integer?'1':'0.001'):'0'}" ${key==='yield'?'max="100"':''} step="${integer?'1':'any'}" value="${m[key]??''}" placeholder="待补"></td>`;
  }).join('')+'</tr>').join('');
}
function render(){
  const today=beijingToday(),r=calculate(state,today),dLabel=r.decisionDay>0?'D'+r.decisionDay:'上线前 '+(-diff(state.decision,state.launch))+' 天';
  const stat=(v,label,cls='')=>`<div class="hero-stat ${cls}"><strong>${v}</strong><span>${label}</span></div>`;
  let riskTitle='已知原料可衔接', riskNote='仍有 '+r.unknown+' 项周期待补';
  if(r.maxGap===null){riskTitle='周期待补';riskNote='暂无可计算的到店日';}
  else if(r.maxGap>0){riskTitle=md(r.shortageStart)+' <small>起</small>';riskNote='预计断货 · 最长缺口 '+r.maxGap+' 天';}
  else if(!r.unknown){riskNote='各项已知到店日均可衔接';}
  $('heroStats').innerHTML=stat(md(state.launch)+` <small>${weekday(state.launch)}</small>`,'上线日')+stat(number(state.stores)+' <small>家</small>','参与门店')+stat('39.1 <small>万杯</small>','首批备货出杯数 · 固定参考')+stat(md(state.decision)+` <small>${weekday(state.decision)}</small>`,'二次补货决策日 · '+dLabel)+stat(riskTitle,riskNote,'risk');
  $('coverageNote').textContent=`参考覆盖率 = 39.1 ÷ 38.4 = ${(r.coverageRate*100).toFixed(1)}%。对照市场 14 天目标；当前首批覆盖 ${state.coverage} 天为独立假设，待供应链确认。`;
  $('firstRule').textContent=`按 ${state.coverage} 天覆盖测算 · ${md(r.end)} 用完 · 不计门店损耗`;
  $('decisionRule').textContent=`${md(state.decision)} 决策 / 下单（${dLabel}）`;
  const defaultKit=r.materials.every(m=>m.id==='coffee'?m.kit===null:m.kit===1);
  $('kitNote').innerHTML=`全家桶预留 ${number(state.stores)} 套；单链数量 = 备货量 − 门店数 × 每套配置。<strong>业务确认口径：</strong>${defaultKit?'当前已知原料每套各 1 个销售箱，待业务确认；具体配置可在下方修改。':'已按下表的每套配置重算，请按实际全家桶组成确认。'}`;
  $('stockRows').innerHTML=r.materials.map(m=>{
    const spec=positive(m.sales)?`${number(m.pack)}${esc(m.unit)} × ${m.sales}${esc(m.piece)}`:'销售箱规待补';
    const reasons=[];
    if(m.cups===null){if(m.dose===null)reasons.push('待补单杯用量');if(m.yield===null)reasons.push('应产率待补');if(m.stock===null)reasons.push('首批备货待补');if(m.sales===null)reasons.push('销售箱规待补');if(m.pack===null)reasons.push('最小规格待补');if(m.group==='unknown')reasons.push('对应产品待确认');}
    let basis=m.basis==='疑似铺货下限'?'疑似按铺货下限<small>待供应链确认</small>':esc(m.basis);
    return `<tr><td>${esc(m.name)}<small>${spec}</small></td><td class="num">${number(m.stock)}</td><td class="num">${number(m.reserved)}<small>${m.kit===null?'全家桶配置待补':'每套 '+m.kit+' 销售箱'}</small></td><td class="num">${m.single===null?'待补':m.single<0?`<span class="danger">预留不足 ${number(-m.single)}</span>`:number(m.single)}</td><td>${m.cups===null?'<span class="pending">'+reasons[0]+'</span><small>'+reasons.slice(1).join(' · ')+'</small>':fmtCups(m.cups)+`<small>目标覆盖 ${(m.cups/m.target*100).toFixed(1)}%</small>`}</td><td>${m.target===null?'待确认':fmtCups(m.target)}<small>${groupName[m.group]}${m.group==='shared'?'':' · 用途待 BOM 核对'}</small></td><td>${basis}</td></tr>`;
  }).join('');
  drawStock(r);
  const long=r.materials.filter(m=>m.latest&&diff(m.latest,state.launch)<0&&m.gap>0);
  const missing=r.materials.filter(m=>m.lead===null).map(m=>esc(m.name)).join('、');
  $('riskConclusion').innerHTML=`<strong>首批预计 ${md(r.end)} 用完${r.maxGap>0?'，'+md(r.shortageStart)+' 起存在断货风险，已知原料最长缺口 '+r.maxGap+' 天。':r.maxGap===null?'；所有原料周期待补，暂无法计算断货缺口。':'；已知周期的原料暂无衔接缺口。'}</strong><p>${long.length?long.map(m=>esc(m.name)).join('、')+'来不及等本次决策日的数据，第二批需要在上线前按预测下单。':'请按各原料最晚下单日安排补货。'}${missing?' '+missing+'补货参数待补，暂不能判断断货风险。':''}</p>`;
  $('riskRows').innerHTML=[...r.materials].sort((a,b)=>(b.gap??-1)-(a.gap??-1)).map(m=>`<tr><td>${esc(m.name)}</td><td>${m.lead===null?'待补周期':m.lead+' 天'}</td><td class="num">${m.arrival??'待补'}</td><td>${m.gap===null?'<span class="pending">无法判断</span>':m.gap>0?`<span class="tag danger">断货 ${m.gap} 天</span>`:'<span class="tag ok">不断货</span>'}</td><td class="num ${m.overdue?'danger':''}">${m.latest??'待补'}${m.overdue?'<small class="danger">已过最晚下单日</small>':''}</td></tr>`).join('');
  $('riskFoot').textContent=`此风险基于所有原料统一覆盖 ${state.coverage} 天的假设；不是根据缺失的 BOM 反推出的实际耗尽日。最晚下单日状态按北京时间 ${today} 判断。`;
  $('timelineNote').textContent=`${state.decision} 下单，预计到店日 = 决策日 + 补货生产周期 + 备仓运输 + 5 天。首批 ${r.end} 用完，次日 ${r.shortageStart} 起检验缺口。`;
  drawTimeline(r);
  $('materialCards').innerHTML=r.materials.map(m=>{
    let moq=m.moq===null?'起订量：待补':`起订量 ${number(m.moq)} ${m.id==='coffee'?'件':'来货箱'}`;
    if(m.moq!==null&&m.incoming!==null)moq+=`（${number(m.pack)}${esc(m.unit)} × ${m.incoming}${esc(m.piece)}）`;
    if(m.moqSales!==null)moq+=`<br>= <strong>${number(m.moqSales)} 销售箱</strong>${m.ratio!==null?'，首批的 '+Math.round(m.ratio*100)+'%':''}`;
    if(m.moq!==null&&m.stock===0)moq+='<br>首批为 0，无法计算起订量占比';
    const pending=[];
    if(m.stock===null)pending.push('首批备货');
    if(m.sales===null)pending.push('销售箱规');
    if(m.incoming===null&&m.moq!==null)pending.push('来货箱规');
    if(m.group==='unknown')pending.push('配方用途');
    const missing=[];if(m.production===null)missing.push('补货生产周期');if(m.transport===null)missing.push('备仓运输周期');
    return `<article class="material-card"><h3>${esc(m.name)}</h3><p>生产 ${number(m.production)} ${m.production===null?'':'天'} · 运输 ${number(m.transport)} ${m.transport===null?'':'天'} · 到店 ${state.lastMile} 天</p><p>${moq}</p><div class="result ${m.arrival===null?'incomplete':''}">${m.arrival===null?missing.join('、')+'待补':`预计到店 <strong>${m.arrival}</strong><br><strong>${m.gap>0?'断货 '+m.gap+' 天':'不断货'}</strong><br>最晚下单日 <strong>${m.latest}</strong>${m.overdue?'<br><strong>已过最晚下单日</strong>':''}`}</div>${m.ratio>1?'<p class="moq-risk">最低起订量已超过整个首批；若决策日销量一般，二次补货有积压风险。</p>':''}${pending.length?'<p class="pending">'+pending.join('、')+'待补。</p>':''}</article>`;
  }).join('');
  $('asOf').textContent='状态日期：'+today+'（北京时间） · 本页不调用外部接口，不上传数据。';
}
function svgRoot(label,h,content){return `<svg viewBox="0 0 1000 ${h}" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${content}</svg>`}
function drawStock(r){
  const left=138,right=895,row=46,top=24,axisY=top+row*r.materials.length,svgH=axisY+38;
  const max=Math.max(1000,...r.materials.map(m=>Math.max(m.stock??0,m.reserved??0)))*1.12;
  const x=n=>left+n/max*(right-left);let body='';
  for(let i=0;i<=5;i++){const n=max*i/5,xx=x(n);body+=`<line x1="${xx}" x2="${xx}" y1="10" y2="${axisY}" stroke="#ede9df"/><text x="${xx}" y="${axisY+22}" text-anchor="middle">${number(n)}</text>`;}
  r.materials.forEach((m,i)=>{const y=top+i*row;body+=`<text x="125" y="${y+15}" text-anchor="end">${esc(m.name)}</text>`;
    if(m.stock===null){body+=`<text x="${left+10}" y="${y+15}">首批备货待补</text>`;return;}
    const reserve=m.reserved===null?0:Math.min(m.reserved,m.stock),single=Math.max(0,m.stock-reserve);
    body+=`<rect x="${left}" y="${y}" width="${x(reserve)-left}" height="24" rx="2" fill="var(--kit)"/><rect x="${x(reserve)}" y="${y}" width="${x(single)-left}" height="24" rx="2" fill="var(--red)"/><text x="${x(m.stock)+6}" y="${y+16}">${number(m.stock)} 箱</text>`;
    if(reserve>max*.15)body+=`<text x="${left+7}" y="${y+16}" style="font-size:11px">全家桶 ${number(reserve)}</text>`;
    if(m.single<0||m.reserved===null)body+=`<text x="${left+8}" y="${y+38}" style="fill:var(--deep-red);font-size:10px">${m.single<0?'全家桶预留不足':'全家桶配置待补；暂按总量显示'}</text>`;
  });
  body+=`<text x="970" y="${axisY+22}" text-anchor="end">销售箱</text>`;
  $('stockChart').innerHTML=svgRoot('全家桶预留与单链备货数量',svgH,body);
}
function drawTimeline(r){
  const dates=[state.launch,state.decision,r.end,r.shortageStart,...r.materials.map(m=>m.arrival).filter(Boolean)].sort();
  const start=plus(dates[0],-2),end=plus(dates.at(-1),3),span=diff(end,start),left=144,right=910;
  const x=s=>left+diff(s,start)/span*(right-left),row=53,top=100,height=top+row*r.materials.length+48;
  let body='';
  for(let n=0;n<=span;n+=Math.max(1,Math.ceil(span/8))){const d=plus(start,n),xx=x(d);body+=`<line x1="${xx}" x2="${xx}" y1="83" y2="${height-45}" stroke="#eee9df"/><text x="${xx}" y="${height-17}" text-anchor="middle">${md(d)}</text>`;}
  [[state.launch,'上线',19],[state.decision,'决策',43],[r.end,'首批用完',67]].forEach(([d,t,y])=>{
    const xx=x(d),anchor=xx>820?'end':'start';
    body+=`<line x1="${xx}" x2="${xx}" y1="${y+5}" y2="${height-42}" stroke="#aaa89c" stroke-dasharray="4 4"/><text x="${xx+(anchor==='start'?4:-4)}" y="${y}" text-anchor="${anchor}" style="fill:var(--deep-red)">${md(d)} ${t}</text>`;
  });
  r.materials.forEach((m,i)=>{
    const y=top+i*row;body+=`<text x="132" y="${y+16}" text-anchor="end">${esc(m.name)}</text>`;
    if(m.arrival===null){body+=`<line x1="${left}" x2="${right}" y1="${y+10}" y2="${y+10}" stroke="#dfdacf" stroke-dasharray="4 4"/><text x="${left+12}" y="${y+29}">补货生产 / 备仓运输参数待补，无法判断到店日</text>`;return;}
    if(m.gap>0)body+=`<rect x="${x(r.shortageStart)}" y="${y-7}" width="${x(m.arrival)-x(r.shortageStart)}" height="43" fill="var(--pink)"/><text x="${Math.min(x(r.shortageStart)+4,right-86)}" y="${y+33}" style="fill:var(--deep-red);font-size:10px">缺口 ${m.gap} 天</text>`;
    let cursor=state.decision;
    [[m.production,'var(--red)'],[m.transport,'var(--gold)'],[state.lastMile,'var(--green)']].forEach(([n,color])=>{const next=plus(cursor,n);body+=`<rect x="${x(cursor)}" y="${y}" width="${Math.max(0,x(next)-x(cursor))}" height="21" fill="${color}"/>`;cursor=next;});
    body+=`<circle cx="${x(m.arrival)}" cy="${y+10.5}" r="4" fill="var(--green)" stroke="white"/><text x="${x(m.arrival)+7}" y="${y+15}" style="fill:#356b50">${md(m.arrival)}</text>`;
  });
  $('timeline').innerHTML=svgRoot('补货生产运输和首批用完后的断货缺口',height,body);
}
function applyParams(){
  const candidate={...state,launch:$('launch').value,decision:$('decision').value,coverage:Number($('coverage').value),stores:Number($('stores').value)};
  try{validate(candidate);state=candidate;render();$('paramError').textContent='';return true;}catch(e){$('paramError').textContent=e.message+'；图表仍显示上一次有效测算。';return false;}
}
$('params').addEventListener('submit',e=>{e.preventDefault();applyParams()});
$('params').addEventListener('change',applyParams);
document.querySelectorAll('[data-days]').forEach(b=>b.addEventListener('click',()=>{$('coverage').value=b.dataset.days;applyParams()}));
$('bomForm').addEventListener('submit',e=>{
  e.preventDefault();const candidate=structuredClone(state);
  $('editRows').querySelectorAll('[data-key]').forEach(input=>{const m=candidate.materials.find(m=>m.id===input.dataset.id);m[input.dataset.key]=input.tagName==='SELECT'?input.value:input.value.trim()===''?null:Number(input.value);});
  try{validate(candidate);state=candidate;render();$('bomStatus').textContent='参数已应用，整页已更新。';$('bomStatus').className='small';}catch(error){$('bomStatus').textContent=error.message+'，未应用。';$('bomStatus').className='small danger';}
});
editor();render();

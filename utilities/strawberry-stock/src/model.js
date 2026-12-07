'use strict';
const DAY = 86400000;
const INITIAL = {
  launch:'2026-12-10', decision:'2026-12-14', coverage:14, stores:1941, lastMile:5,
  tea:313000, milk:78000, market:384000,
  materials:[
    {id:'puree',name:'冷冻草莓浆',pack:1000,unit:'ml',piece:'瓶',sales:2,incoming:12,stock:5040,kit:1,production:25,transport:5,moq:1000,group:'tea',basis:'待确认'},
    {id:'fruit',name:'草莓冻果',pack:500,unit:'g',piece:'包',sales:5,incoming:20,stock:5040,kit:1,production:20,transport:7,moq:500,group:'tea',basis:'待确认'},
    {id:'jam',name:'常温草莓果酱',pack:500,unit:'g',piece:'包',sales:6,incoming:12,stock:2148,kit:1,production:30,transport:5,moq:1250,group:'milk',basis:'疑似铺货下限'},
    {id:'cream',name:'雀巢淡奶油',pack:1000,unit:'g',piece:'瓶',sales:1,incoming:null,stock:2148,kit:1,production:null,transport:null,moq:null,group:'milk',basis:'疑似铺货下限'},
    {id:'milk',name:'味全纯牛乳',pack:250,unit:'ml',piece:'瓶',sales:4,incoming:null,stock:2148,kit:1,production:null,transport:null,moq:null,group:'milk',basis:'疑似铺货下限'},
    {id:'coffee',name:'爱护牌咖啡奶',pack:1000,unit:'ml',piece:'瓶',sales:null,incoming:2,stock:null,kit:null,production:7,transport:0,moq:600,group:'unknown',basis:'待确认'}
  ].map(m=>({...m,yield:null,teaDose:null,milkDose:null}))
};
function dateValue(s){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error('请填写完整日期');
  const t=Date.parse(s+'T00:00:00Z');
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==s)throw Error('日期无效');
  return t;
}
function plus(s,n){return new Date(dateValue(s)+n*DAY).toISOString().slice(0,10)}
function diff(a,b){return Math.round((dateValue(a)-dateValue(b))/DAY)}
function present(n){return typeof n==='number'&&Number.isFinite(n)}
function positive(n){return present(n)&&n>0}
function validate(s){
  dateValue(s.launch);dateValue(s.decision);
  if(!Number.isInteger(s.coverage)||s.coverage<1||s.coverage>365)throw Error('覆盖天数应为 1–365 的整数');
  if(!Number.isInteger(s.stores)||s.stores<1)throw Error('门店数应为正整数');
  for(const m of s.materials){
    for(const k of ['stock','kit','production','transport','moq','teaDose','milkDose'])
      if(m[k]!==null&&(!present(m[k])||m[k]<0))throw Error(m.name+'：参数不能为负数');
    for(const k of ['pack','sales','incoming','yield'])
      if(m[k]!==null&&!positive(m[k]))throw Error(m.name+'：规格和应产率必须大于 0');
    if(m.yield>100)throw Error(m.name+'：应产率不能超过 100%');
    for(const k of ['stock','kit','sales','incoming','production','transport','moq'])
      if(m[k]!==null&&!Number.isInteger(m[k]))throw Error(m.name+'：箱数、数量和周期应为整数');
  }
}
function calculate(s,today){
  validate(s);
  const end=plus(s.launch,s.coverage-1), shortageStart=plus(end,1);
  const materials=s.materials.map(m=>{
    const lead=present(m.production)&&present(m.transport)?m.production+m.transport+s.lastMile:null;
    const arrival=lead===null?null:plus(s.decision,lead);
    const latest=lead===null?null:plus(shortageStart,-lead);
    const gap=arrival===null?null:Math.max(0,diff(arrival,shortageStart));
    const moqSales=present(m.moq)&&positive(m.incoming)&&positive(m.sales)?m.moq*m.incoming/m.sales:null;
    const ratio=moqSales!==null&&positive(m.stock)?moqSales/m.stock:null;
    const reserved=present(m.kit)?s.stores*m.kit:null;
    const single=present(m.stock)&&reserved!==null?m.stock-reserved:null;
    const target=m.group==='tea'?s.tea:m.group==='milk'?s.milk:m.group==='shared'?s.tea+s.milk:null;
    let dose=null;
    if(m.group==='tea'&&positive(m.teaDose))dose=m.teaDose;
    if(m.group==='milk'&&positive(m.milkDose))dose=m.milkDose;
    if(m.group==='shared'&&positive(m.teaDose)&&positive(m.milkDose))dose=(s.tea*m.teaDose+s.milk*m.milkDose)/(s.tea+s.milk);
    const cups=present(m.stock)&&positive(m.pack)&&positive(m.sales)&&positive(m.yield)&&positive(dose)?m.stock*m.pack*m.sales*(m.yield/100)/dose:null;
    return {...m,lead,arrival,latest,gap,moqSales,ratio,reserved,single,target,dose,cups,overdue:!!(latest&&today&&diff(today,latest)>0)};
  });
  const known=materials.filter(m=>m.gap!==null);
  return {end,shortageStart,materials,maxGap:known.length?Math.max(...known.map(m=>m.gap)):null,unknown:materials.length-known.length,decisionDay:diff(s.decision,s.launch)+1,coverageRate:(s.tea+s.milk)/s.market};
}
if(typeof module!=='undefined')module.exports={INITIAL,plus,diff,calculate,validate};

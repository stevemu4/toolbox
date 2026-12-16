// Executes the shipped UI code against a minimal DOM; this is not visual browser QA.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const template=fs.readFileSync(require('node:path').join(__dirname,'../src/index.html'),'utf8');
const nodes=new Map();
function node(id,value=''){
  const n={id,value,textContent:'',innerHTML:'',className:'',dataset:{},events:{},addEventListener(e,fn){this.events[e]=fn},querySelectorAll(){return []}};
  nodes.set(id,n);return n;
}
for(const m of template.matchAll(/\bid="([^"]+)"/g)){assert.ok(!nodes.has(m[1]),'duplicate id');node(m[1]);}
Object.entries({launch:'2026-12-10',decision:'2026-12-14',coverage:'14',stores:'1941'}).forEach(([k,v])=>nodes.get(k).value=v);
const presets=[node('preset14'),node('preset8')];presets[0].dataset.days='14';presets[1].dataset.days='8';
const document={getElementById(id){assert.ok(nodes.has(id),'missing node '+id);return nodes.get(id)},querySelectorAll(selector){assert.equal(selector,'[data-days]');return presets}};
const ctx=vm.createContext({document,structuredClone,Intl,Date,console});
for(const file of ['model.js','ui.js'])vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'../src',file),'utf8'),ctx);
assert.match(nodes.get('heroStats').innerHTML,/30 天/);
assert.match(nodes.get('stockRows').innerHTML,/待补单杯用量/);
assert.match(nodes.get('riskRows').innerHTML,/2026-11-14/);
assert.match(nodes.get('materialCards').innerHTML,/119%/);
assert.match(nodes.get('timeline').innerHTML,/12\/23 首批用完/);
assert.equal((nodes.get('riskRows').innerHTML.match(/<tr>/g)||[]).length,6);
presets[1].events.click();assert.match(nodes.get('heroStats').innerHTML,/36 天/);assert.match(nodes.get('timeline').innerHTML,/12\/17 首批用完/);
assert.match(nodes.get('heroStats').innerHTML,/12\/18/);
nodes.get('coverage').value='0';nodes.get('params').events.change();assert.match(nodes.get('paramError').textContent,/1–365/);assert.match(nodes.get('heroStats').innerHTML,/36 天/);
presets[0].events.click();assert.match(nodes.get('heroStats').innerHTML,/30 天/);assert.equal(nodes.get('paramError').textContent,'');
const inputs=[...nodes.get('editRows').innerHTML.matchAll(/<input ([^>]+)>/g)].map(([,attrs])=>({tagName:'INPUT',dataset:{id:attrs.match(/data-id="([^"]+)"/)[1],key:attrs.match(/data-key="([^"]+)"/)[1]},value:attrs.match(/value="([^"]*)"/)[1]}));
nodes.get('editRows').querySelectorAll=()=>inputs;
function set(id,key,value){inputs.find(n=>n.dataset.id===id&&n.dataset.key===key).value=value;}
set('puree','yield','60');set('puree','teaDose','30');set('puree','kit','2');
nodes.get('bomForm').events.submit({preventDefault(){}});
assert.match(nodes.get('stockRows').innerHTML,/20.2 万杯/);assert.match(nodes.get('stockRows').innerHTML,/每套 2 销售箱/);assert.match(nodes.get('kitNote').innerHTML,/已按下表/);
set('puree','pack','');nodes.get('bomForm').events.submit({preventDefault(){}});assert.match(nodes.get('stockRows').innerHTML,/最小规格待补/);
set('puree','yield','120');nodes.get('bomForm').events.submit({preventDefault(){}});assert.match(nodes.get('bomStatus').textContent,/未应用/);
set('puree','yield','60');
for(const input of inputs.filter(item=>item.dataset.key==='production')) input.value='';
nodes.get('bomForm').events.submit({preventDefault(){}});
assert.match(nodes.get('heroStats').innerHTML,/暂无可计算的到店日/);
assert.match(nodes.get('riskConclusion').innerHTML,/暂无法计算断货缺口/);
assert.doesNotMatch(nodes.get('heroStats').innerHTML,/已知原料可衔接/);
for(const n of nodes.values())assert.doesNotMatch(n.innerHTML,/undefined|NaN|Infinity/,'invalid rendered output in '+n.id);
console.log('PASS: shipped UI initial render, 8/14-day controls, invalid input handling, BOM application, all six ingredients.');

// The card must reflect the current editable BOM rather than the baseline snapshot.
inputs.push({tagName:'SELECT',dataset:{id:'coffee',key:'group'},value:'milk'});
function card(){
  nodes.get('bomForm').events.submit({preventDefault(){}});
  return nodes.get('materialCards').innerHTML.split('爱护牌咖啡奶</h3>').pop().split('</article>')[0];
}
set('coffee','stock','100');set('coffee','sales','2');set('coffee','milkDose','10');set('coffee','yield','100');
set('coffee','production','7');
assert.doesNotMatch(card(),/待补/);
assert.match(nodes.get('stockRows').innerHTML,/2 万杯/);
for(const [key,empty,full,label] of [['group','unknown','milk','配方用途'],['sales','','2','销售箱规'],['stock','','100','首批备货'],['incoming','','2','来货箱规']]){
  set('coffee',key,empty);
  assert.deepEqual([...card().matchAll(/class="pending">([^<]+)/g)].map(m=>m[1]),[label+'待补。']);
  set('coffee',key,full);
}
set('coffee','stock','0');
assert.doesNotMatch(card(),/待补|Infinity/);
assert.match(card(),/首批为 0/);

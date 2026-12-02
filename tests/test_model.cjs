const assert=require('node:assert/strict');
const {INITIAL,calculate,plus,diff}=require('../src/model.js');
const s=structuredClone(INITIAL),r=calculate(s,'2026-11-04');
assert.equal(r.end,'2026-12-23');assert.equal(r.shortageStart,'2026-12-24');assert.equal(r.decisionDay,5);
for(const [id,arrival,gap,latest,boxes,ratio] of [
  ['jam','2027-01-23',30,'2026-11-14',2500,116],
  ['puree','2027-01-18',25,'2026-11-19',6000,119],
  ['fruit','2027-01-15',22,'2026-11-22',2000,40],
  ['coffee','2026-12-26',2,'2026-12-12',null,null]]){
  const m=r.materials.find(m=>m.id===id);assert.equal(m.arrival,arrival);assert.equal(m.gap,gap);assert.equal(m.latest,latest);assert.equal(m.moqSales,boxes);assert.equal(m.ratio===null?null:Math.round(m.ratio*100),ratio);
}
assert.equal((r.coverageRate*100).toFixed(1),'101.8');
assert.equal(r.materials[0].single,3099);assert.equal(r.materials[2].single,207);
assert.ok(r.materials.every(m=>m.cups===null));
assert.equal(r.materials.find(m=>m.id==='cream').gap,null);
assert.equal(r.materials.find(m=>m.id==='milk').arrival,null);
assert.equal(r.materials.find(m=>m.id==='coffee').stock,null);
s.coverage=8;const r8=calculate(s,'2026-11-04');assert.equal(r8.end,'2026-12-17');assert.equal(r8.shortageStart,'2026-12-18');assert.equal(r8.maxGap,36);
for(const m of r.materials.filter(m=>m.gap!==null)){const n=r8.materials.find(n=>m.id===n.id);assert.equal(n.gap,m.gap+6);assert.equal(n.latest,plus(m.latest,-6));}
const c=structuredClone(INITIAL);c.decision='2026-12-12';assert.equal(calculate(c).materials.find(m=>m.id==='coffee').gap,0);
c.decision='2026-12-11';assert.equal(calculate(c).materials.find(m=>m.id==='coffee').gap,0);
assert.equal(calculate(INITIAL,'2026-11-15').materials.find(m=>m.id==='jam').overdue,true);
assert.equal(calculate(INITIAL,'2026-11-14').materials.find(m=>m.id==='jam').overdue,false);
const b=structuredClone(INITIAL);b.materials[0].yield=60;b.materials[0].teaDose=30;
assert.equal(calculate(b).materials[0].cups,5040*1000*2*.6/30);
b.materials[0].group='shared';b.materials[0].milkDose=20;
assert.equal(calculate(b).materials[0].cups,5040*1000*2*.6/((313000*30+78000*20)/391000));
b.materials[0].milkDose=null;assert.equal(calculate(b).materials[0].cups,null);
b.materials[0].kit=3;assert.equal(calculate(b).materials[0].single,5040-1941*3);
assert.equal(plus('2028-02-28',1),'2028-02-29');assert.equal(diff('2027-01-23','2026-12-24'),30);
for(const change of [{coverage:0},{coverage:1.5},{coverage:366},{stores:0},{launch:'2026-02-30'}])assert.throws(()=>calculate({...INITIAL,...change}));
const bad=structuredClone(INITIAL);bad.materials[0].yield=120;assert.throws(()=>calculate(bad));
console.log('PASS: 14/8-day dates, shortage boundaries, MOQ units, missing data, weighted BOM, validation.');

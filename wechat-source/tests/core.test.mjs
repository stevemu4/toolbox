import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLinks,safeName,capturePlan} from '../extension/core.js';
import {trusted,validate} from '../extension/protocol.js';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
test('mixed input normalizes and deduplicates article links',()=>{
 assert.deepEqual(parseLinks('https://mp.weixin.qq.com/s/AbC?scene=1#x\nhttp://mp.weixin.qq.com/s/AbC https://evil.com/s/x'),['https://mp.weixin.qq.com/s/AbC']);
 assert.deepEqual(parseLinks('https://mp.weixin.qq.com/s?__biz=abc&amp;mid=123&idx=1&sn=xyz&scene=4'),['https://mp.weixin.qq.com/s?__biz=abc&mid=123&idx=1&sn=xyz']);
 assert.equal(parseLinks('https://mp.weixin.qq.com.evil.com/s/a https://mp.weixin.qq.com/a https://mp.weixin.qq.com/s?mid=3').length,0);
 assert.deepEqual(parseLinks('[https://mp.weixin.qq.com/s/AbC](https://mp.weixin.qq.com/s/AbC)'),['https://mp.weixin.qq.com/s/AbC']);
 assert.deepEqual(parseLinks('https://mp.weixin.qq.com/s/a/b'),[]);
});
test('filenames cannot escape download directory',()=>{
 assert.equal(safeName('../../x:y/abc'),'_.._x_y_abc');
 assert.equal(safeName('..'),'未命名文章');assert.equal(Array.from(safeName('茶'.repeat(200))).length,65);
});
test('segment clips cover every pixel with no holes or overlap',()=>{
 for(const height of [1,1799,1800,1801,14999,15000,15001,99000]){
  const rect={x:10,y:30,width:800,height}; const p=capturePlan(rect,true),segments=p.out.filter(s=>s.name.startsWith('分段'));
  let bottom=rect.y;for(const s of segments){assert.equal(s.clip.y,bottom);bottom+=s.clip.height;assert.equal(s.clip.width,800);assert(s.clip.height<=1800);}
  assert.equal(bottom,rect.y+height);
  if(height>15000)assert.equal(p.out.some(s=>s.name==='完整长图'),false);
 }
 assert.throws(()=>capturePlan({x:0,y:0,width:NaN,height:12},true));
});
test('external requests restrict scheme, host, port and opaque origins',()=>{
 assert(trusted({url:'http://127.0.0.1:8765/',origin:'http://127.0.0.1:8765'}));
 for(const url of ['http://127.0.0.1:8888/','http://localhost:8765/','https://127.0.0.1:8765/','https://evil.com/'])assert.equal(trusted({url}),false);
 assert.equal(trusted({url:'http://127.0.0.1:8765/',origin:'null'}),false);
});
test('invalid messages and batch sizes rejected; options constrained',()=>{
 assert.throws(()=>validate({protocol:2,type:'eval'}));
 assert.throws(()=>validate({protocol:2,type:'start',requestId:'short',text:'x'}));
 const base={protocol:2,type:'start',requestId:'12345678-12345678'};
 assert.throws(()=>validate({...base,text:'https://evil.com'}));
 assert.throws(()=>validate({...base,text:Array.from({length:101},(_,i)=>'https://mp.weixin.qq.com/s/a'+i).join('\n')}));
 assert.equal(validate({...base,text:'https://mp.weixin.qq.com/s/a',options:{pace:1}}).options.pace,450);
});
test('web fixed extension ID matches manifest public key; source copies match',async()=>{
 const m=JSON.parse(await readFile(new URL('../extension/manifest.json',import.meta.url)));
 const hash=createHash('sha256').update(Buffer.from(m.key,'base64')).digest().subarray(0,16);
 const id=[...hash].map(n=>String.fromCharCode(97+(n>>4),97+(n&15))).join('');
 assert((await readFile(new URL('../web/config.js',import.meta.url),'utf8')).includes(id));
 assert.equal(await readFile(new URL('../web/core.js',import.meta.url),'utf8'),await readFile(new URL('../extension/core.js',import.meta.url),'utf8'));
 assert.deepEqual(m.permissions,['debugger','downloads','scripting','storage']);
});

test('hosted tool accepts only its HTTPS origin, dedicated path and top frame',()=>{
 assert(trusted({url:'https://tools.auspex-ai.cn/wechat/',origin:'https://tools.auspex-ai.cn',frameId:0}));
 for(const url of ['https://tools.auspex-ai.cn/','https://tools.auspex-ai.cn/wechat-evil/','http://tools.auspex-ai.cn/wechat/','https://tools.auspex-ai.cn.evil.test/wechat/','https://tools.auspex-ai.cn:444/wechat/','https://evil@tools.auspex-ai.cn/wechat/'])assert.equal(trusted({url}),false);
 assert.equal(trusted({url:'https://tools.auspex-ai.cn/wechat/',origin:'https://evil.test'}),false);
 assert.equal(trusted({url:'https://tools.auspex-ai.cn/wechat/',origin:'null'}),false);
 assert.equal(trusted({url:'https://tools.auspex-ai.cn/wechat/',frameId:1}),false);
});

test('both local extension entrypoints are narrowly scoped',()=>{
  const base='http://127.0.0.1:8765';
  for(const path of ['/','/index.html','/wechat/','/wechat/index.html'])assert(trusted({url:base+path,origin:base,frameId:0}));
  for(const path of ['/wechat','/wechat/extra','/instagram/'])assert(!trusted({url:base+path}));
  assert(!trusted({url:base+'/wechat/',frameId:8}));
  assert(!trusted({url:'https://tools.auspex-ai.cn/'}));
});

test('manifest, local server, installer and both download links identify the same release',async()=>{
  const read=path=>readFile(new URL(path,import.meta.url),'utf8');
  const {version}=JSON.parse(await read('../extension/manifest.json'));
  assert.equal(version,JSON.parse(await read('../package.json')).version);
  assert((await read('../extension/安装说明.txt')).includes(version));
  const filename='wechat-archive-extension-'+version+'.zip';
  for(const file of ['../web/index.html','../../public/wechat/index.html','../server.mjs']){
    assert((await read(file)).includes('/downloads/'+filename),file);
  }
  assert((await readFile(new URL('../../public/downloads/'+filename,import.meta.url))).length>0);
});

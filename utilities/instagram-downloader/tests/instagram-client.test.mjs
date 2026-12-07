import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

test('client stops remaining posts on throttling and locks the retry button',async()=>{
 const elements=new Map();
 const element=()=>({textContent:'',value:'',disabled:false,hidden:false,children:[],events:{},classList:{toggle(){}},append(item){this.children.push(item);},replaceChildren(){this.children=[];},addEventListener(name,fn){this.events[name]=fn;}});
 const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
 let calls=0;const saved=new Map();
 const context={document:{getElementById:get,createElement:element,querySelectorAll:()=>[]},window:{addEventListener(){}},URL,AbortController,Date,DOMException,setTimeout,clearInterval,setInterval:()=>1,sessionStorage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)},analytics:{start:()=>null,finish(){}},zipPhotos(){},fetch:async()=>{calls++;return {ok:false,json:async()=>({error:'请求被限制',stopBatch:true,retryAfter:60})};}};
 const source=(await readFile(new URL('../public/assets/instagram.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
 vm.runInNewContext(source,context);
 get('links').value='https://instagram.com/p/A/\nhttps://instagram.com/p/B/';
 await get('link-form').events.submit({preventDefault(){}});
 assert.equal(calls,1);assert.equal(get('parse').disabled,true);assert.match(get('parse').textContent,/稍后重试/);assert.match(get('status').textContent,/1 个未尝试/);assert.ok(saved.get('instagram-retry-until'));
 await get('link-form').events.submit({preventDefault(){}});assert.equal(calls,1);
});

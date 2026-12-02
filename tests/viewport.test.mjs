import test from 'node:test';
import assert from 'node:assert/strict';
import {viewportSlice,mostlyWhite,blankCapture,captureViewportImage} from '../extension/viewport.js';
test('viewport tiles cover the article including clamped last scroll',()=>{
 const rect={x:138,y:100,width:709,height:1900};let offset=0;const tiles=[];
 while(offset<rect.height){const y=Math.min(rect.y+offset,1150);const s=viewportSlice(rect,offset,{x:0,y,width:1000,height:850});tiles.push({...s,offset});offset+=s.height;}
 assert.equal(offset,1900);assert.deepEqual(tiles.map(t=>[t.offset,t.y,t.height]),[[0,0,850],[850,0,850],[1700,650,200]]);
});
test('viewport rejects clipped width and offscreen crop',()=>{
 assert.throws(()=>viewportSlice({x:900,y:0,width:709,height:100},0,{x:0,y:0,width:1000,height:850}));
 assert.throws(()=>viewportSlice({x:0,y:0,width:100,height:100},0,{x:0,y:50,width:1000,height:850}));
});
test('blank capture guard catches supplied blank article pattern, allows colorful tiles',()=>{
 assert(mostlyWhite(new Uint8ClampedArray([255,255,255,255,255,255,255,255])));
 assert(!mostlyWhite(new Uint8ClampedArray([12,60,90,255,255,255,255,255])));
 assert(blankCapture({tiles:14,blankTiles:13}));assert(!blankCapture({tiles:14,blankTiles:2}));
 assert(!blankCapture({tiles:1,blankTiles:1}));
});
test('capture never expands viewport, crops tiles at actual scroll positions, and closes bitmaps',async()=>{
 let closed=0;const commands=[],draws=[];
 globalThis.OffscreenCanvas=class{constructor(w,h){this.width=w;this.height=h;}getContext(){const main=this.width===1418;return {drawImage(...a){if(main)draws.push(a.slice(1));},getImageData(){return {data:new Uint8ClampedArray([1,2,3,255])};}};}async convertToBlob(){return new Blob(['png']);}};
 globalThis.createImageBitmap=async()=>({width:2000,height:1700,close(){closed++;}});
 const result=await captureViewportImage({rect:{x:138,y:100,width:709,height:1900},tabId:1,check(){},command:async(method,params)=>{commands.push({method,params});return {data:'AA=='};},pageCall:async(id,fn,args)=>({x:0,y:Math.min(args[0].y,1150),width:1000,height:850,bottom:2000})});
 assert.equal(closed,3);assert.equal(result.quality.tiles,3);
 assert(commands.every(c=>c.params.captureBeyondViewport===false&&!('clip' in c.params)));
 assert.deepEqual(draws.map(d=>[d[5],d[7]]),[[0,1700],[1700,1700],[3400,400]]);
 assert.equal(draws[2][1],1300);
});
test('layout collapse aborts before screenshot',async()=>{
 globalThis.OffscreenCanvas=class{getContext(){return {};}};
 let called=false;
 await assert.rejects(captureViewportImage({rect:{x:0,y:0,width:500,height:4000},tabId:1,check(){},command:async()=>{called=true;},pageCall:async()=>({x:0,y:0,width:1000,height:850,bottom:1000})}),/收起或高度变化/);
 assert.equal(called,false);
});

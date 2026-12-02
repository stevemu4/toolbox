import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMedia} from '../extension/media.js';
test('background and SVG assets are checked even with zero ordinary images',async()=>{
 const node=(attrs={},extra={})=>({getClientRects:()=>[{}],getAttribute:k=>attrs[k],...extra});
 const background=node({}, {background:'url("https://example.test/background.png")'});
 const svg=node({href:'https://example.test/broken.png'},{namespaceURI:'http://www.w3.org/2000/svg',localName:'image'});
 const root=node({}, {querySelectorAll:s=>s==='img'?[]:[background,svg]});
 globalThis.document={querySelector:()=>root};globalThis.getComputedStyle=(e,p)=>({backgroundImage:p?'none':e.background||'none'});
 globalThis.Image=class{set src(s){this.naturalWidth=500;queueMicrotask(()=>s.includes('broken')?this.onerror():this.onload());}};
 const info=await inspectMedia();assert.equal(info.total,0);assert.equal(info.backgroundCount,1);assert.equal(info.svgImageCount,1);assert.equal(info.decorativeTotal,2);assert.equal(info.decorativeMissing,1);
});

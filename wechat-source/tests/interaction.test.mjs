import test from 'node:test';
import assert from 'node:assert/strict';
import {createInteractionGate} from '../extension/interaction.js';
import {validate} from '../extension/protocol.js';
test('gate requires exact token, resolves only once',async()=>{
 const gate=createInteractionGate(),job={};let resolved=false;
 const p=gate.wait(job,'click required').then(()=>resolved=true);assert.equal(job.interaction.state,'waiting');assert.equal(resolved,false);
 assert.throws(()=>gate.resume('invalid'));assert.equal(resolved,false);
 const token=job.interaction.token;gate.resume(token);await p;assert(resolved);assert.throws(()=>gate.resume(token));
});
test('cancel rejects a pending wait and allows another article',async()=>{
 const gate=createInteractionGate(),job={};const p=gate.wait(job,'manual');const rejection=assert.rejects(p,/stopped/);gate.cancel(Error('stopped'));await rejection;
 const p2=gate.wait({},'next');gate.resume(gate.current().token);await p2;
});
test('interaction protocol validates mode and continuation token',()=>{
 const start={protocol:2,type:'start',requestId:'12345678-12345678',text:'https://mp.weixin.qq.com/s/a'};
 assert.equal(validate(start).options.interaction,'auto');assert.equal(validate({...start,options:{interaction:'review'}}).options.interaction,'review');
 assert.throws(()=>validate({protocol:2,type:'resume',batchId:'a'}));
 assert.throws(()=>validate({protocol:2,type:'retry',batchId:'a',requestId:start.requestId,interaction:'click-everything'}));
});

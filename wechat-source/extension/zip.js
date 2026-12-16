import {zip32Usage} from './core.js';
const table=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export function crc32(bytes){let n=0xffffffff;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
function header(size){const bytes=new Uint8Array(size);return {bytes,view:new DataView(bytes.buffer)};}
export async function makeZip(entries){
  if(entries.length>65535)throw Error('文件数量过多，请分批采集');
  const size=zip32Usage(entries.map(({filename,blob})=>({filename,bytes:blob.size})));
  if(size.tooLarge)throw Error('ZIP 超出 4 GB 或文件名过长。原始暂存仍保留，请新建更小的批次采集。');
  const parts=[],central=[];let offset=0,centralSize=0;const encoder=new TextEncoder();const seen=new Set();
  // PNG is already compressed. STORE keeps its original bytes and avoids recompressing large screenshots.
  for(const {filename,blob} of entries){
    if(!filename||filename.startsWith('/')||filename.includes('\\')||filename.split('/').some(p=>p==='..'||p==='.'||!p)||seen.has(filename))throw Error('ZIP 文件路径无效或重复');
    seen.add(filename);const name=encoder.encode(filename);
    if(name.length>65535||blob.size>0xffffffff||offset+blob.size+name.length+30>0xffffffff)throw Error('ZIP 超出 4 GB，请分批采集');
    const crc=crc32(new Uint8Array(await blob.arrayBuffer()));const local=header(30),v=local.view;
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,0x21,true);v.setUint32(14,crc,true);v.setUint32(18,blob.size,true);v.setUint32(22,blob.size,true);v.setUint16(26,name.length,true);
    parts.push(local.bytes,name,blob);
    const c=header(46),d=c.view;d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x800,true);d.setUint16(14,0x21,true);d.setUint32(16,crc,true);d.setUint32(20,blob.size,true);d.setUint32(24,blob.size,true);d.setUint16(28,name.length,true);d.setUint32(42,offset,true);
    central.push(c.bytes,name);centralSize+=46+name.length;offset+=30+name.length+blob.size;
  }
  if(offset+centralSize+22>0xffffffff)throw Error('ZIP 超出 4 GB，请分批采集');
  const end=header(22),e=end.view;e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
  return new Blob([...parts,...central,end.bytes],{type:'application/zip'});
}

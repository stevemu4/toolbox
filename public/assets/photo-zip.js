// STORE ZIP: preserve JPEG bytes without a compression dependency.
const table = new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;table[n]=c>>>0;}
export function crc32(bytes){let crc=0xffffffff;for(const byte of bytes)crc=table[(crc^byte)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
const MAX_ZIP_ENTRIES = 65535;
const MAX_ZIP_BYTES = 0xffffffff;
function validateEntryName(raw) {
  if (typeof raw !== 'string' || !raw || raw.startsWith('/') || raw.includes('\\') || /[\x00-\x1f]/.test(raw)) {
    throw new Error('ZIP 文件名无效。');
  }
  const segments = raw.split('/');
  if (segments.some(part => !part || part === '.' || part === '..')) {
    throw new Error('ZIP 文件名包含非法路径段。');
  }
  return raw;
}
export async function zipPhotos(files, signal){
  if (!Array.isArray(files) || files.length > MAX_ZIP_ENTRIES) throw new Error('ZIP 文件数量超出限制。');
  const local=[],central=[],seen=new Set();let offset=0,centralSize=0;
  for(const file of files){
    signal?.throwIfAborted();
    const safeName = validateEntryName(file.name);
    if (seen.has(safeName)) throw new Error('ZIP 中包含重复文件名。');
    seen.add(safeName);
    const name = new TextEncoder().encode(safeName);
    if (name.length > 0xffff) throw new Error('ZIP 文件名过长。');
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    signal?.throwIfAborted();
    if (bytes.length > MAX_ZIP_BYTES || offset + 30 + name.length + bytes.length > MAX_ZIP_BYTES) {
      throw new Error('ZIP 总大小超过 4 GB 限制。');
    }
    const crc = crc32(bytes);
    const head=new Uint8Array(30+name.length),v=new DataView(head.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,33,true);
    v.setUint32(14,crc,true);v.setUint32(18,bytes.length,true);v.setUint32(22,bytes.length,true);v.setUint16(26,name.length,true);head.set(name,30);
    local.push(head,file.blob);
    const record=new Uint8Array(46+name.length),r=new DataView(record.buffer);
    r.setUint32(0,0x02014b50,true);r.setUint16(4,20,true);r.setUint16(6,20,true);r.setUint16(8,0x800,true);r.setUint16(14,33,true);
    r.setUint32(16,crc,true);r.setUint32(20,bytes.length,true);r.setUint32(24,bytes.length,true);r.setUint16(28,name.length,true);r.setUint32(42,offset,true);record.set(name,46);
    central.push(record);centralSize+=record.length;offset+=head.length+bytes.length;
    // Yield between files so progress paint and user input remain responsive.
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  const end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
  return new Blob([...local,...central,end],{type:'application/zip'});
}

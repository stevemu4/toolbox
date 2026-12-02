// End-to-end acceptance: parse -> preview data -> pick photos -> download -> ZIP -> validate.
// Online (Sites, through the public API exactly like the page does):
//   node scripts/verify-e2e.mjs --base=https://instagram-photo-test-fiora.stevemu4.chatgpt.site
// Local egress (this machine, using lib/instagram.js directly, no server):
//   node scripts/verify-e2e.mjs --direct
// Options: --posts=<url,url>  --pick=1,7  --gap=30 (seconds between posts)
// Stops on the first 429 / stopBatch. Never loops retries.
import {writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {completeSample,validDownload} from '../lib/instagram-acceptance.js';
import {readBytes} from '../lib/instagram-io.js';
const run=promisify(execFile);
async function decodedImage(buf) {
  const dir=await mkdtemp(join(tmpdir(),'ig-verify-'));const path=join(dir,'photo.jpg');
  try {
    await writeFile(path,buf);
    if(process.platform==='darwin') {await run('/usr/bin/sips',['-s','format','png',path,'--out',join(dir,'decoded.png')],{timeout:15000});const {stdout}=await run('/usr/bin/sips',['-g','pixelWidth','-g','pixelHeight',join(dir,'decoded.png')],{timeout:15000});return /pixelWidth: [1-9]\d*/.test(stdout)&&/pixelHeight: [1-9]\d*/.test(stdout);}
    await run('python3',['-c','from PIL import Image; import sys; im=Image.open(sys.argv[1]); im.verify(); im=Image.open(sys.argv[1]); im.load(); assert im.width>0 and im.height>0',path],{timeout:15000});return true;
  }catch{return false;}finally{await rm(dir,{recursive:true,force:true});}
}
import {zipPhotos, crc32} from '../public/assets/photo-zip.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => {a=a.replace(/^--/,'');const i=a.indexOf('=');return i<0?[a,true]:[a.slice(0,i),a.slice(i+1)];}));
const base = typeof args.base === 'string' ? args.base.replace(/\/$/, '') : null;
const direct = !!args.direct;
if (!base && !direct) { console.error('Pass --base=<site origin> or --direct'); process.exit(2); }
const posts = (args.posts || 'https://www.instagram.com/p/DdWStczG5Vk/?img_index=1,https://www.instagram.com/p/DdtYCNskjZs/').split(',');
const pick = String(args.pick || '1,7').split(',').map(Number);
const gap = Number(args.gap ?? 30) * 1000;
const lib = direct ? await import('../lib/instagram.js') : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function parse(url) {
  const t0 = Date.now();
  if (direct) {
    try { const data = await lib.getPost(lib.shortcode(url)); return {status: 200, data, ms: Date.now() - t0}; }
    catch (e) { return {status: e.status || 0, data: {error: e.message, code: e.code, stopBatch: e.stopBatch, diagnostic: e.diagnostic}, ms: Date.now() - t0}; }
  }
  const r = await fetch(`${base}/api/instagram`, {signal:AbortSignal.timeout(45000),method: 'POST', headers: {'Content-Type': 'application/json', Origin: base}, body: JSON.stringify({url})});
  let data; try { data = await r.json(); } catch { data = {error: 'non-JSON response'}; }
  return {status: r.status, data, ms: Date.now() - t0};
}

async function download(photo) {
  const t0 = Date.now();
  const r = direct
    ? await fetch(photo.url, {headers: {'User-Agent': 'Mozilla/5.0'}, redirect: 'manual',signal:AbortSignal.timeout(30000)})
    : await fetch(`${base}/api/instagram?image=${encodeURIComponent(photo.url)}`,{signal:AbortSignal.timeout(30000)});
  const buf = await readBytes(r,24*1024*1024);
  return {decoded:await decodedImage(buf),status: r.status, type: (r.headers.get('content-type') || '').split(';')[0], bytes: buf.length, jpeg: buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff, buf, ms: Date.now() - t0};
}

// Independent reader: walks the central directory and recomputes every CRC.
function validateZip(bytes, expectedNames) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), end = bytes.length - 22;
  if (v.getUint32(end, true) !== 0x06054b50) return {ok: false, why: 'no end-of-central-directory'};
  const count = v.getUint16(end + 10, true); let p = v.getUint32(end + 16, true); const entries = [];
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) return {ok: false, why: `bad central header ${i}`};
    const crc = v.getUint32(p + 16, true), size = v.getUint32(p + 24, true), nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (v.getUint32(local, true) !== 0x04034b50) return {ok: false, why: `bad local header ${name}`};
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), data = bytes.subarray(start, start + size);
    entries.push({name, size, crcOk: crc32(data) === crc, jpeg: data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff});
    p += 46 + nameLen + extra + comment;
  }
  const ok = entries.length === expectedNames.length && entries.every((e, i) => e.name === expectedNames[i] && e.crcOk && e.jpeg && e.size > 0);
  return {ok, entries};
}

const report = {mode: direct ? `direct node-${process.version}` : base, startedAt: new Date().toISOString(), posts: []};
for (const [i, url] of posts.entries()) {
  if (i) await sleep(gap);
  const res = await parse(url);
  const entry = {url, status: res.status, ms: res.ms};
  if (res.status !== 200) {
    Object.assign(entry, {error: res.data.error, code: res.data.code, diagnostic: res.data.diagnostic});
    report.posts.push(entry);
    if (res.status === 429 || res.data.stopBatch) { report.stopped = 'upstream denied; not continuing'; break; }
    continue;
  }
  const d = res.data;
  Object.assign(entry, {author: d.author, source: d.source, photoCount: d.photos.length, indices: d.photos.map(p => p.index), declaredCount: d.declaredCount, complete: d.complete, sizes: d.photos.map(p => `${p.width}x${p.height}`)});
  entry.sampleComplete=completeSample(d);
  const chosen = pick.map(n => d.photos.find(p => p.index === n)).filter(Boolean);
  entry.downloads = []; const files = [];
  for (const photo of chosen) {
    const dl = await download(photo);
    entry.downloads.push({index: photo.index, status: dl.status, type: dl.type, bytes: dl.bytes, jpeg: dl.jpeg, decoded:dl.decoded, ms: dl.ms});
    if (validDownload(dl)) files.push({name: `${d.code}/${String(photo.index).padStart(2, '0')}.jpg`, blob: new Blob([dl.buf])});
  }
  if (files.length) {
    const zip = new Uint8Array(await (await zipPhotos(files)).arrayBuffer());
    const file = `e2e-${d.code}-${Date.now()}.zip`; await writeFile(file, zip);
    entry.zip = {file, bytes: zip.length, ...validateZip(zip, files.map(f => f.name))};
  }
  entry.pass = entry.sampleComplete && chosen.length === pick.length && entry.downloads.every(validDownload) && !!entry.zip?.ok;
  report.posts.push(entry);
}
report.finishedAt = new Date().toISOString();
report.pass = report.posts.length === posts.length && report.posts.every(p => p.pass);
console.log(JSON.stringify(report, null, 2));
console.error(`\n${report.pass ? 'PASS' : 'FAIL'} — also try: for f in e2e-*.zip; do unzip -t "$f"; done`);
process.exit(report.pass ? 0 : 1);

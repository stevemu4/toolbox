// Bound allocations before parsing untrusted upstream responses.
export async function readBytes(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
      if (size + bytes.byteLength > max) throw Object.assign(new Error('Response exceeds limit'), {name:'ResponseTooLarge'});
      chunks.push(bytes); size += bytes.byteLength;
    }
  } finally { await reader.cancel().catch(()=>{}); }
  const all = new Uint8Array(size); let at = 0;
  for (const bytes of chunks) { all.set(bytes, at); at += bytes.byteLength; }
  return all;
}
export async function readText(response, max = 6 * 1024 * 1024) { return new TextDecoder().decode(await readBytes(response, max)); }
export function cookieNames(headers) {
  let values = headers.getSetCookie?.() || [];
  if (!values.length && headers.getAll) { try { values = headers.getAll('Set-Cookie'); } catch {} }
  if (!values.length) values = [headers.get('set-cookie') || ''];
  return [...new Set(values.flatMap(v=>v.split(/,(?=\s*[\w-]+=)/)).map(v=>v.trim().split('=')[0]).filter(v=>/^[\w-]{1,64}$/.test(v)))].slice(0,30);
}

import { Buffer } from 'node:buffer';
export function publicOrigin(request) {
  // EdgeOne's Node adapter supplies the public hostname separately from its internal URL.
  const forwarded = request.headers.get('eo-pages-host');
  const ownHost = host => host === 'tools.auspex-ai.cn' || host === 'fiora-toolbox-nomuq780.edgeone.dev' || /^fiora-toolbox-dp[a-z0-9]+\.edgeone\.dev$/.test(host);
  if (forwarded) return ownHost(forwarded) ? `https://${forwarded}` : null;
  const url = new URL(request.url);
  return ownHost(url.hostname) || ['127.0.0.1', 'localhost'].includes(url.hostname) ? url.origin : null;
}

export async function boundedBody(request, limit = 8192) {
  if (Number(request.headers.get('content-length')) > limit) throw new Error('body');
  // EdgeOne parses JSON into request.body and retains the original bytes here.
  if (Buffer.isBuffer(request._rawBodyBuffer)) {
    if (request._rawBodyBuffer.length > limit) throw new Error('body');
    return JSON.parse(request._rawBodyBuffer.toString('utf8'));
  }
  const reader = request.body?.getReader?.();
  if (reader) {
    let size = 0, text = ''; const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength; if (size > limit) throw new Error('body');
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode());
    } finally { await reader.cancel().catch(() => {}); }
  }
  if (typeof request.text === 'function') {
    const text = await request.text();
    if (Buffer.byteLength(text, 'utf8') > limit) throw new Error('body');
    return JSON.parse(text);
  }
  if (request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
    const serialized = JSON.stringify(request.body);
    if (Buffer.byteLength(serialized, 'utf8') > limit) throw new Error('body');
    return JSON.parse(serialized);
  }
  throw new Error('body');
}

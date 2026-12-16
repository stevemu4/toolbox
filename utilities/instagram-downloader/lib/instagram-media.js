const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const MAX_IMAGE = 24 * 1024 * 1024;

export function shortcode(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 Instagram 帖子链接。'); }
  const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname) || url.username || url.password || url.port || !match) {
    throw new Error('只支持 instagram.com 的帖子链接，请勿粘贴账号主页或分享短链。');
  }
  return match[1];
}

export function imageURL(value) {
  const url = new URL(value);
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['.cdninstagram.com', '.fbcdn.net'].some(suffix => host.endsWith(suffix))) {
    throw new Error('照片地址无效，请重新解析帖子。');
  }
  return url.href;
}

export function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders}});
}

export async function proxyImage(request) {
  const params = new URL(request.url).searchParams;
  let remote;
  try { remote = imageURL(params.get('image') || ''); } catch { return json({error:'无效的照片地址。'},400); }
  const response = await fetch(remote, {headers:{'User-Agent':USER_AGENT},redirect:'manual',signal:AbortSignal.timeout(30000)});
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !['image/jpeg','image/png','image/webp','image/avif'].includes(type)) {
    if (response.body) await response.body.cancel();
    if ([404,410].includes(response.status)) {
      return json({error:'照片链接已失效，请重新读取帖子。',code:'IMAGE_EXPIRED'},410);
    }
    if ([401,403,429].includes(response.status)) {
      const header = response.headers.get('retry-after');
      const wait = Number(header) || (Date.parse(header) - Date.now()) / 1000;
      const retryAfter = Math.max(60, Math.ceil(wait || 0));
      return json({error:'图片服务暂停请求，请稍后再试。',code:'IMAGE_PAUSED',retryAfter},429,{'Retry-After':String(retryAfter)});
    }
    return json({error:'图片暂时无法下载，请稍后重试。',code:'IMAGE_FETCH_FAILED'},502);
  }
  if (Number(response.headers.get('content-length')) > MAX_IMAGE) { await response.body.cancel(); return json({error:'单张照片超过 24 MB。'},413); }
  const reader = response.body.getReader();
  let received = 0;
  const readable = new ReadableStream({
    async pull(controller) {
      try {
        const {done, value} = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        received += value.byteLength;
        if (received > MAX_IMAGE) {
          await reader.cancel().catch(() => {});
          controller.error(new Error('Photo too large'));
          return;
        }
        const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
        controller.enqueue(bytes);
      } catch (error) {
        await reader.cancel().catch(() => {});
        controller.error(error);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
    },
  });
  const headers = {'Content-Type':type, 'Cache-Control':'private, max-age=300', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin'};
  return new Response(readable,{headers});
}

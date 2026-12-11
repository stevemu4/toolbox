import { parseLinks } from '../wechat/core.js';

const form = document.getElementById('link-form');
const input = document.getElementById('quick-link');
const message = document.getElementById('link-message');

function destination(value) {
  const clean = value.trim();
  if (!/^https?:\/\//i.test(clean) || /[\s\\]/u.test(clean)) return;
  let url;
  try { url = new URL(clean); } catch { return; }
  if (url.username || url.password || url.port) return;
  let path, link;
  if (url.hostname === 'mp.weixin.qq.com') {
    [link] = parseLinks(clean);
    path = '/wechat/';
  } else if (['www.instagram.com', 'm.instagram.com', 'instagram.com'].includes(url.hostname)) {
    const post = /^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{1,64})\/?$/.exec(url.pathname);
    if (post) link = 'https://www.instagram.com/p/' + post[1] + '/';
    path = '/instagram/';
  }
  if (link) return path + '#' + new URLSearchParams({ url: link });
}

form.hidden = false;
form.addEventListener('submit', event => {
  event.preventDefault();
  const next = destination(input.value);
  if (next) {
    input.value = '';
    message.textContent = '';
    location.assign(next);
    return;
  }
  input.setAttribute('aria-invalid', 'true');
  message.textContent = '请粘贴一条完整的公众号文章或 Instagram 帖子链接。多个链接可在工具内批量添加。';
  input.focus();
});
input.addEventListener('input', () => {
  input.removeAttribute('aria-invalid');
  const next = destination(input.value);
  const label = next && (next.startsWith('/wechat/') ? '公众号文章' : 'Instagram 帖子');
  message.textContent = label ? '已识别为' + label : '';
});

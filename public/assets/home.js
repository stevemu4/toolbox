import { parseLinks } from '../wechat/core.js';
import { canonicalPost } from './instagram-links.js';

const form = document.getElementById('link-form');
const input = document.getElementById('quick-link');
const message = document.getElementById('link-message');
const copy = document.getElementById('copy-link');
if (!form || !(input instanceof HTMLInputElement) || !message || !copy) {
  throw new Error('链接输入控件不完整，请刷新页面。');
}
const invalid = '请粘贴一条完整的公众号文章或 Instagram 帖子链接。多个链接可在工具内批量添加。';
const desktopHint = '归档需要电脑上的 Chrome 扩展。';

/** @param {string} value */
function identify(value) {
  const clean = value.trim();
  if (!/^https?:\/\//i.test(clean) || /[\s\\]/u.test(clean) ||
      (clean.match(/https?:\/\//gi) || []).length > 1) return { error: invalid };
  let url;
  try { url = new URL(clean); } catch { return { error: invalid }; }
  if (url.hostname === 'mp.weixin.qq.com') {
    if (url.username || url.password || url.port) return { error: invalid };
    const [link] = parseLinks(clean);
    return link ? { path: '/wechat/', link } : { error: invalid };
  }
  try {
    return { path: '/instagram/', link: canonicalPost(clean) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : invalid };
  }
}

let revision = 0;
form.hidden = false;
form.addEventListener('submit', event => {
  event.preventDefault();
  revision++;
  const result = identify(input.value);
  if (!result.link || !result.path) {
    input.setAttribute('aria-invalid', 'true');
    message.textContent = result.error || invalid;
    copy.hidden = true;
    input.focus();
    return;
  }
  input.value = '';
  message.textContent = '';
  copy.hidden = true;
  location.assign(result.path + '#' + new URLSearchParams({ url: result.link }));
});

input.addEventListener('input', () => {
  revision++;
  input.removeAttribute('aria-invalid');
  const result = identify(input.value);
  copy.hidden = result.path !== '/wechat/';
  if (result.error) {
    message.textContent = '';
  } else {
    message.textContent = result.path === '/wechat/'
      ? '已识别公众号文章。' + desktopHint
      : '已识别 Instagram 帖子。打开后可继续添加链接。';
  }
});

copy.addEventListener('click', async () => {
  const result = identify(input.value);
  if (result.path !== '/wechat/') return;
  const current = ++revision;
  try {
    await navigator.clipboard.writeText(result.link);
    if (revision === current) message.textContent = '已复制文章链接。' + desktopHint;
  } catch {
    if (revision !== current) return;
    input.focus();
    input.select();
    message.textContent = '无法自动复制，请手动复制选中的链接。' + desktopHint;
  }
});

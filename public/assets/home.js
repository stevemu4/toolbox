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

// A text input otherwise strips line breaks and joins separate pasted URLs.
input.addEventListener('paste',event=>{
  const raw=event.clipboardData?.getData('text/plain') || '';
  if (!/[\r\n]/.test(raw) || !raw.trim().includes('http'))return;
  event.preventDefault();
  const normalized=raw.trim().replace(/\s+/g,' ');
  if(normalized.length+input.value.length-(input.selectionEnd||0)+(input.selectionStart||0)>input.maxLength){
    message.textContent='链接过长，请在「我的批次」中分批粘贴。';
    return;
  }
  input.setRangeText(normalized,input.selectionStart||0,input.selectionEnd||0,'end');
  input.dispatchEvent(new Event('input'));
});
/** @param {string} raw */
function group(raw) {
  const links=raw.trim().split(/\s+/);
  if(links.length<2)return null;
  const items=links.map(identify);
  if(items.some(item=>!item.link))return null;
  return [...new Set(items.map(item=>item.link))].join('\n');
}
let revision = 0;
form.hidden = false;
form.addEventListener('submit', event => {
  event.preventDefault();
  revision++;
  const list=group(input.value);
  if(list){
    try{
      sessionStorage.setItem('toolbox-import',list);
      location.assign('/batches/#import');
    }catch{message.textContent='无法在此浏览器中交接，请打开「我的批次」手动粘贴。';}
    return;
  }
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
  if(group(input.value)){
    copy.hidden=true;
    message.textContent='已识别多条链接。打开后可按平台分组，确认后再保存。';
    return;
  }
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

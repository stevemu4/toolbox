import { parseLinks } from '../wechat/core.js';
import { canonicalPost } from './instagram-links.js';

const form = document.getElementById('link-form');
const input = document.getElementById('quick-link');
const message = document.getElementById('link-message');
const action=document.getElementById('open-link');
const copy = document.getElementById('copy-link');
if (!form || !(input instanceof HTMLInputElement) || !message || !action || !copy) {
  throw new Error('链接输入控件不完整，请刷新页面。');
}
const invalid = '请粘贴完整的公众号文章或 Instagram 帖子链接。';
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
/** Recognise the same text on paste, on edit and on submit. Don't silently drop a bad URL.
 * @param {string} raw */
function collect(raw){
  const found=raw.match(/https?:\/\/[^\s<>\[\]()，。；！？、：”’」』》]+/gi)||[];
  if(!found.length || found.length!==(raw.match(/https?:\/\//gi)||[]).length)return {error:invalid};
  const items=found.map(identify);
  const bad=items.findIndex(i=>!i.link);
  if(bad!==-1)return {error:(found.length>1?'第 '+(bad+1)+' 条无法识别。':'')+items[bad].error};
  const posts=new Set(items.filter(t=>t.path==='/instagram/').map(t=>t.link));
  const articles=new Set(items.filter(t=>t.path==='/wechat/').map(t=>t.link));
  if(posts.size>10||articles.size>100)return {error:'一次最多 10 个帖子和 100 篇文章，请分批粘贴。'};
  const links=[...new Set(items.map(t=>t.link))];
  const total=[posts.size?posts.size+' 个帖子':'',articles.size?articles.size+' 篇文章':''].filter(Boolean).join('、');
  const hint=total+(links.length<found.length?'，已合并重复链接':'')+'。';
  return {links,path:items[0].path,hint};
}
let revision=0;
form.hidden=false;
form.addEventListener('submit',event=>{
  event.preventDefault();
  revision++;
  const result=collect(input.value);
  if(!result.links||!result.path){
    input.setAttribute('aria-invalid','true');
    message.textContent=result.error||invalid;
    copy.hidden=true;input.focus();return;
  }
  if(result.links.length>1){
    try{
      sessionStorage.setItem('toolbox-import',result.links.join('\n'));
      location.assign('/batches/#import');
    }catch{message.textContent='无法传递链接，请打开「我的批次」手动粘贴。';}
    return;
  }
  const link=result.links[0];
  if(link)location.assign(result.path+'#'+new URLSearchParams({url:link}));
});
function refreshLink(){
  if(!input||!message||!copy||!action||!(input instanceof HTMLInputElement))return;
  revision++;
  input.removeAttribute('aria-invalid');
  const result=collect(input.value);
  const batch=result.links&&result.links.length>1;
  const article=result.path==='/wechat/';
  action.textContent=!result.links?'继续':batch?'整理批次':article?'整理文章':'挑选照片';
  copy.hidden=!!batch||!article;
  message.textContent=result.links?result.hint+(batch?'确认后再保存到本机。':article?desktopHint:'点击读取前，链接只留在浏览器。'):'';
}
input.addEventListener('input',refreshLink);
window.addEventListener('pageshow',refreshLink);
copy.addEventListener('click', async () => {
  const result = collect(input.value);
  if (result.path !== '/wechat/'||!result.links?.[0]) return;
  const current = ++revision;
  try {
    await navigator.clipboard.writeText(result.links[0]);
    if (revision === current) message.textContent = '已复制文章链接。' + desktopHint;
  } catch {
    if (revision !== current) return;
    input.focus();
    input.select();
    message.textContent = '无法自动复制，请手动复制选中的链接。' + desktopHint;
  }
});

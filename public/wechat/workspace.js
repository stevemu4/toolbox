import {parseLinks} from './core.js';

export function inspectDraft(text) {
  const links = parseLinks(text);
  let error = '';
  if (text.length > 100000) error = '输入超过 10 万字符，请拆分为多个批次。';
  else if (links.length > 100) error = '每批最多 100 篇，请拆分后再开始。';
  else if (text.trim() && !links.length) error = '未识别到公众号文章，请粘贴 mp.weixin.qq.com 的文章链接。';
  return {links, error};
}

export function readHandoff(location, history) {
  const url = new URL(location.href);
  const fields = new URLSearchParams(url.hash.slice(1));
  if (!fields.has('url')) return '';
  const raw = fields.get('url');
  fields.delete('url');
  url.hash = fields.toString();
  history.replaceState(history.state, '', url.href);
  try {
    const article = new URL(raw);
    if (!['http:', 'https:'].includes(article.protocol) || article.hostname !== 'mp.weixin.qq.com' ||
        article.username || article.password || article.port ||
        !(article.pathname === '/s' || /^\/s\/[A-Za-z0-9_-]+$/.test(article.pathname))) return '';
    // A single canonical URL is accepted. Text containing another URL must not become a handoff.
    return parseLinks(article.href)[0] || '';
  } catch {
    return '';
  }
}

export function draftStorage(getStorage) {
  const memory = new Map();
  return {
    get(key) {
      if (memory.has(key)) return memory.get(key);
      try { return getStorage().getItem('wechat-archive:' + key); } catch { return null; }
    },
    current(key) {
      try { return getStorage().getItem('wechat-archive:' + key); }
      catch { return memory.get(key) ?? null; }
    },
    set(key, value) {
      memory.set(key, value);
      try { getStorage().setItem('wechat-archive:' + key, value); } catch { /* Session remains usable. */ }
    },
    remove(key) {
      memory.set(key, null);
      try { getStorage().removeItem('wechat-archive:' + key); } catch { /* Session remains usable. */ }
    }
  };
}

export const needsRetry = job => ['failed', 'stopped'].includes(job.status);
export const needsAttention = job => ['waiting', 'warning'].includes(job.status) || needsRetry(job);

export function mergeDrafts(left, right) {
  const lines = [left,right].flatMap(text=>text.split(/\r?\n/)).filter(line=>line.trim());
  return [...new Set(lines)].join('\n');
}

/** @param {string} value */
export function canonicalPost(value) {
  const message = '请使用完整的 Instagram 帖子链接，暂不支持主页或分享短链。';
  if (typeof value !== 'string' || /[\s\\]/u.test(value) || !/^https:\/\//i.test(value)) {
    throw new Error('请使用完整的 HTTPS 帖子链接。');
  }
  // Trailing punctuation is common in copied captions and is never part of a shortcode.
  value = value.replace(/[.,;，。；！？、：”’」』》）】)\]]+$/u, '');
  let url;
  try { url = new URL(value); } catch { throw new Error(message); }
  const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (!match || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname)) {
    throw new Error(message);
  }
  return `https://www.instagram.com/p/${match[1]}/`;
}

/** @param {string} text */
export function extract(text) {
  const found = text.match(/https?:\/\/[^\s<>\[\]()，。；！？、：”’」』》]+/gi) || [];
  if (!found.length) throw new Error('请先粘贴完整的 Instagram 帖子链接。');
  const unique = [...new Set(found.map(raw => canonicalPost(raw)))];
  if (unique.length > 10) throw new Error('一次最多处理 10 个帖子，请分批粘贴。');
  return unique;
}

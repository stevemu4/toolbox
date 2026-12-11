// Users choose when to send a link to the independently hosted photo tool.
const params = new URLSearchParams(location.hash.slice(1));
if (params.has('url')) {
  const value = params.get('url');
  params.delete('url');
  const rest = params.toString();
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? '#' + rest : ''));
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
    if (!match || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !['instagram.com', 'm.instagram.com', 'www.instagram.com'].includes(url.hostname)) throw new Error();
    const target = new URL(document.getElementById('open-tool').href);
    target.hash = new URLSearchParams({url: `https://www.instagram.com/p/${match[1]}/`}).toString();
    document.getElementById('open-tool').href = target.href;
    document.getElementById('handoff-status').textContent = '帖子已就绪，打开下载器后会自动填入输入框。';
  } catch {
    document.getElementById('handoff-status').textContent = '链接格式无效，可打开下载器后重新粘贴。';
  }
}

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const login = $('login-form').querySelector('button');
  const metrics = ['visitors', 'pageviews', 'starts', 'completed'];
  const photos = ['parseStarted', 'parseSucceeded', 'downloadReady', 'photosReady'];
  const dailyFields = ['visitors', 'pageviews', 'starts', 'completed', 'failed', 'cancelled'];
  const photoFields = ['parseStarted', 'parseSucceeded', 'parseFailed', 'parseCancelled', 'downloadStarted', 'downloadReady', 'photosReady', 'downloadFailed', 'downloadCancelled'];
  const titles = { '/': '首页', '/network/': '网络测速', '/instagram/': 'Instagram 下载', '/wechat/': '公众号推文存档' };
  let report = null;
  let token = '';
  let request;
  try { token = sessionStorage.getItem('toolbox-stats-token') || ''; } catch {}

  function status(text, error = false) {
    $('status').textContent = text;
    $('status').classList.toggle('error', error);
  }
  function rows(id, values) {
    const fragment = document.createDocumentFragment();
    for (const cells of values) {
      const row = document.createElement('tr');
      for (const value of cells) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      fragment.append(row);
    }
    $(id).replaceChildren(fragment);
  }
  function showReport(data) {
    report = data;
    const ig = data.instagram || {};
    const days = [...data.daily].reverse();
    for (const key of metrics) $(key).textContent = data.totals[key].toLocaleString('zh-CN');
    for (const key of photos) $('ig-' + key).textContent = (ig[key] || 0).toLocaleString('zh-CN');
    $('outcomes').textContent = `测速失败 ${data.totals.failed} 次 · 取消 ${data.totals.cancelled} 次`;
    $('instagram-outcomes').textContent = `解析失败 ${ig.parseFailed || 0} 次 · 解析取消 ${ig.parseCancelled || 0} 次 · 找到照片 ${ig.photosFound || 0} 张 · 下载开始 ${ig.downloadStarted || 0} 次 · 下载失败 ${ig.downloadFailed || 0} 次 · 下载取消 ${ig.downloadCancelled || 0} 次`;
    rows('daily', days.map(day => [day.date, ...dailyFields.map(key => day[key])]));
    rows('instagram-daily', days.map(day => [day.date, ...photoFields.map(key => day.instagram?.[key] || 0)]));
    rows('pages', data.pages.length ? data.pages.map(p => [titles[p.path] || p.path, p.pageviews, p.visitors]) : [['暂无页面访问', '—', '—']]);
    const updated = new Date(data.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    const rangeText = data.daily.length ? `${data.daily[0].date} 至 ${data.daily.at(-1).date} · ` : '';
    $('updated').textContent = `${rangeText}更新于 ${updated}（北京时间）`;
    $('password').value = '';
    $('login-panel').hidden = true;
    $('dashboard').hidden = false;
  }
  function controls(loading) {
    $('refresh').disabled = loading;
    $('export').disabled = loading || !report;
    login.disabled = loading;
  }
  function logout(message = '已退出。', error = false) {
    request?.abort();
    request = undefined;
    token = '';
    report = null;
    try { sessionStorage.removeItem('toolbox-stats-token'); } catch {}
    for (const key of metrics) $(key).textContent = '—';
    for (const key of photos) $('ig-' + key).textContent = '—';
    for (const id of ['daily', 'pages', 'instagram-daily', 'outcomes', 'instagram-outcomes', 'updated']) $(id).replaceChildren();
    $('dashboard').hidden = true;
    $('login-panel').hidden = false;
    $('password').value = '';
    $('password').focus();
    controls(false);
    status(message, error);
  }
  async function load() {
    request?.abort();
    const current = new AbortController();
    request = current;
    const timeout = setTimeout(() => current.abort(), 20000);
    controls(true);
    status('正在读取统计…');
    try {
      const res = await fetch('/api/analytics/report?days=' + $('days').value, {
        headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: current.signal,
      });
      if (current !== request) return;
      if (res.status === 401) return logout('查看密码不正确，请重新输入。', true);
      if (res.status === 429) {
        status('密码尝试次数过多，请稍后再试。', true);
        return;
      }
      if (!res.ok) throw Error();
      const data = await res.json();
      if (current !== request) return;
      showReport(data);
      try { sessionStorage.setItem('toolbox-stats-token', token); } catch {}
      status(data.partial ? '部分统计缺失或超过查询上限。导出文件会标记为部分数据。' : data.totals.pageviews ? '统计已更新。' : '此时间段暂无页面访问。', data.partial);
    } catch {
      if (current !== request) return;
      const cause = current.signal.aborted ? '读取超时' : '暂时无法读取统计';
      if (report) $('days').value = String(report.days);
      status(cause + (report ? '，仍显示上次成功读取的数据。可以点击刷新重试。' : '，请稍后重试。'), true);
    } finally {
      clearTimeout(timeout);
      if (current === request) {
        request = undefined;
        controls(false);
      }
    }
  }
  function download() {
    if (!report || !report.daily?.length) return;
    const headers = ['日期（北京时间）', '独立访客', '页面浏览', '测速开始', '测速完成', '测速失败', '测速取消', '解析开始', '解析成功', '解析失败', '解析取消', '下载开始', '已生成下载', '准备照片数', '下载失败', '下载取消', '找到照片数', '数据完整性'];
    const values = report.daily.map(day => [
      day.date, ...dailyFields.map(key => day[key]), ...photoFields.map(key => day.instagram?.[key] || 0),
      day.instagram?.photosFound || 0, report.partial ? '部分数据' : '完整',
    ]);
    const csv = [headers, ...values].map(line => line.join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = `轻工具-每日统计-${report.daily[0].date}-${report.daily.at(-1).date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
  $('login-form').addEventListener('submit', event => {
    event.preventDefault();
    token = $('password').value;
    if (!token) {
      status('请输入查看密码。', true);
      $('password').focus();
      return;
    }
    load();
  });
  $('refresh').addEventListener('click', load);
  $('days').addEventListener('change', load);
  $('logout').addEventListener('click', () => logout());
  $('export').addEventListener('click', download);
  if (token) load();
})();

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let token = '', sequence = 0;
  try { token = sessionStorage.getItem('toolbox-stats-token') || ''; } catch {}
  function status(text, error = false) { $('status').textContent = text; $('status').className = error ? 'error' : ''; }
  function clearData() {
    for (const name of ['visitors','pageviews','starts','completed']) $(name).textContent = '—';
    $('daily').replaceChildren(); $('pages').replaceChildren(); $('outcomes').textContent = ''; $('updated').textContent = '';
    for (const name of ['parseStarted','parseSucceeded','downloadReady','photosReady']) $('ig-'+name).textContent = '—';
    $('instagram-daily').replaceChildren(); $('instagram-outcomes').textContent = '';
  }
  function row(parent, values) { const tr = document.createElement('tr'); for (const value of values) { const td = document.createElement('td'); td.textContent = String(value); tr.append(td); } parent.append(tr); }
  function logout() { sequence++; token = ''; try { sessionStorage.removeItem('toolbox-stats-token'); } catch {} $('password').value = ''; $('dashboard').hidden = true; $('login-panel').hidden = false; clearData(); status('已退出。'); }
  async function load() {
    const current = ++sequence;
    $('refresh').disabled = true; $('login-form').querySelector('button').disabled = true; clearData(); status('正在读取统计…');
    try {
      const res = await fetch('/api/analytics/report?days=' + $('days').value, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: AbortSignal.timeout(20000) });
      const data = await res.json(); if (current !== sequence) return;
      if (!res.ok) { if (res.status === 401) logout(); throw Error(data.error || '读取失败'); }
      try { sessionStorage.setItem('toolbox-stats-token', token); } catch {}
      $('password').value = ''; $('login-panel').hidden = true; $('dashboard').hidden = false;
      for (const name of ['visitors','pageviews','starts','completed']) $(name).textContent = data.totals[name].toLocaleString('zh-CN');
      $('outcomes').textContent = `测速失败 ${data.totals.failed} 次 · 取消 ${data.totals.cancelled} 次`;
      const ig = data.instagram || {};
      for (const name of ['parseStarted','parseSucceeded','downloadReady','photosReady']) $('ig-'+name).textContent = (ig[name] || 0).toLocaleString('zh-CN');
      $('instagram-outcomes').textContent = `解析失败 ${ig.parseFailed || 0} 次 · 解析取消 ${ig.parseCancelled || 0} 次 · 找到照片 ${ig.photosFound || 0} 张 · 下载开始 ${ig.downloadStarted || 0} 次 · 下载失败 ${ig.downloadFailed || 0} 次 · 下载取消 ${ig.downloadCancelled || 0} 次`;
      for (const r of [...data.daily].reverse()) { const i = r.instagram || {}; row($('instagram-daily'), [r.date,i.parseStarted||0,i.parseSucceeded||0,i.parseFailed||0,i.parseCancelled||0,i.downloadStarted||0,i.downloadReady||0,i.photosReady||0,i.downloadFailed||0,i.downloadCancelled||0]); }
      for (const r of [...data.daily].reverse()) row($('daily'), [r.date,r.visitors,r.pageviews,r.starts,r.completed,r.failed,r.cancelled]);
      for (const p of data.pages) row($('pages'), [({ '/':'首页','/network/':'网络测速','/instagram/':'Instagram 下载','/wechat/':'公众号推文存档' })[p.path] || p.path,p.pageviews,p.visitors]);
      if (!data.pages.length) row($('pages'), ['暂时没有访问记录','—','—']);
      $('updated').textContent = '更新于 ' + new Date(data.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + ' · 北京时间';
      status(data.partial ? '部分数据超过查询上限或暂时无法读取，以下数字不能作为完整总量。' : data.totals.pageviews ? '统计已更新。' : '目前还没有访问记录。上线后有访客打开页面，数据会出现在这里。', data.partial);
    } catch (error) { if (current === sequence || !token) status(error.message === 'The operation was aborted due to timeout' ? '读取超时，请重试。' : error.message, true); }
    finally { $('refresh').disabled = false; $('login-form').querySelector('button').disabled = false; }
  }
  $('login-form').addEventListener('submit', e => { e.preventDefault(); token = $('password').value.trim(); if (token) load(); });
  $('refresh').addEventListener('click', load); $('days').addEventListener('change', load); $('logout').addEventListener('click', logout);
  if (token) load();
})();

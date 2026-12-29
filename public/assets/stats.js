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
  function complete(scope, field, fallbackPartial) {
    // Older reports have no field coverage. When partial, their gaps are unknown.
    if (!scope.coverage) return !fallbackPartial;
    const c = scope.coverage;
    if (!c.events.complete) return false;
    return !field || !c[field] || c[field].read === c[field].expected;
  }
  function display(scope, field, fallbackPartial, group = scope) {
    if (!complete(scope, field, fallbackPartial)) return '未知';
    const count = group?.[field];
    return Number.isSafeInteger(count) && count >= 0 ? String(count) : '未知';
  }
  function ratio(scope, key) {
    const field = scope.coverage?.[key];
    if (!field || !scope.coverage.events.complete || !Number.isSafeInteger(field.read) || !Number.isSafeInteger(field.expected)) return '未知';
    return field.expected ? `${field.read} / ${field.expected} 条` : '无须读取';
  }
  function missing(scope, fallbackPartial) {
    if (!complete(scope, null, fallbackPartial)) return '所有字段未完整覆盖';
    return [['photosReady', '准备照片数'], ['photosFound', '找到照片数']]
      .filter(([key]) => !complete(scope, key, fallbackPartial)).map(([, title]) => title).join('、');
  }
  function showReport(data) {
    const days = [...data.daily].reverse();
    const ig = key => display(data, key, data.partial, data.instagram);
    const total = key => display(data, key, data.partial, data.totals);
    for (const key of metrics) $(key).textContent = total(key);
    for (const key of photos) $('ig-' + key).textContent = ig(key);
    $('outcomes').textContent = `测速失败 ${total('failed')} 次 · 取消 ${total('cancelled')} 次`;
    $('instagram-outcomes').textContent = `解析失败 ${ig('parseFailed')} 次 · 解析取消 ${ig('parseCancelled')} 次 · 找到照片 ${ig('photosFound')} 张 · 下载开始 ${ig('downloadStarted')} 次 · 下载失败 ${ig('downloadFailed')} 次 · 下载取消 ${ig('downloadCancelled')} 次`;
    $('coverage').textContent = data.coverage
      ? `解析明细覆盖 ${ratio(data, 'photosFound')} · 下载明细覆盖 ${ratio(data, 'photosReady')}。覆盖不足的数字显示为“未知”。`
      : '';
    rows('daily', days.map(day => [day.date, ...dailyFields.map(key => display(day, key, data.partial))]));
    rows('instagram-daily', days.map(day => [day.date, ...[...photoFields, 'photosFound'].map(key => display(day, key, data.partial, day.instagram)),
      ratio(day, 'photosFound'), ratio(day, 'photosReady')]));
    rows('pages', !complete(data, null, data.partial) ? [['页面数据未完整覆盖', '未知', '未知']]
      : data.pages.length ? data.pages.map(p => [titles[p.path] || p.path, p.pageviews, p.visitors]) : [['暂无页面访问', '—', '—']]);
    report = data;
    $('days').value = String(data.days);
    const updated = new Date(data.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    const rangeText = data.daily.length ? `${data.daily[0].date} 至 ${data.daily.at(-1).date} · ` : '';
    $('updated').textContent = `${rangeText}更新于 ${updated}（北京时间）`;
    $('password').value = '';
    $('login-panel').hidden = true;
    $('dashboard').hidden = false;
  }
  function controls(loading) {
    $('refresh').textContent=loading?'停止刷新':'刷新';
    $('export-note').textContent='';
    login.textContent=loading?'正在读取…':'查看数据';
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
    for (const id of ['daily', 'pages', 'instagram-daily', 'outcomes', 'instagram-outcomes', 'updated', 'coverage']) $(id).replaceChildren();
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
    const days = Number($('days').value);
    controls(true);
    status('正在读取统计…');
    try {
      const res = await fetch('/api/analytics/report?days=' + days, {
        headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: current.signal,
      });
      if (current !== request) return;
      if (res.status === 401) return logout('查看密码不正确，请重新输入。', true);
      if (res.status === 429) throw Error(res.headers?.get('content-type')?.includes('text/html') ? 'provider' : 'limited');
      if (!res.ok) throw Error();
      const data = await res.json();
      if (current !== request) return;
      if (data.days !== days || data.daily?.length !== days || !Array.isArray(data.pages) ||
          !data.totals || !data.daily.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d.date))) throw Error('range');
      showReport(data);
      try { sessionStorage.setItem('toolbox-stats-token', token); } catch {}
      status(data.partial ? '部分统计缺失或超过查询上限。导出文件会标记为部分数据。' : data.totals.pageviews ? '统计已更新。' : '此时间段暂无页面访问。', data.partial);
    } catch (error) {
      if (current !== request) return;
      const cause = current.signal.aborted ? '读取超时' :
        error.message === 'provider' ? '统计服务暂受平台额度限制' :
        error.message === 'limited' ? '密码尝试次数过多' : '暂时无法读取统计';
      if (report) $('days').value = String(report.days);
      const previous = report ? ` 仍显示并导出 ${report.daily[0].date} 至 ${report.daily.at(-1).date} 的上次结果${report.partial ? '（部分数据）' : ''}。` : '';
      status(cause + '，请稍后重试。' + previous, true);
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
    const headers = ['日期（北京时间）', '独立访客', '页面浏览', '测速开始', '测速完成', '测速失败', '测速取消', '解析开始', '解析成功', '解析失败', '解析取消', '下载开始', '已生成下载', '准备照片数', '下载失败', '下载取消', '找到照片数', '数据完整性', '当日未完整覆盖字段', '解析明细覆盖', '下载明细覆盖'];
    const values = report.daily.map(day => [
      day.date, ...dailyFields.map(key => display(day, key, report.partial)),
      ...[...photoFields, 'photosFound'].map(key => display(day, key, report.partial, day.instagram)),
      report.partial ? '部分数据' : '完整', missing(day, report.partial),
      ratio(day, 'photosFound'), ratio(day, 'photosReady'),
    ]);
    const csv = [headers, ...values].map(line => line.join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = `轻工具-每日统计-${report.daily[0].date}-${report.daily.at(-1).date}.csv`;
    link.click();
    $('export-note').textContent='已发起 CSV 下载，请在浏览器中确认保存。';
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
  $('refresh').addEventListener('click', () => {
    if(!request)return load();
    request.abort();
    request=undefined;
    controls(false);
    if(report)$('days').value=String(report.days);
    status('已停止刷新。仍显示上次结果'+(report?.partial?'，部分数据缺失。':'。'),!!report?.partial);
  });
  $('days').addEventListener('change', load);
  $('logout').addEventListener('click', () => logout());
  $('export').addEventListener('click', download);
  if (token) load();
})();

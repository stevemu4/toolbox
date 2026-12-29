import {zip32Usage} from './core.js?v=5';
import {EXTENSION_ID} from './config.js';
import {draftStorage, inspectDraft, mergeDrafts, needsAttention, needsRetry, readHandoff} from './workspace.js?v=5';

const byId = id => document.getElementById(id);
const storage = draftStorage(() => window.localStorage);
const dateFormat = new Intl.DateTimeFormat('zh-CN', {dateStyle: 'short', timeStyle: 'short'});
const draftInput = byId('links');
draftInput.value = storage.get('links') || '';
byId('interaction').value = storage.get('interaction') === 'review' ? 'review' : 'auto';
byId('pace').value = storage.get('pace') === '900' ? '900' : '450';
byId('segments').checked = storage.get('segments') !== 'false';

let handoff = readHandoff(location, history);
if (handoff && !draftInput.value.trim()) {
  draftInput.value = handoff;
  storage.set('links', handoff);
  handoff = '';
}
let lastDraft = draftInput.value;
function compareDraft() {
  const remote = storage.current('links') || '';
  const conflict = remote !== lastDraft && remote !== draftInput.value;
  byId('draft-conflict').hidden = !conflict;
  return conflict;
}
window.addEventListener('storage', event=>{
  if (event.key === 'wechat-archive:links' || event.key === null) compareDraft();
});
let draft = inspectDraft(draftInput.value);
if (draft.links.includes(handoff)) handoff = '';
let batches = [];
let selected = storage.get('selected') || '';
let activeId = null;
let connection = 'checking';
let version = '';
let legacy = false;
let connectionError = '';
let busy = false;
let refreshing;
let previousBatchView = '';
let previousOptions = '';
const selectedBatch = () => batches.find(batch => batch.id === selected);

function node(tag, content, className) {
  const element = document.createElement(tag);
  element.textContent = content;
  if (className) element.className = className;
  return element;
}

function request(type, data = {}) {
  return new Promise((resolve, reject) => {
    if (!globalThis.chrome?.runtime?.sendMessage) {
      reject(Error('请在电脑上使用安装了扩展的 Chrome。也可以先复制链接，在电脑上继续。'));
      return;
    }
    const timer = setTimeout(() => reject(Error('扩展连接超时。请重新检测批次进度后再试。')), 20000);
    try {
      chrome.runtime.sendMessage(EXTENSION_ID, {protocol: 2, type, ...data}, response => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) reject(Error('请确认扩展已启用，并使用安装扩展的 Chrome 个人资料。'));
        else if (!response?.ok) reject(Error(response?.error || '扩展未返回结果，请重新检测。'));
        else resolve(response);
      });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

function updateControls() {
  const connected = connection === 'connected';
  const batch = selectedBatch();
  byId('connection').textContent = connected ? '扩展 ' + version + ' 已连接' :
    connection === 'checking' ? '正在检测扩展…' : '扩展未连接';
  byId('connection').dataset.state = connection;
  const phone=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  const transfer=phone&&!connected&&!batches.length;
  byId('connection').hidden=transfer;
  byId('install').querySelector('a').hidden=transfer;
  byId('install').classList.toggle('transfer',transfer);
  byId('copy-links').className=transfer?'primary':'text';
  byId('setup').querySelector('summary').textContent=transfer?'如何在电脑上存档？':'扩展安装与使用说明';
  byId('workspace').dataset.empty=String(!batches.length&&!batch);
  byId('install').hidden = connection==='checking' || (connected && !legacy);
  byId('install-title').textContent=legacy?'扩展需要更新':phone?'在手机上整理，去电脑存档':'存档需要电脑上的 Chrome 扩展';
  byId('create-title').textContent=connected&&!legacy?'新建存档':'整理文章链接';
  byId('copy-links').hidden=!draft.links.length;
  byId('archive-settings').hidden=!connected||legacy||(!draft.links.length&&!batch);
  byId('start').hidden=!connected||legacy||!draft.links.length||!!activeId;
  byId('start-help').hidden=!connected||legacy||!draft.links.length;
  byId('downloads').hidden=!connected;
  byId('start').textContent=busy?'正在处理…':'开始存档';
  byId('reconnect').textContent=refreshing?'正在检测…':'重新检测连接';
  byId('connection-help').textContent = phone&&!legacy?'粘贴后复制有效链接，发到装有扩展的电脑。草稿只保存在当前浏览器。':connectionError || '安装扩展后回到这里，点击重新检测。';
  byId('reconnect').disabled = !!refreshing || busy;
  byId('count').textContent = draft.links.length?'已识别 ' + draft.links.length + ' 篇':'';
  byId('input-help').textContent = draft.error || (draft.links.length > 1 ?
    '每批 ZIP 须小于 4 GiB。长图较多时建议分批，或在设置中关闭额外分段图。' :
    '支持混合文字，自动识别并去重。');
  draftInput.setAttribute('aria-invalid', String(Boolean(draft.error)));
  byId('copy-links').disabled = !draft.links.length;
  byId('append-handoff').hidden = !handoff;
  byId('start').disabled = legacy || !connected || busy || !!activeId || !!draft.error || !draft.links.length;
  byId('start-help').textContent = legacy ? '升级扩展并重新检测后可开始新批次。' : !connected ? '请连接桌面 Chrome 扩展后开始存档。' :
    activeId ? '已有批次正在运行，结束后可开始下一批。' : '采集期间请保持 Chrome 与推文采集运行页打开。';
  byId('downloads').disabled = !connected || busy;
  byId('view-active').hidden = !activeId || activeId === selected;
  byId('stop').hidden = !batch || activeId !== selected || !['running','stopping'].includes(batch.status);
  byId('stop').disabled = !connected || busy || batch?.status === 'stopping';
  const canRetry = batch?.archiveMode === 'zip' &&
    !['downloaded','downloading','cleanup-pending'].includes(batch.package?.status);
  byId('retry').hidden = !canRetry || activeId === selected || !batch.jobs.some(needsRetry);
  byId('review-retry').hidden = !canRetry || activeId === selected || !batch.jobs.some(job=>job.status==='warning');
  byId('review-retry').disabled = legacy || !connected || busy || !!activeId;
  byId('retry').disabled = legacy || !connected || busy || !!activeId;
}

function archiveView(batch) {
  const box = byId('archive');
  box.hidden = batch.archiveMode !== 'zip';
  box.replaceChildren();
  if (box.hidden) return;
  const pkg = batch.package || {};
  const labels = {
    collecting: '正在收集本批内容', building: '正在打包 ZIP…', ready: 'ZIP 已就绪',
    downloading: '正在下载 ZIP…', downloaded: 'ZIP 已下载', 'cleanup-pending': 'ZIP 已下载，等待清理暂存文件',
    'report-only': '仅有任务报告，暂无文章可下载',
    'needs-build': '暂存文件等待打包'
  };
  box.append(node('strong', labels[pkg.status] || '正在准备 ZIP'));
  if (['collecting','building','needs-build'].includes(pkg.status)) {
    const receipts = batch.jobs.flatMap(job=>job.files || []).concat(batch.reports || [])
      .filter(file=>file.filename && Number.isFinite(file.bytes));
    const usage = zip32Usage(receipts);
    if (usage.nearLimit || usage.tooLarge || usage.tooMany) {
      const state = usage.tooLarge || usage.tooMany ? '已达到' : '接近';
      box.append(node('p', '按当前回执估算约 ' + (usage.bytes/1024**3).toFixed(2) + ' GiB，' +
        state + ' ZIP32 容量或条目限制。可将链接分成小批次重新采集。原暂存会保留。', 'warn'));
    }
  }
  if (pkg.bytes) {
    const size = pkg.bytes < 1048576 ? Math.max(1, Math.round(pkg.bytes / 1024)) + ' KB' :
      (pkg.bytes / 1048576).toFixed(1) + ' MB';
    box.append(node('p', pkg.count + ' 个文件 · ' + size, 'hint'));
  }
  function button(label, type, extra = {}) {
    const btn = node('button', label, type === 'show' ? 'secondary' : 'primary');
    btn.disabled = (legacy && type === 'buildZip') || busy || connection !== 'connected' || (type !== 'show' && activeId === batch.id);
    btn.onclick = () => {
      if (type === 'downloadZip' && needsCheck.length &&
          !window.confirm('尚有 ' + needsCheck.length + ' 篇未完成或需核对。下载完成后会清理临时文件，无法再在本批重试。继续下载？')) return;
      act(type, {batchId: batch.id, ...extra});
    };
    box.append(btn);
  }
  const needsCheck = batch.jobs.filter(job => ['failed','stopped','warning'].includes(job.status));
  const pending = batch.jobs.filter(job => ['failed','stopped'].includes(job.status));
  if (needsCheck.length && pkg.status === 'ready') {
    box.append(node('p', '下载完成后将清理临时文件，无法再在本批重试。请先补齐或保留链接。', 'warn'));
  }
  if (pkg.status === 'ready') button(needsCheck.length ? '下载现有 ZIP' : '下载本批 ZIP', 'downloadZip');
  if (pending.length) {
    const links = node('button','将未完成的 ' + pending.length + ' 篇加入草稿','secondary');
    links.onclick = () => {
      const extra = pending.map(job=>job.url).filter(url=>!draft.links.includes(url));
      draftInput.value = [draftInput.value.trimEnd(),...extra].filter(Boolean).join('\n');
      updateDraft();
      draftInput.focus();
    };
    box.append(links);
  }
  if (pkg.status === 'report-only' || pkg.status === 'needs-build') {
    const report = node('button','保存诊断报告（含链接）','secondary');
    report.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(batch,null,2)],{type:'application/json'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = '存档诊断-' + batch.id + '.json';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    };
    box.append(report);
  }
  if (pkg.status === 'needs-build') button('重新打包 ZIP', 'buildZip');
  if (pkg.receipt) button('在文件夹中显示 ZIP', 'show', {downloadId: pkg.receipt.id});
  if (pkg.error) box.append(node('p', pkg.error, 'warn'));
}

function jobRow(job, number, batch, expanded) {
  const item = node('li', '');
  item.value = number;
  item.dataset.articleNumber = String(number).padStart(3, '0');
  item.append(node('div', job.title || job.url, 'job-title'), node('div', job.message, 'job-state ' +
    (job.status === 'failed' ? 'error' : needsAttention(job) ? 'warn' : '')));
  if (job.status === 'waiting' && job.interaction?.token) {
    const controls = node('div', '', 'actions');
    for (const [label, type] of [['打开待展开的原文','focusArticle'], ['已展开，继续截图','resume']]) {
      const btn = node('button', label, type === 'resume' ? 'primary' : 'secondary');
      btn.dataset.focusKey = `${job.url}:${type}`;
      btn.disabled = busy || connection !== 'connected' || activeId !== batch.id;
      btn.onclick = () => act(type, {batchId: batch.id, token: job.interaction.token});
      controls.append(btn);
    }
    item.append(controls);
  } else if (/^https:\/\//i.test(job.url || '')) {
    const link = node('a', '打开原文 ↗');
    link.dataset.focusKey = job.url + ':article';
    link.setAttribute('aria-label', '打开第 ' + number + ' 篇原文');
    link.href = job.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(link);
  }
  if (job.imageCheck) {
    const info = job.imageCheck;
    item.append(node('p', '普通图片 ' + info.total + ' 张 · 背景 / SVG ' +
      (info.decorativeTotal ?? '旧版未检查') + ' · 缺失 ' + ((info.missing || 0) + (info.decorativeMissing || 0)), 'hint'));
  }
  if (job.files?.length) {
    const details = node('details', '');
    details.dataset.url = job.url;
    details.open = expanded.has(job.url);
    const summary = node('summary', '查看 ' + job.files.length + ' 个文件（含重试记录）');
    summary.dataset.focusKey = job.url + ':files';
    details.append(summary);
    for (const file of job.files) {
      const row = node('p', file.filename.split(/[/\\]/).pop() +
        (file.width ? ' · ' + file.width + ' × ' + file.height + ' ' : ' '));
      if (Number.isInteger(file.id)) {
        const show = node('button', '在文件夹中显示', 'text');
        show.dataset.focusKey = `${job.url}:show:${file.id}`;
        show.disabled = busy || connection !== 'connected';
        show.onclick = () => act('show', {batchId: batch.id, downloadId: file.id});
        row.append(show);
      }
      details.append(row);
    }
    item.append(details);
  }
  return item;
}

function render() {
  updateControls();
  const batch = selectedBatch();
  byId('empty').hidden = Boolean(batch);
  byId('batch-view').hidden = !batch;
  const options = batches.map(b => [b.id, b.createdAt, b.jobs.length, b.id === activeId,
    b.jobs.filter(needsRetry).length, b.package?.status, b.jobs.find(job=>job.title)?.title]);
  const optionKey = JSON.stringify(options);
  if (previousOptions !== optionKey) {
    previousOptions = optionKey;
    byId('no-recent').hidden = Boolean(options.length);
    const focused = document.activeElement?.dataset.batch;
    const items = options.map(([id,date,count,running,missing,status,headline])=>{
      const time = new Date(date);
      const button = node('button','');
      button.type = 'button';
      button.dataset.batch = id;
      const title = headline || '文章存档';
      const phase = running ? '运行中' : status==='downloaded' ? '已领取' :
        missing ? '待补 '+missing+' 篇' : status==='ready' ? '可领取' : '查看详情';
      button.append(node('strong',title),node('span',count+' 篇 · '+phase),
        node('small',Number.isNaN(time.getTime())?'历史批次':dateFormat.format(time)));
      button.onclick = () => {selectBatch(id);render();};
      return button;
    });
    byId('recent-batches').replaceChildren(...items);
    if(focused)items.find(item=>item.dataset.batch===focused)?.focus({preventScroll:true});
    byId('batches').replaceChildren(...options.map(([id, date, count, running]) => {
      const timestamp = new Date(date);
      const option = node('option', (running ? '运行中 · ' : '') +
        (Number.isNaN(timestamp.getTime()) ? '历史记录' : dateFormat.format(timestamp)) + ' · ' + count + ' 篇');
      option.value = id;
      return option;
    }));
  }
  for(const item of byId('recent-batches').children) item.setAttribute('aria-current',String(item.dataset.batch===selected));
  byId('batches').value = selected;
  const filter = byId('job-filter').value;
  const key = JSON.stringify([batch, activeId, connection, legacy, busy, filter]);
  if (key === previousBatchView) return;
  previousBatchView = key;
  if (!batch) return;
  const jobs = batch.jobs;
  const done = jobs.filter(j => j.status === 'done').length;
  const finished = done + jobs.filter(needsRetry).length + jobs.filter(j=>j.status==='warning').length;
  const phase = activeId === batch.id ?
    (jobs.some(j => j.status === 'waiting') ? '等待手动展开' : '正在处理') :
    ({stopped: '已停止', interrupted: '采集中断', complete: '处理结束'}[batch.status] || '历史批次');
  byId('summary').textContent = phase + ' · 已处理 ' + finished + ' / ' + jobs.length + ' 篇';
  byId('progress').max = Math.max(1, jobs.length);
  byId('progress').value = finished;
  byId('batch-status').textContent = '已完成 ' + done + ' · 需检查 ' + jobs.filter(j => j.status === 'warning').length +
    ' · 失败 ' + jobs.filter(j => j.status === 'failed').length + ' · 已停止 ' + jobs.filter(j => j.status === 'stopped').length;
  if (connection !== 'connected') byId('batch-status').textContent += ' · 当前显示上次连接时的进度';
  archiveView(batch);
  const list = byId('jobs');
  const focusedKey = list.contains(document.activeElement) ? document.activeElement?.dataset?.focusKey : null;
  const expanded = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.url));
  const rows = [];
  for (const [index, job] of jobs.entries()) {
    if (filter === 'missing' && !needsRetry(job)) continue;
    if (filter === 'warning' && job.status !== 'warning') continue;
    if (filter === 'attention' && !needsAttention(job)) continue;
    rows.push(jobRow(job, index + 1, batch, expanded));
  }
  list.replaceChildren(...rows);
  if (focusedKey) {
    const target = [...list.querySelectorAll('[data-focus-key]')].find(el => el.dataset.focusKey === focusedKey);
    if (target && !target.disabled) target.focus({preventScroll: true});
  }
  byId('filter-empty').textContent = '本批没有符合当前筛选的文章。';
  byId('filter-empty').hidden = filter === 'all' || rows.length > 0;
}

function selectBatch(id) {
  if (id !== selected) {
    byId('job-filter').value = 'all';
    byId('notice').textContent = '';
  }
  selected = id;
  storage.set('selected', id);
}

function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const ping = await request('ping');
      const [major, minor] = String(ping.version).split('.').map(Number);
      if (!(major > 2 || (major === 2 && minor >= 4))) throw Error('请升级到 2.4 或更新版本，再重新检测连接。');
      const status = await request('status');
      batches = status.state.batches;
      activeId = status.activeId;
      if (!selectedBatch()) selectBatch(activeId || batches[0]?.id || '');
      version = ping.version;
      legacy = major === 2 && minor < 5;
      connection = 'connected';
      connectionError = legacy ? '当前扩展可领取已有 ZIP。新任务、重试及重建需升级至 2.5.0。请覆盖原目录再重新加载，不要卸载扩展。' : '';
    } catch (error) {
      connection = 'disconnected';
      connectionError = error.message;
    } finally {
      refreshing = null;
      render();
    }
  })();
  return refreshing;
}

async function act(type, data = {}) {
  if (busy) return;
  busy = true;
  render();
  const notice = type === 'start' ? byId('input-notice') : byId('notice');
  notice.textContent = '';
  try {
    if (refreshing) await refreshing;
    if (connection !== 'connected' || (legacy && ['start','retry','buildZip'].includes(type))) {
      throw Error(connectionError || '请重新检测扩展连接。');
    }
    const response = await request(type, data);
    if (response.batchId) {
      selectBatch(response.batchId);
      storage.remove('pending');
    }
    const messages = {start:'已提交，进度显示在「批次与下载」。', retry:'已提交重试。', stop:'已请求停止此批次。',
      show:'已请求在本机文件夹中显示。', downloadZip:'已请求下载 ZIP，请查看浏览器的下载进度。'};
    notice.textContent = messages[type] || '';
    await refresh();
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    busy = false;
    render();
  }
}

function submit(type, scope = 'missing') {
  if (busy) return;
  const data = type === 'start' ? {
    text: draftInput.value, options: {segments: byId('segments').checked, pace: Number(byId('pace').value), interaction: byId('interaction').value}
  } : {batchId: selected, scope, interaction: byId('interaction').value};
  const signature = JSON.stringify({type, ...data});
  let pending;
  try { pending = JSON.parse(storage.get('pending')); } catch { /* No pending request. */ }
  if (pending?.signature !== signature) pending = {signature, requestId: crypto.randomUUID()};
  storage.set('pending', JSON.stringify(pending));
  act(type, {...data, requestId: pending.requestId});
}

function updateDraft(force = false) {
  draft = inspectDraft(draftInput.value);
  if (force || !compareDraft()) {
    storage.set('links', draftInput.value);
    lastDraft = storage.current('links') || '';
    byId('draft-conflict').hidden = true;
  }
  byId('input-notice').textContent = '';
  byId('copy-fallback').hidden=true;
  byId('copy-fallback').value='';
  if (draft.links.includes(handoff)) handoff = '';
  updateControls();
}
draftInput.oninput = () => updateDraft();
byId('merge-draft').onclick = () => {
  draftInput.value = mergeDrafts(draftInput.value, storage.current('links') || '');
  updateDraft(true);
};
byId('load-draft').onclick = () => {
  draftInput.value = storage.current('links') || '';
  updateDraft(true);
};
byId('keep-draft').onclick = () => updateDraft(true);
byId('append-handoff').onclick = () => {
  draftInput.value = [draftInput.value.trimEnd(), handoff].filter(Boolean).join('\n');
  handoff = '';
  updateDraft();
  draftInput.focus();
};
byId('copy-links').onclick = async () => {
  const current=draft;
  const text=current.links.join('\n');
  if(!text)return;
  try {
    await navigator.clipboard.writeText(text);
    if(current===draft)byId('input-notice').textContent = '已复制 ' + current.links.length + ' 条有效链接。';
  } catch {
    if(current!==draft)return;
    const field=byId('copy-fallback');
    field.value=text;
    field.hidden=false;
    byId('input-notice').textContent = '浏览器未允许自动复制。请复制下方选中的链接。';
    field.focus();
    field.select();
  }
};
byId('start').onclick = () => submit('start');
byId('retry').onclick = () => submit('retry');
byId('review-retry').onclick = () => {
  if(window.confirm('这些文章已生成文件，再次采集可能仍需人工核对。继续？')) submit('retry','warning');
};
byId('stop').onclick = () => { if (selected === activeId) act('stop', {batchId: selected}); };
byId('downloads').onclick = () => act('downloads');
byId('reconnect').onclick = () => refresh();
const setup=byId('setup');
const linksToSetup=[byId('connection'),byId('install').querySelector('a')];
function syncHelp(){
  for(const entry of linksToSetup){
    entry.setAttribute('aria-controls','setup');
    entry.setAttribute('aria-expanded',String(setup.open));
  }
  linksToSetup[1].textContent=setup.open?'收起说明 ↑':'安装与连接 ↓';
}
for(const entry of linksToSetup)entry.onclick=e=>{
  e.preventDefault();
  setup.open=!setup.open;
  if(setup.open){
    setup.querySelector('summary').focus({preventScroll:true});
    setup.scrollIntoView({block:'nearest'});
  }else entry.focus();
};
if(location.hash==='#setup')setup.open=true;
setup.addEventListener('toggle',syncHelp);
syncHelp();
byId('view-active').onclick = () => { selectBatch(activeId); render(); };
byId('batches').onchange = () => { selectBatch(byId('batches').value); render(); };
byId('job-filter').onchange = render;
for (const key of ['interaction','pace','segments']) {
  byId(key).onchange = () => storage.set(key, key === 'segments' ? String(byId(key).checked) : byId(key).value);
}
function shouldPoll() {
  if (connection !== 'connected') return false;
  if (activeId) return true;
  return batches.some(b => ['building', 'downloading', 'cleanup-pending'].includes(b.package?.status));
}
render();
refresh();
setInterval(() => { if (!document.hidden && !busy && shouldPoll()) refresh(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) refresh(); });

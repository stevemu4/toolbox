import { canonicalPost, extract } from './instagram-links.js';
import {instagramAnalytics as analytics} from './instagram-analytics.js?v=6';
import {zipPhotos} from './photo-zip.js';

const $ = id => document.getElementById(id);
const desk = document.querySelector?.("#photos");
const objectURLs = new Set();
let batch = [];
let controller = null;
let phase = 'idle';
let retryUntil = 0;
let retryTimer;
// Only the in-memory prefix of a failed ZIP attempt. No URLs or photos are
// persisted. Invalidate the snapshot before any selection/catalog change.
let partial = null;
let partialTimer;
let remainder = false;
const batchLimit = 200 * 1024 * 1024;
let imagesPausedUntil = 0;

try {
  retryUntil = Number(sessionStorage.getItem('instagram-retry-until')) || 0;
} catch { /* The tool also works without storage. */ }

function syncActions() {
  const busy = phase !== 'idle';
  const remaining = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000));
  const pending = batch.filter(task => task.state !== 'done').length;
  const entries = batch.flatMap(task => task.photos);
  const selected = entries.filter(entry => entry.input.checked).length;
  $('parse').disabled = busy || remaining > 0;
  $('parse').textContent = remaining ? `稍后重试（${remaining}s）` : '读取照片';
  $('links').disabled = busy;
  $('parse').hidden = phase === 'parse';
  $('download').hidden = phase === 'download';
  $('cancel').hidden = phase !== 'parse';
  $('stop-download').hidden = phase !== 'download';
  $('retry').hidden = busy || !pending;
  $('retry').disabled = remaining > 0;
  $('retry').textContent = `继续未完成的 ${pending} 个帖子`;
  $('summary').textContent = batch.length ? `共 ${entries.length} 张 · 已选 ${selected} 张` : '';
  const imageWait = Math.max(0, Math.ceil((imagesPausedUntil - Date.now()) / 1000));
  $('download').disabled = busy || !selected || imageWait > 0;
  for (const task of batch) {
    if (task.refresh) task.refresh.disabled = busy || remaining > 0;
  }
  $('download').textContent = selected ? `下载 ZIP（${selected}）` : '下载 ZIP';
  if (partial?.full) {
    $('download').textContent = '请先分包下载';
    $('download').disabled = true;
  } else if (partial) $('download').textContent = `继续准备剩余 ${selected - partial.files.length} 张`;
  else if (selected && (remainder || entries.filter(e=>e.input.checked).every(e=>e.missing))) $('download').textContent = `仅补存 ${selected} 张`;
  $('save-partial').hidden = !partial;
  $('save-partial').disabled = busy;
  if (partial) $('save-partial').textContent = `先下载已准备的 ${partial.files.length} 张`;
  $('select-all').disabled = busy || selected === entries.length;
  $('select-none').disabled = busy || !selected;
  for (const {input, button} of entries) {
    input.disabled = busy;
    button.disabled = busy || imageWait > 0;
  }
  if (imageWait) $('download').textContent = `下载暂停（${imageWait}s）`;
  const selectionBar=$('selection-actions');
  if(selectionBar)selectionBar.hidden=!entries.length;
  if(quickSave){
    quickSave.hidden=!entries.length;
    quickSave.disabled=busy||!entries.length;
  }
  desk?.sync?.(batch, phase);
  if (!remaining && !imageWait && retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
}

function pauseRequests(seconds) {
  const duration = Math.min(3600, Math.max(0, Number(seconds) || 0));
  retryUntil = Math.max(retryUntil, Date.now() + duration * 1000);
  try {
    sessionStorage.setItem('instagram-retry-until', String(retryUntil));
  } catch { /* The in-memory deadline still applies. */ }
  if (!retryTimer) retryTimer = setInterval(syncActions, 1000);
  syncActions();
}

function begin(next) {
  controller = new AbortController();
  phase = next;
  const before=next==='parse'?'parse':'download';
  const after=next==='parse'?'cancel':'stop-download';
  const move=document.activeElement===$(before);
  syncActions();
  if(move)$(after).focus?.({preventScroll:true});
  return controller.signal;
}

function end() {
  controller = null;
  const prior=document.activeElement;
  phase = 'idle';
  syncActions();
  if(prior===$('cancel'))$('parse').focus?.({preventScroll:true});
  if(prior===$('stop-download'))$('download').focus?.({preventScroll:true});
}

function showMessage(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

function receiveLink() {
  if (!window.location?.hash) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has('url')) return;
  const value = params.get('url');
  params.delete('url');
  const rest = params.toString();
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + (rest ? '#' + rest : ''));
  if ($('links').value.trim()) return;
  try {
    $('links').value = canonicalPost(value);
    showMessage('status', '已从工具目录带入帖子，可点击“读取照片”。');
  } catch {
    showMessage('status', '传入的链接无效，请在上方粘贴公开帖子链接。', true);
  }
}

const proxy = photo => '/api/instagram?image=' + encodeURIComponent(photo.url);

function startBatch(urls) {
  discardAttempt();
  const previous = new Map(batch.map(task => [task.url, task]));
  const saved=document.querySelector?.('#saved-selection');
  if(saved)saved.textContent='';
  $('posts').replaceChildren();
  batch = urls.map(url => {
    const reused = previous.get(url);
    if (reused) {
      $('posts').append(reused.section);
      return reused;
    }
    const section = document.createElement('section');
    $('posts').append(section);
    return {url, section, photos: [], state: 'pending'};
  });
  $('empty').hidden = true;
  $('results').hidden = false;
  showMessage('download-status', '');
  syncActions();
}

function showPostMessage(task, message, error = false) {
  const note = document.createElement('p');
  note.className = 'post-message' + (error ? ' error' : '');
  note.textContent = task.url.split('/')[4] + ' · ' + message;
  if (task.photos.length) {
    note.textContent += ' 上次的选择已保留，旧照片地址可能已过期。';
    task.notice.replaceChildren(note);
  } else task.section.replaceChildren(note);
}

function photoCard(photo, post, task, checked) {
  const card = document.createElement('div');
  card.className = 'photo-card';
  const label = document.createElement('label');
  label.className = 'photo-label';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.setAttribute('aria-label', `选择 ${post.code} 第 ${photo.index} 张照片`);
  input.addEventListener('change', () => { discardAttempt(); syncActions(); });
  const img = document.createElement('img');
  img.alt = `${post.author || post.code} 的第 ${photo.index} 张照片`;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => {
    const tip = document.createElement('span');
    tip.className = 'image-error';
    tip.textContent = '预览未加载，可尝试下载';
    label.append(tip);
  }, {once: true});
  img.src = proxy(photo);
  const meta = document.createElement('div');
  meta.className = 'photo-meta';
  const number = document.createElement('span');
  number.textContent = String(photo.index).padStart(2, '0');
  const size = document.createElement('small');
  size.textContent = photo.width && photo.height ? `${photo.width} × ${photo.height}` : '';
  meta.append(number, size);
  label.append(img, input, meta);
  const button = document.createElement('button');
  button.className = 'single-download';
  button.type = 'button';
  button.textContent = '下载这张';
  button.setAttribute('aria-label', `下载这张 · ${post.code} 第 ${photo.index} 张照片`);
  const progress = document.createElement('span');
  progress.className = 'photo-progress';
  const entry = {...photo, code: post.code, input, button, progress};
  task.photos.push(entry);
  button.addEventListener('click', () => download([entry], false));
  card.append(label, button, progress);
  return card;
}

// A signed CDN URL can rotate. Restore a selection only for the same
// post, position, asset path and dimensions. Never assume a new item was selected.
function samePhoto(previous, photo) {
  return previous.index === photo.index && previous.width === photo.width &&
    previous.height === photo.height &&
    new URL(previous.url).pathname === new URL(photo.url).pathname;
}

function showPost(task, post) {
  const prior = task.photos;
  const preserved = post.photos.map(photo => prior.find(old => samePhoto(old, photo)));
  const changed = prior.length && (prior.length !== post.photos.length || preserved.includes(undefined));
  const next = {photos: []};
  const heading = document.createElement('div');
  heading.className = 'post-heading';
  const title = document.createElement('strong');
  title.textContent = post.author ? '@' + post.author : post.code;
  const detail = document.createElement('span');
  const notes = [`${post.photos.length} 张照片`];
  if (post.skippedVideos) notes.push(`跳过 ${post.skippedVideos} 个视频`);
  if (post.complete === null) notes.push('原帖总数未知');
  if (post.complete === false) notes.push(`原帖共 ${post.declaredCount} 项，只读到部分内容`);
  const source = document.createElement('a');
  source.href = task.url;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  source.textContent = '查看原帖';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'secondary refresh-post';
  refresh.textContent = '重新读取这条';
  refresh.setAttribute('aria-label', `重新读取这条 · ${post.code}`);
  refresh.addEventListener('click', () => parsePending([task]));
  heading.append(title, detail, source, refresh);
  const grid = document.createElement('div');
  grid.className = 'photo-grid';
  post.photos.forEach((photo, i) => {
    const checked = prior.length ? Boolean(preserved[i]?.input.checked) : true;
    grid.append(photoCard(photo, post, next, checked));
    if (preserved[i]?.missing) {
      next.photos[i].missing=true;
      next.photos[i].progress.textContent='待补存';
    }
  });
  const notice = document.createElement('div');
  const restoredChanged = desk?.restore?.(task.url, next.photos, !prior.length);
  if (changed || restoredChanged) notes.push('内容有变化，请重新核对。无法确认的照片未勾选');
  detail.textContent = notes.join(' · ');
  task.section.replaceChildren(heading, grid, notice);
  task.photos = next.photos;
  task.refresh = refresh;
  task.notice = notice;
}

function waitForReader(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', stop, {once:true});
  });
}

function checkProviderQuota(response) {
  if (response.status === 429 && response.headers?.get('content-type')?.includes('text/html')) {
    throw Object.assign(Error('照片服务暂受平台额度限制，请保留链接，服务恢复后再试。'), {stopBatch:true});
  }
}

async function requestPost(task, signal) {
  // One staggered retry is reserved for local lease contention. Never repeat
  // upstream cooldowns, platform denials or ambiguous network failures.
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const response = await fetch('/api/instagram', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({url: task.url}),
      signal,
    });
    checkProviderQuota(response);
    let data;
    try { data = await response.json(); } catch {
      signal.throwIfAborted();
      throw new Error('下载服务暂时不可用，请稍后再试。');
    }
    signal.throwIfAborted();
    const wait = Number(response.headers?.get('Retry-After') || data.retryAfter);
    if (response.ok || response.status !== 503 || data.code !== 'BUSY' ||
        attempt !== 0 || !(wait > 0 && wait <= 5)) return {response,data};
    pauseRequests(wait);
    showMessage('status', `其他帖子正在读取，${wait} 秒后自动重试一次。可随时停止。`);
    await waitForReader(wait * 1000 + Math.floor(Math.random() * 1000), signal);
  }
}

async function parsePending(only = null) {
  if (phase !== 'idle' || retryUntil > Date.now()) return;
  const tasks = only ?? batch.filter(task => task.state !== 'done');
  if (!tasks.length) {
    showMessage('status', `当前清单保留了 ${batch.length} 个已读取的帖子。`);
    syncActions();
    return;
  }
  discardAttempt(false);
  const signal = begin('parse');
  try {
    for (const [index, task] of tasks.entries()) {
      if (signal.aborted) break;
      showMessage('status', `正在读取第 ${index + 1} / ${tasks.length} 个帖子…`);
      const eventId = analytics.start('parse');
      try {
        const {response,data} = await requestPost(task, signal);
        if (!response.ok) {
          if (data.retryAfter) pauseRequests(data.retryAfter);
          throw Object.assign(new Error(data.error || '读取照片失败。'), {
            stopBatch: data.stopBatch || retryUntil > Date.now(),
          });
        }
        if (data.code !== task.url.split('/')[4] || !Array.isArray(data.photos) || !data.photos.length ||
            !data.photos.every(p => p.url && Number.isSafeInteger(p.index) && p.index > 0) ||
            new Set(data.photos.map(p => p.index)).size !== data.photos.length) throw new Error('照片清单格式异常，请稍后再试。');
        showPost(task, data);
        task.state = 'done';
        syncActions();
        analytics.finish('parse', 'success', eventId, data.photos.length);
      } catch (error) {
        const cancelled = signal.aborted;
        analytics.finish('parse', cancelled ? 'cancel' : 'failed', eventId);
        if (cancelled) break;
        task.state = 'failed';
        showPostMessage(task, error.message, true);
        if (error.stopBatch) break;
      }
    }
  } finally {
    for (const task of batch.filter(item => item.state === 'pending')) {
      showPostMessage(task, '本次尚未读完，可继续读取。');
    }
    const done = batch.filter(task => task.state === 'done').length;
    const failed = batch.filter(task => task.state === 'failed').length;
    const pending = batch.length - done - failed;
    const summary = [`${done} 个成功`];
    if (failed) summary.push(`${failed} 个未能读取`);
    if (pending) summary.push(`${pending} 个未尝试或未读完`);
    showMessage('status', (signal.aborted ? '已停止。' : '') + summary.join('，') + '。', failed > 0);
    end();
  }
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  objectURLs.add(url);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    objectURLs.delete(url);
  }, 60000);
}

async function readPhoto(entry, signal) {
  const response = await fetch(proxy(entry), {signal});
  checkProviderQuota(response);
  if (!response.ok) {
    let data;
    try { data = await response.json(); } catch { signal.throwIfAborted(); }
    if (data?.code === 'IMAGE_PAUSED') {
      const wait = Number(data.retryAfter) || 60;
      imagesPausedUntil = Date.now() + wait * 1000;
      pauseRequests(wait);
    }
    const message = data?.error || '下载失败，请稍后再试。';
    throw Object.assign(new Error(message), {code:data?.code});
  }
  const type = response.headers.get('content-type')?.split(';')[0];
  const extension = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif'}[type];
  if (!extension) throw new Error('服务器没有返回照片。');
  const blob = await response.blob();
  if (!blob.size || blob.size > 24 * 1024 * 1024) throw new Error('照片文件为空或过大。');
  return {name: `${entry.code}/${String(entry.index).padStart(2, '0')}.${extension}`, blob};
}

function clearPartial() {
  clearTimeout(partialTimer);
  partial = null;
}

function discardAttempt(resetRemainder = true) {
  clearPartial();
  if (resetRemainder) remainder = false;
  for (const task of batch) {
    for (const entry of task.photos) entry.progress.textContent = entry.missing ? '待补存' : '';
  }
  showMessage('download-status', '');
}

function recordFailure(files, selected, error) {
  const failed = selected[files.length];
  const pending = selected.length - files.length - 1;
  selected.forEach((entry, i) => {
    entry.missing = i >= files.length;
    entry.progress.textContent = i < files.length ? '已准备' : i === files.length ? '未入包' : '未尝试';
  });
  const message = `${failed.code} 第 ${failed.index} 张 · ${error.message}　已准备 ${files.length} 张，未尝试 ${pending} 张。`;
  if (!files.length) {
    showMessage('download-status', message + ' 未生成 ZIP。', true);
    return;
  }
  partial = {files, selected, full: error.code === 'BATCH_LIMIT'};
  showMessage('download-status', message + ' 可先存已准备的照片，再补存余下项。暂存 3 分钟，改选或重读即释放。', true);
  partialTimer = setTimeout(() => {
    discardAttempt(false);
    syncActions();
    showMessage('download-status', '临时文件已释放，勾选仍保留，请重新下载。');
  }, 180000);
}

async function issueArchive(files, selected, signal) {
  const incomplete = files.length < selected.length;
  const blob = await zipPhotos(files, signal);
  signal.throwIfAborted();
  const suffix = incomplete ? '-partial' : (remainder || selected.every(e=>e.missing)) ? '-remaining' : '';
  save(blob, `instagram-${new Date().toISOString().slice(0, 10)}${suffix}.zip`);
  selected.forEach((entry,i)=>{
    entry.missing=i>=files.length;
    entry.progress.textContent=entry.missing?'待补存':'已发起下载';
  });
  desk?.record?.(files.length, incomplete);
  if (incomplete) {
    selected.slice(0, files.length).forEach(entry => {
      entry.input.checked = false;
      entry.progress.textContent = '已发起下载';
    });
    remainder = true;
    showMessage('download-status', `已发起部分 ZIP 下载（${files.length} 张），请在浏览器确认。仅勾选剩余 ${selected.length - files.length} 张，可补存。`);
  } else {
    discardAttempt();
    showMessage('download-status', `已准备好 ${files.length} 张照片，请在浏览器下载列表中查看。`);
  }
}

async function download(selected, archive, savePartial = false) {
  if (phase !== 'idle' || !selected.length || (!savePartial && imagesPausedUntil > Date.now())) return;
  const resume = archive && partial && partial.selected.length === selected.length &&
    partial.selected.every((entry, i) => selected[i] === entry);
  if (savePartial && !resume) return;
  if (archive && !savePartial && partial?.full) return;
  const files = resume ? partial.files : [];
  if (archive || !partial) discardAttempt(false);
  const signal = begin('download');
  let total = files.reduce((value, file) => value + file.blob.size, 0);
  const eventId = analytics.start('download');
  try {
    for (let i = files.length; !savePartial && i < selected.length; i++) {
      const entry = selected[i];
      signal.throwIfAborted();
      showMessage('download-status', `正在准备 ${i + 1} / ${selected.length} 张照片…`);
      try {
        const file = await readPhoto(entry, signal);
        signal.throwIfAborted();
        total += file.blob.size;
        if (total > batchLimit) throw Object.assign(new Error('本包达到 200 MB 限制，请分批下载。'), {code:'BATCH_LIMIT'});
        files.push(file);
      } catch (error) {
        signal.throwIfAborted();
        if (error.code === 'IMAGE_EXPIRED') {
          const task = batch.find(item => item.photos.includes(entry));
          if (task) showPostMessage(task, '照片地址已失效，请点击本帖的“重新读取这条”。', true);
        }
        if (archive) {
          recordFailure(files, selected, error);
          analytics.finish('download', 'failed', eventId);
          return;
        }
        throw new Error(`${entry.code} 第 ${entry.index} 张 · ${error.message}`);
      }
    }
    signal.throwIfAborted();
    showMessage('download-status', '照片已就绪，正在生成下载文件…');
    if (archive) {
      await issueArchive(files, selected, signal);
    } else {
      save(files[0].blob, files[0].name.replace('/', '_'));
      showMessage('download-status', '已发起单张下载，请在浏览器下载列表中查看。');
    }
    analytics.finish('download', 'ready', eventId, files.length);
  } catch (error) {
    analytics.finish('download', signal.aborted ? 'cancel' : 'failed', eventId);
    showMessage('download-status', signal.aborted ? '已停止下载，照片选择已保留。' : error.message, !signal.aborted);
  } finally {
    end();
  }
}

$('link-form').addEventListener('submit', event => {
  event.preventDefault();
  if (phase !== 'idle' || retryUntil > Date.now()) return;
  let urls;
  try { urls = extract($('links').value); } catch (error) {
    showMessage('status', error.message, true);
    return;
  }
  const same = urls.length === batch.length && urls.every((url, i) => url === batch[i].url);
  if (!same) startBatch(urls);
  const refresh = same && batch.every(task => task.state === 'done');
  return parsePending(refresh ? batch : null);
});
$('cancel').addEventListener('click', () => controller?.abort());
$('stop-download').addEventListener('click', () => controller?.abort());
$('retry').addEventListener('click', () => parsePending());
for (const [id, checked] of [['select-all', true], ['select-none', false]]) {
  $(id).addEventListener('click', () => {
    discardAttempt();
    for (const task of batch) for (const entry of task.photos) entry.input.checked = checked;
    syncActions();
  });
}
if(desk)desk.refreshActions=syncActions;
const quickSave=document.querySelector?.('#save-selection');
quickSave?.addEventListener('click',()=>{
  if(phase==='idle')quickSave.dispatchEvent(new CustomEvent('save-picks',{detail:batch}));
});
const selectVisible = document.querySelector?.('#select-visible');
selectVisible?.addEventListener('click',()=>{
  if(phase!=='idle')return;
  discardAttempt();
  for(const entry of batch.flatMap(task=>task.photos)) {
    if(!entry.input.closest('.photo-card').hidden)entry.input.checked=true;
  }
  syncActions();
});
const selectedPhotos = () => batch.flatMap(task => task.photos).filter(entry => entry.input.checked);
$('download').addEventListener('click', () => download(selectedPhotos(), true));
$('save-partial').addEventListener('click', () => download(selectedPhotos(), true, true));
window.addEventListener('pagehide', () => {
  controller?.abort();
  discardAttempt();
  syncActions();
  for (const url of objectURLs) URL.revokeObjectURL(url);
  objectURLs.clear();
});

// Reserve the actual toolbar height for keyboard focus, including when its controls wrap.
const selectionBar = $('selection-actions');
if (selectionBar && typeof ResizeObserver === 'function') {
  new ResizeObserver(() => {
    const space = selectionBar.offsetHeight + 20;
    $('posts').style.setProperty('--photo-focus-space', space + 'px');
  }).observe(selectionBar);
}

showMessage('status', '');
$('links').addEventListener('input',()=>{
  if(phase!=='idle')return;
  const raw=$('links').value;
  if(!raw.trim()){showMessage('status','');return}
  try{
    const posts=extract(raw);
    const count=(raw.match(/https?:\/\//ig)||[]).length;
    showMessage('status','已识别 '+posts.length+' 个帖子'+(count>posts.length?'，重复链接已合并':'')+'。');
  }catch(error){showMessage('status',error.message,true)}
});
receiveLink();
if (retryUntil > Date.now()) pauseRequests(0);
syncActions();

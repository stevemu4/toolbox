import {instagramAnalytics as analytics} from './instagram-analytics.js';
import {zipPhotos} from './photo-zip.js';

const $ = id => document.getElementById(id);
const objectURLs = new Set();
let batch = [];
let controller = null;
let phase = 'idle';
let retryUntil = 0;
let retryTimer;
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
  $('select-all').disabled = busy || selected === entries.length;
  $('select-none').disabled = busy || !selected;
  for (const {input, button} of entries) {
    input.disabled = busy;
    button.disabled = busy || imageWait > 0;
  }
  if (imageWait) $('download').textContent = `下载暂停（${imageWait}s）`;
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
  syncActions();
  return controller.signal;
}

function end() {
  controller = null;
  phase = 'idle';
  syncActions();
}

function showMessage(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}

function canonicalPost(value) {
  const message = '请使用完整的 Instagram 帖子链接，暂不支持主页或分享短链。';
  let url;
  try { url = new URL(value); } catch { throw new Error(message); }
  const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (!match || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname)) {
    throw new Error(message);
  }
  return `https://www.instagram.com/p/${match[1]}/`;
}

function extract(text) {
  const found = text.match(/https?:\/\/[^\s<>\[\]()，。；！？、：”’」』》]+/gi) || [];
  if (!found.length) throw new Error('请先粘贴完整的 Instagram 帖子链接。');
  const unique = [...new Set(found.map(raw => canonicalPost(raw.replace(/[.,;]+$/, ''))))];
  if (unique.length > 10) throw new Error('一次最多处理 10 个帖子，请分批粘贴。');
  return unique;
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
  const previous = new Map(batch.map(task => [task.url, task]));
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
  input.addEventListener('change', syncActions);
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
  const entry = {...photo, code: post.code, input, button};
  task.photos.push(entry);
  button.addEventListener('click', () => download([entry], false));
  card.append(label, button);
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
  });
  const notice = document.createElement('div');
  if (changed) notes.push('内容有变化，请重新核对。无法确认的照片未勾选');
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
  showMessage('download-status', '');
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

async function download(selected, archive) {
  if (phase !== 'idle' || !selected.length || imagesPausedUntil > Date.now()) return;
  const signal = begin('download');
  const files = [];
  let total = 0;
  const eventId = analytics.start('download');
  try {
    for (const [index, entry] of selected.entries()) {
      signal.throwIfAborted();
      showMessage('download-status', `正在准备 ${index + 1} / ${selected.length} 张照片…`);
      let file;
      try {
        file = await readPhoto(entry, signal);
      } catch (error) {
        signal.throwIfAborted();
        const message = `${entry.code} 第 ${entry.index} 张 · ${error.message}`;
        if (error.code === 'IMAGE_EXPIRED') {
          const task = batch.find(item => item.photos.includes(entry));
          if (task) showPostMessage(task, '照片地址已失效，请点击本帖的“重新读取这条”。', true);
        }
        throw new Error(message);
      }
      total += file.blob.size;
      if (total > 200 * 1024 * 1024) throw new Error('本次照片超过 200 MB，请减少选择并分批下载。');
      files.push(file);
    }
    signal.throwIfAborted();
    showMessage('download-status', '照片已就绪，正在生成下载文件…');
    const blob = archive ? await zipPhotos(files, signal) : files[0].blob;
    signal.throwIfAborted();
    save(blob, archive ? `instagram-${new Date().toISOString().slice(0, 10)}.zip` : files[0].name.replace('/', '_'));
    analytics.finish('download', 'ready', eventId, files.length);
    showMessage('download-status', `已准备好 ${files.length} 张照片，请在浏览器下载列表中查看。`);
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
    for (const task of batch) for (const entry of task.photos) entry.input.checked = checked;
    syncActions();
  });
}
$('download').addEventListener('click', () => download(batch.flatMap(task => task.photos).filter(entry => entry.input.checked), true));
window.addEventListener('pagehide', () => {
  controller?.abort();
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

showMessage('status', '等待读取帖子');
receiveLink();
if (retryUntil > Date.now()) pauseRequests(0);
syncActions();

// Only the most recent attempted request is retained. The timer never starts a test.
const CLAUDE_TIME_KEY='toolbox-claude-last-request';
const CLAUDE_INTERVAL=5*60*1000;
let memoryRequest=0;
let reminderTimer=0;

function includesClaude(){
  return AI_TARGETS.some(t=>t.family==='anthropic' && selectedTargetIds.has(t.id));
}
function lastClaudeRequest(){
  let stored=0;
  try {stored=Number(localStorage.getItem(CLAUDE_TIME_KEY));} catch { /* use page state */ }
  const now=Date.now();
  return Math.max(...[stored,memoryRequest,0].filter(t=>Number.isFinite(t) && t<=now));
}
function cooldownSeconds(){
  return Math.max(0, Math.ceil((lastClaudeRequest()+CLAUDE_INTERVAL-Date.now())/1000));
}
function refreshClaudeReminder(){
  clearTimeout(reminderTimer);
  const remaining=includesClaude()?cooldownSeconds():0;
  const clock=Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0');
  for(const id of ['suite-cooldown','ai-cooldown']){
    const el=optEl(id);
    if(!el)continue;
    el.hidden=!remaining || Boolean(active);
    if(!el.hidden)el.textContent='Claude 检测间隔还剩 '+clock+'，建议稍后再测。普通测速不受影响。';
  }
  const countdown=optEl('cooldown-clock');
  if(countdown) countdown.textContent=remaining?clock:'已到期';
  if(remaining && (!active || optEl('claude-reminder')?.hasAttribute('open'))){
    reminderTimer=window.setTimeout(refreshClaudeReminder,1000);
  }
}
function recordClaudeRequest(){
  memoryRequest=Date.now();
  try{localStorage.setItem(CLAUDE_TIME_KEY,String(memoryRequest));}catch{ /* page-only fallback */ }
}
/** @returns {Promise<boolean>} */
async function confirmClaudeRepeat(){
  if(!includesClaude() || !cooldownSeconds())return true;
  const dialog=/** @type {HTMLDialogElement} */ ($('claude-reminder'));
  if(!dialog?.showModal)return window.confirm('距离上次 Claude 检测不足 5 分钟，仍要继续吗？');
  if(dialog.open)return false;
  dialog.returnValue='cancel';
  dialog.showModal();
  refreshClaudeReminder();
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='continue'),{once:true});
  });
}
window.addEventListener('pageshow',refreshClaudeReminder);
window.addEventListener('storage',e=>{
  if(e.key===CLAUDE_TIME_KEY || e.key===null)refreshClaudeReminder();
});

// ============================================================================
// One-Click Suite Orchestrator (Quick / Deep)
// ============================================================================

/** @param {'quick'|'deep'} mode */
async function runFullSuite(mode) {
  if (active) return;
  if(!await confirmClaudeRepeat() || active)return;
  const acknowledged=lastClaudeRequest();
  const controller = active = new AbortController();
  refreshClaudeReminder();
  resetBgWatch();
  setRunning('suite');
  $('suite-bar').scrollIntoView({block:'nearest'});
  $('show-exits').hidden=true;
  $('latest-ai').hidden=true;
  const suiteStatus = optEl('suite-status');
  const priorTarget=$('target').value;
  $('target').value='both';
  $('ai-results').hidden=true;
  let speedOk=false;
  if (suiteStatus) {
    suiteStatus.hidden = false;
    suiteStatus.textContent = mode === 'quick' ? '正在执行一键快速体检（1/2 双线测速与 Bufferbloat）…' : '正在执行完整深度诊断（1/2 全量测速与 Bufferbloat）…';
  }
  const prevSpeedMode = $('mode').value;
  const prevAiProfile = (/** @type {HTMLSelectElement|null} */ (optEl('ai-profile')))?.value || 'deep';
  $('mode').value = mode === 'quick' ? 'light' : 'quick';
  showMode();
  const profileEl = /** @type {HTMLSelectElement|null} */ (optEl('ai-profile'));
  if (profileEl) profileEl.value = mode;

  const watchdog = setTimeout(() => controller.abort(), mode === 'quick' ? 120000 : 260000);
  try {
    try {
      speedOk=Boolean(await start(false, controller));
    } catch (e) {
      if (controller.signal.aborted) throw e;
      // Continue to AI diagnostics even if bandwidth measurement fails
    }
    controller.signal.throwIfAborted();
    if (suiteStatus) suiteStatus.textContent = '正在执行' + (mode === 'quick' ? '快速体检' : '深度诊断') + '（2/2 所选 AI 服务稳定性与出口检查）…';
    await runAiDiagnostics(controller.signal, { profile: mode, suiteMode: true, acknowledged });
    const bg = stopBgWatch();
    renderVerdict(bg.disturbed);
    if (suiteStatus) suiteStatus.textContent = (mode === 'quick' ? '一键快速体检' : '完整深度诊断') + (speedOk?'已完成 · 综合结论已更新。':'仅完成 AI 探测，带宽未完成。');
  } catch {
    stopBgWatch();
    controller.abort();
    if (suiteStatus) suiteStatus.textContent = '综合诊断已停止或中断。';
  } finally {
    clearTimeout(watchdog);
    $('target').value=priorTarget;
    $('mode').value = prevSpeedMode;
    if (profileEl) profileEl.value = prevAiProfile;
    active = null;
    setRunning(null);
    refreshClaudeReminder();
    showMode();
    closeAllPeers();
  }
}

function closeAllPeers() {
  for (const peer of openPeers) {
    try { peer.close(); } catch { /* ignore */ }
  }
  openPeers.clear();
}

function updateTargetSummary(){
  refreshClaudeReminder();
  $('cadence-note').hidden=!includesClaude();
  const el=optEl('target-summary');
  if(el) el.textContent='检测目标 · '+selectedTargetIds.size+'/8　'+AI_TARGETS.filter(t=>selectedTargetIds.has(t.id)).map(t=>t.name).join('、');
}
function renderAiTargetPicks() {
  updateTargetSummary();
  const host = optEl('ai-target-picks');
  if (!host) return;
  host.replaceChildren(...AI_TARGETS.map(t => {
    const label = node('label', undefined, 'ai-pick');
    const cb = node('input');
    cb.type = 'checkbox';
    cb.checked = selectedTargetIds.has(t.id);
    cb.value = t.id;
    cb.addEventListener('change', () => {
      if (cb.checked) selectedTargetIds.add(t.id);
      else {
        if (selectedTargetIds.size <= 1) { cb.checked = true; return; }
        selectedTargetIds.delete(t.id);
      }
      updateTargetSummary();
      try {localStorage.setItem('network-targets-v3', JSON.stringify([...selectedTargetIds]));} catch { /* session only */ }
    });
    const textWrap = node('span', t.name);
    textWrap.append(node('small', t.layerLabel));
    label.append(cb, textWrap);
    return label;
  }));
}

// ============================================================================
// Event Bindings & Bootstrap
// ============================================================================

$('settings').addEventListener('submit', event => { event.preventDefault(); start(); });
$('stop').addEventListener('click', () => { active?.abort(); closeAllPeers(); });
$('mode').addEventListener('change', showMode);
$('target').addEventListener('change', showMode);
$('cn-confirm').addEventListener('change', renderDomestic);
$('cn-save').addEventListener('click', () => start(true));
$('copy').addEventListener('click', () => copyHistory());
$('copy-all').addEventListener('click', () => copyHistory(true));
$('baseline-confirm').addEventListener('change', renderBaseline);
$('save-baseline').addEventListener('click', saveBaseline);
for (const id of sides) $(id).addEventListener('change', () => {
  pinnedPair = { reference: $('reference').value, candidate: $('candidate').value };
  compareHistory();
});
$('recent-pair').addEventListener('click', () => {
  pinnedPair = null;
  renderComparison();
  $('reference').focus();
});

optEl('suite-quick')?.addEventListener('click', () => runFullSuite('quick'));
optEl('suite-deep')?.addEventListener('click', () => runFullSuite('deep'));
optEl('suite-stop')?.addEventListener('click', () => { active?.abort(); closeAllPeers(); });

optEl('forget-label')?.addEventListener('click',()=>{
  if(active)return;
  nodePresets=nodePresets.filter(x=>x!==$('label').value.trim());
  try{localStorage.setItem(PRESET_KEY,JSON.stringify(nodePresets));}catch{}
  renderNodePresets();
});
$('label').addEventListener('input',renderNodePresets);
optEl('node-preset-add')?.addEventListener('click', () => {
  const val = $('label').value.trim().slice(0, 60);
  if (!val) { $('label').focus(); return; }
  if (!nodePresets.includes(val)) {
    nodePresets = [val, ...nodePresets].slice(0, 10);
    try { localStorage.setItem(PRESET_KEY, JSON.stringify(nodePresets)); } catch { /* ignore */ }
  }
  renderNodePresets();
});

optEl('privacy-mask')?.addEventListener('change', () => {
  privacyMaskOn = Boolean((/** @type {HTMLInputElement} */ ($('privacy-mask'))).checked);
  showIdentity(lastDisplayedIdentity.before, lastDisplayedIdentity.after, lastDisplayedIdentity.final);
  renderBaseline();
  render();
  renderEgressAndPrivacyTables();
});

optEl('fast-ai')?.addEventListener('click',()=>{
  if(active)return;
  const depth=$('ai-profile');
  const previous=depth.value;
  depth.value='quick';
  depth.dispatchEvent(new Event('change'));
  $('ai-run').click();
  if($('claude-reminder').hasAttribute('open')){
    $('claude-reminder').addEventListener('close',()=>{
      if(/** @type {HTMLDialogElement} */ ($('claude-reminder')).returnValue!=='continue'){
        depth.value=previous;
        depth.dispatchEvent(new Event('change'));
      }
    },{once:true});
  }
});
$('ai-run').addEventListener('click', async () => {
  if (active) return;
  if(!await confirmClaudeRepeat() || active)return;
  const acknowledged=lastClaudeRequest();
  const controller = active = new AbortController();
  refreshClaudeReminder();
  resetBgWatch();
  setRunning('ai');
  startPresentation();
  $('ai').scrollIntoView({block:'start'});
  optEl('ai-stop')?.focus({ preventScroll: true });
  $('ai-results').hidden = false;
  for (const id of ['ai-route', 'ai-stun', 'ai-detail', 'ai-repeat', 'ai-delta']) $(id).textContent = '';

  const watchdog = setTimeout(() => controller.abort(), 240000);
  try {
    await runAiDiagnostics(controller.signal,{acknowledged});
  } catch {
    stopBgWatch();
    const cancelled = controller.signal.aborted;
    controller.abort();
    $('ai-status').textContent = (cancelled ? '已停止' : '检测中断') + ' · 未保存本次结果';
  } finally {
    clearTimeout(watchdog);
    active = null;
    closeAllPeers();
    const focused = document.activeElement === optEl('ai-stop');
    setRunning(null);
    refreshClaudeReminder();
    $('ai-run').textContent = '再次检测';
    if (focused) $('ai-run').focus({ preventScroll: true });
  }
});

optEl('ai-stop')?.addEventListener('click', () => { active?.abort(); closeAllPeers(); });
optEl('ai-csv')?.addEventListener('click', () => {
  if (!lastAiRows.length) return;
  downloadTextFile('AI-connection-' + Date.now() + '.csv', buildSanitizedCsv(lastAiRows), 'text/csv;charset=utf-8');
});
optEl('ai-md')?.addEventListener('click', () => {
  if (!lastAiReportObj) return;
  downloadTextFile('network-diagnosis-' + Date.now() + '.md', buildSanitizedMarkdown(lastAiReportObj), 'text/markdown;charset=utf-8');
});
optEl('ai-json')?.addEventListener('click', () => {
  if (!lastAiReportObj) return;
  downloadTextFile('network-diagnosis-' + Date.now() + '.json', buildSanitizedJson(lastAiReportObj), 'application/json;charset=utf-8');
});
$('ai-clear').addEventListener('click', () => {
  if (!window.confirm('清除本机的 AI 检测记录？普通测速历史会保留。')) return;
  try {
    localStorage.removeItem(AI_KEY);
    localStorage.removeItem(AI_KEY + '-salt');
    aiHistory = [];
    renderAiHistory();
    $('ai-delta').textContent = '';
    $('ai-status').textContent = '已清除检测记录';
  } catch { $('ai-status').textContent = '未能清除，请检查浏览器存储权限'; }
});

function revealPrivacy(){
  if(window.location?.hash==='#privacy-tests') /** @type {HTMLDetailsElement} */ ($('privacy-tests')).open=true;
}
window.addEventListener('hashchange',revealPrivacy);
revealPrivacy();
window.addEventListener('pagehide', () => {
  clearTimeout(reminderTimer);
  const dialog=/** @type {HTMLDialogElement|null} */ (optEl('claude-reminder'));
  if(dialog?.open)dialog.close('cancel'); active?.abort(); closeAllPeers(); });
window.addEventListener('storage', e => {
  if (e.key === CN_KEY || e.key === null) renderDomestic();
  if (e.key === BASE_KEY || e.key === null) { baseline = readBaseline(); renderBaseline(); }
  if (e.key === KEY || e.key === null) {
    try { history = [...unsavedRecords, ...readHistory()].slice(0, 50); render(); } catch { /* Keep this tab usable. */ }
  }
  if (e.key === AI_KEY || e.key === null) { loadAiHistory(); renderAiHistory(); }
});

try { history = readHistory(); } catch { persistence = false; }
baseline = readBaseline();
loadAiHistory();
loadNodePresets();
renderAiTargetPicks();
renderNodePresets();
renderDomestic();
renderBaseline();
showMode();
render();
renderAiHistory();
if (!persistence) $('copy-status').textContent = '本地历史暂不可用，测速后可复制记录保存。';

import {draft, createBatches, commitBatch, listBatches, snapshot, findChoice} from './batch-store.js?v=2';
import {canonicalPost} from './instagram-links.js';
import {parseLinks} from '../wechat/core.js';

const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});
const editor = $('editor');
let batches = [], current, mode, preview, blocked=false, busy=false;
let pending=Promise.resolve(), writing=0, staged=null;
function text(id, value) { $(id).textContent=value; }
function message(value,error=false) {
  text('feedback',value);
  $('feedback').classList.toggle('error',error);
}
function report(error) {
  message(error?.message?.includes('另一页') ? error.message :
    '无法访问本机批次。请检查浏览器存储权限和剩余空间，或使用一次性工具。',true);
}
function button(label, fn) {
  const b=document.createElement('button');
  b.type='button';
  b.textContent=label;
  b.onclick=fn;
  return b;
}
function closeRail() {
  $('rail').classList.remove('open');
  $('menu').setAttribute('aria-expanded','false');
}
$('menu').onclick=()=>{
  const open=$('rail').classList.toggle('open');
  $('menu').setAttribute('aria-expanded',String(open));
  if(open) ($('filter').hidden?$('rail').querySelector('.brand'):$('filter')).focus();
};
function showLedger(show) {
  closeRail();
  $('ledger').hidden=!show;
  $('current').hidden=show||!current;
  $('blank').hidden=show||!!current;
  $('open-tasks').setAttribute('aria-pressed',String(!show));
  $('open-log').setAttribute('aria-pressed',String(show));
  if (!show) return;
  const rows=batches.flatMap(b=>b.exports.map(log=>({b,log}))).sort((a,b)=>b.log.at-a.log.at);
  $('records').replaceChildren(...rows.map(({b,log})=>{
    const row=button(`${date.format(log.at)}　${b.title}　·　${log.count} 张${log.partial?'（部分）':''}`,()=>switchTo(b));
    row.className='record';
    return row;
  }));
  if(!rows.length) text('records','暂时没有导出记录。');
}
$('open-tasks').onclick=()=>showLedger(false);
$('open-log').onclick=()=>showLedger(true);

async function switchTo(batch) {
  if(busy) {showLedger(false);return message('当前任务仍在处理，请先停止或等它结束。',true);}
  await pending;
  if(current?.id===batch.id) { showLedger(false);return; }
  if(blocked && !confirm('当前修改未保存，仍要离开吗？'))return;
  blocked=false;
  history.replaceState(null,'','#id='+encodeURIComponent(batch.id));
  location.reload();
}
function list() {
  const empty=!batches.length;
  for(const id of ['create','create-small','open-tasks','recent'])$(id).hidden=empty;
  $('open-log').hidden=!batches.some(b=>b.exports.length);
  $('filter').hidden=document.querySelector('label[for=filter]').hidden=batches.length<2;
  if($('filter').hidden)$('filter').value='';
  if(!current && !empty){
    text('empty-title','选择批次继续');
    text('empty-help','从本机批次列表打开已有内容，或新建一组链接。');
  }else if(empty){
    text('empty-title','把链接存成批次');
    text('empty-help','粘贴照片或文章链接，下次用这个浏览器继续挑图或存档。');
  }
  const term=$('filter').value.toLowerCase().trim();
  const matches=batches.filter(b=>[b.title,...b.urls].some(s=>s.toLowerCase().includes(term)));
  const focused=document.activeElement?.dataset.batch;
  $('recent').replaceChildren(...matches.map(b=>{
    const row=button(b.title,()=>switchTo(b));
    row.dataset.batch=b.id;
    row.setAttribute('aria-current',String(b.id===current?.id));
    const meta=document.createElement('small');
    meta.textContent=(b.kind==='photos'?b.urls.length+' 帖':b.urls.length+' 篇')+' · '+date.format(b.updated);
    row.append(meta);
    if(focused===b.id) queueMicrotask(()=>row.focus({preventScroll:true}));
    return row;
  }));
  if(!matches.length) text('recent',term?'没有匹配的批次':'还没有本机批次');
}
$('filter').oninput=list;
function saveSelection() {
  if(!current || blocked)return;
  writing++;
  message('正在保存到本机…');
  pending=pending.then(async()=>{
    if(blocked)return;
    const saved=await commitBatch(current);
    current.revision=saved.revision;
    current.updated=saved.updated;
    list();
    if(writing===1)message('已保存到本机 · '+date.format(saved.updated));
  }).catch(error=>{blocked=true;report(error)}).finally(()=>{writing--});
}
window.addEventListener('beforeunload',event=>{
  if(writing||blocked||busy){event.preventDefault();event.returnValue=true;}
});

function importLinks() {
  const photos=new Set(),articles=new Set();
  const rawText=$('urls').value.trim();
  const links=rawText.match(/https?:\/\/[^\s<>\[\]()，。；！？、：”’」』》]+/gi)||[];
  if(rawText&&(!links.length||links.length!==(rawText.match(/https?:\/\//ig)||[]).length))throw Error('请检查粘贴的链接是否完整。');
  for(const raw of links){
    const article=parseLinks(raw);
    if(article.length===1 && /^https?:\/\/mp\.weixin\.qq\.com\//i.test(raw))articles.add(article[0]);
    else photos.add(canonicalPost(raw));
  }
  if(photos.size>10||articles.size>100)throw Error('最多 10 帖照片和 100 篇文章。');
  if([...articles].join('\n').length>100000)throw Error('文章链接过长，请分批添加。');
  return [[...photos],[...articles]];
}
function suggestName(posts=0,articles=0) {
  const label=posts&&articles?'素材':posts?'照片':articles?'文章':'批次';
  return label+' · '+date.format(Date.now());
}
$('urls').oninput=()=>{
  try{
    const [posts,articles]=importLinks();
    $('title').placeholder=suggestName(posts.length,articles.length);
    text('counts',[posts.length?posts.length+' 帖照片':'',articles.length?articles.length+' 篇文章':''].filter(Boolean).join('，')+(posts.length&&articles.length?' · 自动分成两个批次':''));
    text('problem','');
  }catch(error){text('counts',error.message);text('problem','');}
};
function edit(next) {
  if(busy)return message('请先完成或停止当前任务。',true);
  if(blocked && next!=='copy')return message('本页有未保存的更改，请先另存副本。',true);
  mode=next;
  closeRemoval();
  closeRail();
  $('title').required=mode!=='new';
  $('title').placeholder=mode==='new'?suggestName():'请输入名称';
  text('name-hint',mode==='new'?'批次名称（可选）':'批次名称');
  text('editor-heading',{new:'新建批次',copy:'另存副本',rename:'修改名称'}[mode]);
  $('title').value=mode==='new'?'':mode==='copy'?current.title.slice(0,57)+' 副本':current.title;
  $('source-fields').hidden=mode!=='new';
  $('urls').value='';
  text('problem','');text('counts','最多 10 帖照片和 100 篇文章。');
  editor.showModal();
  $(mode==='new'?'urls':'title').focus();
}
for(const id of ['create','create-small','first']) $(id).onclick=()=>edit('new');
$('rename').onclick=()=>edit('rename');
$('copy-batch').onclick=()=>edit('copy');
for(const el of document.querySelectorAll('.cancel'))el.onclick=()=>el.closest('dialog').close();
$('new-form').onsubmit=async event=>{
  event.preventDefault();
  const title=$('title').value.trim()||(mode==='new'?$('title').placeholder:'');
  if(!title)return text('problem','请输入批次名称。');
  $('confirm').disabled=true;
  try {
    await pending;
    if(mode==='rename'){
      if(blocked)throw Error('请先另存副本，再修改名称。');
      current.title=title;
      text('batch-name',title);
      editor.close();saveSelection();return;
    }
    let saved;
    if(mode==='copy'){
      saved=await commitBatch({...draft(title,current.kind,current.urls),selections:staged?.selections??current.selections,urls:staged?.urls??current.urls});
      blocked=false;
    }else{
      const [photos,articles]=importLinks();
      if(!photos.length&&!articles.length) throw Error('请粘贴有效的公开链接。');
      const separate=photos.length && articles.length;
      const created=[];
      if(photos.length)created.push(draft(separate?title.slice(0,55)+' · 照片':title,'photos',photos));
      if(articles.length)created.push(draft(separate?title.slice(0,55)+' · 文章':title,'articles',articles));
      saved=(await createBatches(created))[0];
    }
    editor.close();
    switchTo(saved);
  }catch(error){text('problem',error instanceof DOMException?'本机写入失败，请检查存储权限与可用空间。':error.message);}
  finally{$('confirm').disabled=false;}
};
let removed=null;
function closeRemoval(focus=false){
  $('remove-panel').hidden=true;
  $('forget').setAttribute('aria-expanded','false');
  if(focus)$('forget').focus();
}
function allowRemoval(){
  if(!current || busy || writing || blocked || staged){
    message(busy||writing?'请先等待正在进行的任务结束。':'还有改动未保存，请先保存或另存副本。',true);
    return false;
  }
  return true;
}
$('forget').onclick=()=>{
  if(!$('remove-panel').hidden)return closeRemoval(true);
  if(!allowRemoval())return;
  text('remove-question','移除「'+current.title+'」？');
  $('remove-panel').hidden=false;
  $('forget').setAttribute('aria-expanded','true');
  $('keep').focus();
};
$('keep').onclick=()=>closeRemoval(true);
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape' || document.querySelector('dialog[open]'))return;
  if(!$('remove-panel').hidden)closeRemoval(true);
  else if($('rail').classList.contains('open')){closeRail();$('menu').focus();}
});
$('confirm-remove').onclick=async()=>{
  if($('remove-panel').hidden||!allowRemoval())return;
  busy=true;
  $('current').inert=true;
  try{
    removed=await commitBatch(current,true);
    batches=batches.filter(b=>b.id!==removed.id);
    current=undefined;
    history.replaceState(null,'',location.pathname);
    closeRemoval();
    list();showLedger(false);message('');
    text('removed-note','已移除「'+removed.title+'」。离开本页前可以撤销。');
    $('removed').hidden=false;
    $('recover').focus();
  }catch(error){report(error);}
  finally{busy=false;$('current').inert=false;}
};
$('dismiss').onclick=()=>{
  if(busy)return;
  removed=null;$('removed').hidden=true;$('first').focus();
};
$('recover').onclick=async()=>{
  if(!removed||busy)return;
  busy=true;
  $('recover').disabled=true;
  try{
    const restored=await commitBatch(removed,false,true);
    removed=null;
    current=restored;
    batches.unshift(restored);
    $('removed').hidden=true;
    $('filter').value='';
    history.replaceState(null,'','#id='+encodeURIComponent(restored.id));
    list();showLedger(false);
    message('已恢复「'+restored.title+'」，已保存到本机。');
    $('rename').focus({preventScroll:true});
  }catch(error){report(error);}
  finally{busy=false;$('recover').disabled=false;}
};

function inspect(entry) {
  preview=entry;
  const img=entry.input.closest('label').querySelector('img');
  if($('preview').src!==img.src)$('preview').src=img.src;
  $('preview').alt=img.alt;
  text('position',entry.code+' · 原帖第 '+entry.index+' 张');
  text('dimensions',entry.width&&entry.height?entry.width+' × '+entry.height+' px':'原图尺寸未知');
  text('toggle',entry.input.checked?'从选择中移出':'选入此照片');
  $('one').disabled=entry.button.disabled;
  $('toggle').disabled=entry.input.disabled;
  $('choose').hidden=true;$('details').hidden=false;
}
$('enlarge').onclick=()=>{
  $('full').src=$('preview').src;
  $('full').alt=$('preview').alt;
  $('lightbox').showModal();
};
$('toggle').onclick=()=>preview.input.click();
$('one').onclick=()=>preview.button.click();

function installPhotos() {
  // The regular downloader owns all network and download state.
  // This optional adapter only persists the user's local choices.
  $('posts').before($('filters').content);
  let entries=[];
  $('restore-source').onclick=()=>{ if(!busy)location.reload(); };
  $('accept-source').onclick=()=>{
    if(busy || blocked || !staged || !confirm('用当前清单和勾选替换原内容？要保留两份，请取消后选择“另存副本”。'))return;
    current.urls=staged.urls;
    current.selections=staged.selections;
    staged=null;
    $('review-source').hidden=true;
    saveSelection();
    $('photos').refreshActions();
  };
  function filterPhotos(){
    const scope=$('scope').value;
    const term=$('query').value.toLowerCase().trim();
    const visible=entries.filter(entry=>{
      const card=entry.input.closest('.photo-card');
      const matches=scope==='all' || (scope==='picked' && entry.input.checked) ||
        (scope==='left' && !entry.input.checked) ||
        (scope==='missing' && entry.missing);
      card.hidden=!matches || !entry.key.includes(term);
      return !card.hidden;
    });
    $('view-options').hidden=!entries.length;
    if(!entries.length){$('details').hidden=true;$('choose').hidden=false;}
    const active=scope!=='all'||Boolean(term);
    $('select-visible').hidden=!active;
    $('select-visible').disabled=busy||!visible.some(e=>!e.input.checked);
    const hidden=entries.filter(e=>e.input.checked&&e.input.closest('.photo-card').hidden).length;
    if(staged)$('download').disabled=true;
    if(active && hidden && !busy) {
      const title=$('download').textContent.split(' · 含隐藏')[0];
      $('download').textContent=title+' · 含隐藏 '+hidden+' 张';
    } else if(!active || !hidden) $('download').textContent=$('download').textContent.split(' · 含隐藏')[0];
    text('visible-count',active?(visible.length?'显示 '+visible.length+' 张':'没有匹配的照片')+
      ' · 筛选仅影响预览，全选和下载仍按整个批次处理。':'');
    if(visible.length)inspect(visible.includes(preview)?preview:visible[0]);
    else{$('details').hidden=true;$('choose').hidden=false;preview=null;}
    text('choose',entries.length?'请更改筛选条件。':'读取后，点击「查看」核对照片尺寸和原帖序号。');
  }
  $('scope').onchange=$('query').oninput=filterPhotos;
  $('compact').onclick=()=>{
    const active=$('posts').classList.toggle('compact');
    $('compact').setAttribute('aria-pressed',String(active));
  };
  $('photos').restore=(url,entries,restore)=>{
    const prior=current.selections[url];
    let changed=false;
    for(const entry of entries){
      if(prior && restore){
        const match=findChoice(prior,snapshot(entry));
        if(!match)changed=true;
        entry.input.checked=match?.checked ?? false;
        entry.missing=Boolean(match?.missing);
        if(entry.missing)entry.progress.textContent='待补存';
      }
      const img=entry.input.closest('label').querySelector('img');
      entry.key=[entry.code,img.alt,String(entry.index).padStart(2,'0')].join(' ').toLowerCase();
      const inspectButton=button('查看',()=>{
        inspect(entry);
        if(matchMedia('(max-width:1110px)').matches)$('enlarge').click();
      });
      inspectButton.className='inspect';
      inspectButton.setAttribute('aria-label','查看 '+entry.code+' 第 '+entry.index+' 张');
      entry.button.parentNode.append(inspectButton);
    }
    return changed || Boolean(prior && prior.length!==entries.length);
  };
  $('photos').sync=(tasks,phase)=>{
    if(!current)return;
    busy=phase!=='idle';
    entries=tasks.flatMap(t=>t.photos);
    if(busy||!tasks.length){filterPhotos();return;}
    let changed=false;
    const selections={};
    for(const task of tasks){
      const picks=task.photos.length?task.photos.map(snapshot):current.selections[task.url];
      if(picks)selections[task.url]=picks;
    }
    const urls=tasks.map(t=>t.url);
    const removes=current.urls.some(url=>!urls.includes(url));
    const hasResult=tasks.some(t=>t.state==='done');
    const changedUrls=JSON.stringify(urls)!==JSON.stringify(current.urls);
    // Keep an edited source list separate until the user can review real results.
    staged=(removes || (changedUrls && !hasResult)) ? {urls,selections} : null;
    $('review-source').hidden=!staged;
    if(staged)message('新清单尚未保存，原批次仍在本机。');
    else if(!blocked&&!writing)message('已保存到本机 · '+date.format(current.updated));
    $('accept-source').hidden=!hasResult;
    $('review-message').textContent=hasResult?'原清单仍保留。确认替换或另存副本后再导出。':'新帖尚未读成功，原清单和选择仍在本机。';
    filterPhotos();
    if(staged)return;
    if(JSON.stringify(selections)!==JSON.stringify(current.selections)||
       JSON.stringify(urls)!==JSON.stringify(current.urls)){
      current.urls=urls;
      current.selections=selections;
      changed=true;
    }
    if(changed)saveSelection();
  };
  $('photos').record=(count,partial)=>{
    current.exports.unshift({at:Date.now(),count,partial});
    saveSelection();
  };
  $('links').value=current.urls.join('\n');
  $('link-form').addEventListener('submit',event=>{
    if(blocked){
      event.preventDefault();
      event.stopImmediatePropagation();
      message('当前批次在另一页已修改或无法保存，请先另存副本。',true);
    }
  },true);
  $('photos').hidden=false;
}

async function start(){
  try {
    batches=await listBatches();
  } catch(error) {
    $('blank').hidden=false;
    $('first').disabled=$('open-log').disabled=$('open-tasks').disabled=true;
    $('filter').disabled=true;
    const blank=$('blank');
    blank.querySelector('h1').textContent='本机批次暂不可用';
    blank.querySelector('p').textContent='可以先使用一次性工具，恢复存储权限后刷新此页。';
    report(error);
    return;
  }
  if(location.hash==='#import'){
    let links;
    try {
      links=sessionStorage.getItem('toolbox-import');
      sessionStorage.removeItem('toolbox-import');
    } catch { /* The empty editor still supports manual input. */ }
    history.replaceState(null,'',location.pathname);
    edit('new');
    $('urls').value=links||'';
    $('urls').dispatchEvent(new Event('input'));
  }
  const id=new URLSearchParams(location.hash.slice(1)).get('id');
  current=id?batches.find(item=>item.id===id):batches[0];
  list();showLedger(false);
  $('create').disabled=$('create-small').disabled=false;
  if(current && !id) history.replaceState(null,'','#id='+encodeURIComponent(current.id));
  if(!current)return message(id?'找不到这个本机批次，请从列表选择。':'',!!id);
  message('本机保存 · '+date.format(current.updated));
  text('batch-name',current.title);
  if(current.kind==='articles'){
    $('articles').hidden=false;
    text('subtitle',current.urls.length+' 篇 · 公众号链接清单');
    $('go-archive').href='/wechat/#batch='+encodeURIComponent(current.id);
    for(const url of current.urls){
      const li=document.createElement('li');
      li.textContent=url;$('article-list').append(li);
    }
  }else{
    text('subtitle','Instagram 照片 · 读取后自动保存来源与选择');
    installPhotos();
    await import('./instagram.js?v=16');
  }
}
start().catch(error=>{
  console.error('批次工作台初始化失败',error);
  message('工作台加载失败，已保存的内容仍在本机。请刷新重试。',true);
});

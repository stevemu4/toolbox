import {draft, createBatches, commitBatch, listBatches, snapshot, findChoice} from './batch-store.js';
import {canonicalPost} from './instagram-links.js';
import {parseLinks} from '../wechat/core.js';

const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});
const editor = $('editor');
let batches = [], current, mode, preview, blocked=false, busy=false;
let pending=Promise.resolve(), writing=0;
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
  if(open) $('filter').focus();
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
  for(const raw of $('urls').value.trim().split(/\s+/).filter(Boolean)){
    const article=parseLinks(raw);
    if(article.length===1 && /^https?:\/\/mp\.weixin\.qq\.com\//.test(raw))articles.add(article[0]);
    else photos.add(canonicalPost(raw));
  }
  if(photos.size>10||articles.size>100)throw Error('最多 10 帖照片和 100 篇文章。');
  if([...articles].join('\n').length>100000)throw Error('文章链接过长，请分批添加。');
  return [[...photos],[...articles]];
}
$('urls').oninput=()=>{
  try{
    const [posts,articles]=importLinks();
    text('counts',`去重后 · ${posts.length} 帖照片，${articles.length} 篇文章`);
    text('problem','');
  }catch{ text('counts','请按每行一条粘贴，检查链接格式和数量。'); }
};
function edit(next) {
  if(busy)return message('请先完成或停止当前任务。',true);
  if(blocked && next!=='copy')return message('本页有未保存的更改，请先另存副本。',true);
  mode=next;
  text('editor-heading',{new:'新建批次',copy:'另存副本',rename:'修改名称'}[mode]);
  $('title').value=mode==='new'?'':mode==='copy'?current.title.slice(0,57)+' 副本':current.title;
  $('source-fields').hidden=mode!=='new';
  $('urls').value='';
  text('problem','');text('counts','最多 10 帖照片和 100 篇文章。');
  editor.showModal();
  $('title').focus();
}
for(const id of ['create','create-small','first']) $(id).onclick=()=>edit('new');
$('rename').onclick=()=>edit('rename');
$('copy-batch').onclick=()=>edit('copy');
for(const el of document.querySelectorAll('.cancel'))el.onclick=()=>el.closest('dialog').close();
$('new-form').onsubmit=async event=>{
  event.preventDefault();
  const title=$('title').value.trim();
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
      saved=await commitBatch({...draft(title,current.kind,current.urls),selections:current.selections});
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
$('forget').onclick=async()=>{
  if(busy||!confirm('移除这个批次的本机链接、选择和导出记录？已下载的文件和扩展归档将保留。'))return;
  await pending;
  try{await commitBatch(current,true);blocked=false;history.replaceState(null,'',location.pathname);location.reload();}catch(error){report(error);}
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
  function filterPhotos(){
    const scope=$('scope').value;
    const term=$('query').value.toLowerCase().trim();
    const visible=entries.filter(entry=>{
      const card=entry.input.closest('.photo-card');
      const matches=scope==='all' || (scope==='picked' && entry.input.checked) ||
        (scope==='left' && !entry.input.checked) ||
        (scope==='missing' && ['未入包','未尝试'].includes(entry.progress.textContent));
      card.hidden=!matches || !entry.key.includes(term);
      return !card.hidden;
    });
    $('view-options').hidden=!entries.length;
    const active=scope!=='all'||Boolean(term);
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
    busy=phase!=='idle';
    entries=tasks.flatMap(t=>t.photos);
    filterPhotos();
    if(busy||!tasks.length)return;
    let changed=false;
    const selections={};
    for(const task of tasks){
      const picks=task.photos.length?task.photos.map(snapshot):current.selections[task.url];
      if(picks)selections[task.url]=picks;
    }
    const urls=tasks.map(t=>t.url);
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
    await import('./instagram.js?v=12');
  }
}
start().catch(error=>{
  console.error('批次工作台初始化失败',error);
  message('工作台加载失败，已保存的内容仍在本机。请刷新重试。',true);
});

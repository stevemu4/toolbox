import {parseLinks} from './core.js';
export const ORIGIN='https://tools.auspex-ai.cn';
export const ENTRY_URL=ORIGIN+'/wechat/';
export function trusted(sender) {
  try {
    const url=new URL(sender.url);
    if(sender.origin && sender.origin!==url.origin)return false;
    if(sender.frameId!==undefined && sender.frameId!==0)return false;
    if(url.username || url.password)return false;
    return (url.origin===ORIGIN && url.pathname.startsWith('/wechat/')) || (url.origin==='http://127.0.0.1:8765' && ['/','/index.html','/wechat/','/wechat/index.html'].includes(url.pathname));
  } catch { return false; }
}
export function validate(m) {
  if(!m || m.protocol!==2 || !['ping','status','start','stop','retry','show','downloads','resume','focusArticle','downloadZip','buildZip'].includes(m.type)) throw Error('不支持的请求');
  if(['start','retry'].includes(m.type) && !/^[a-zA-Z0-9-]{16,80}$/.test(m.requestId||'')) throw Error('缺少有效请求编号');
  if(m.type==='start') {
    if(typeof m.text!=='string'||m.text.length>100000) throw Error('链接输入过长');
    const urls=parseLinks(m.text); if(!urls.length||urls.length>100) throw Error('每批需包含 1–100 个有效微信文章链接');
    return {...m,urls,options:{segments:m.options?.segments!==false,pace:m.options?.pace===900?900:450,interaction:m.options?.interaction==='review'?'review':'auto'}};
  }
  if(['stop','retry','show','resume','focusArticle','downloadZip','buildZip'].includes(m.type) && (typeof m.batchId!=='string' || !m.batchId || m.batchId.length>128)) throw Error('缺少批次编号');
  if(['resume','focusArticle'].includes(m.type) && (typeof m.token!=='string' || !m.token || m.token.length>128)) throw Error('缺少展开请求编号');
  if(m.type==='retry'&&m.scope!==undefined&&!['missing','warning'].includes(m.scope))throw Error('重试范围无效');
  if(m.type==='retry'&&m.interaction!==undefined&&!['auto','review'].includes(m.interaction))throw Error('展开方式无效');
  if(m.type==='show'&&(!Number.isInteger(m.downloadId)||m.downloadId<0))throw Error('下载编号无效');
  return m;
}

export function retryTarget(job,scope='missing'){
  return scope==='warning' ? job.status==='warning' : ['failed','stopped'].includes(job.status);
}

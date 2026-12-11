export function parseLinks(text) {
  const candidates = text.match(/https?:\/\/mp\.weixin\.qq\.com\/[^\s<>"'，。；！？、：”’」』》）】\[\]()]+/g) || [];
  return [...new Set(candidates.map(s => {
    try {
      const u = new URL(s.replace(/&amp;/g,'&').replace(/[),;]+$/,''));
      if(u.username || u.password || u.port) return null;
      if(u.hostname !== 'mp.weixin.qq.com' || !(u.pathname==='/s'||/^\/s\/[A-Za-z0-9_-]+$/.test(u.pathname))) return null;
      u.protocol='https:'; u.hash='';
      if(u.pathname === '/s') {
        const q=new URLSearchParams();
        for(const k of ['__biz','mid','idx','sn','chksm']) if(u.searchParams.has(k)) q.set(k,u.searchParams.get(k));
        if(!q.has('__biz') || !q.has('mid')) return null;
        u.search=q.toString();
      } else u.search='';
      return u.href;
    } catch {return null;}
  }).filter(Boolean))];
}
export function safeName(s) {
  return Array.from(s.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^[. ]+|[. ]+$/g,'')).slice(0,65).join('') || '未命名文章';
}
export function capturePlan(rect, segments) {
  if(!rect||!['x','y','width','height'].every(k=>Number.isFinite(rect[k]))||rect.x<0||rect.y<0||rect.width<=0||rect.height<=0)throw Error('截图区域无效');
  const out=[];
  const longOK=rect.height*2<=30000 && rect.width*rect.height*4<=70000000;
  if(longOK)out.push({name:'完整长图',clip:{...rect,scale:1}});
  if(segments || !longOK){
    let index=1;
    for(let offset=0;offset<rect.height;offset+=1800){
      out.push({name:`分段_${String(index++).padStart(3,'0')}`,clip:{...rect,y:rect.y+offset,height:Math.min(1800,rect.height-offset),scale:1}});
    }
  }
  return {out,longOK};
}

export const EXPECTED = {DdWStczG5Vk:7,DdtYCNskjZs:17};
export function completeSample(data, expected=EXPECTED[data?.code]) {
  return Number.isInteger(expected) && expected>0 && data?.complete!==false && Array.isArray(data.photos) && data.photos.length===expected && data.photos.every((p,i)=>p.index===i+1 && !p.missing && typeof p.url==='string');
}
export function validDownload(dl) {return dl.status===200&&dl.type==='image/jpeg'&&dl.bytes>0&&dl.jpeg===true&&dl.decoded===true;}

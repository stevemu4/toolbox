import {writeFile} from 'node:fs/promises';
import {probe,ROUTES} from '../lib/instagram-probe.js';
const code=process.argv[2]||'DdWStczG5Vk';
const route=process.argv[3]||'graphql-v5';
if(!ROUTES.includes(route))throw new Error('Choose one supported route');
const report=await probe(code,{runtime:`node-${process.version}-${process.platform}`,routes:[route]});
const file=`probe-${code}-${route}-${Date.now()}.json`;
await writeFile(file,JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,file},null,2));

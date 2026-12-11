import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
let html=fs.readFileSync(path.join(root,'src/index.html'),'utf8');
for(const [marker,file] of [['/*STYLE*/','style.css'],['/*MODEL*/','model.js'],['/*UI*/','ui.js']])html=html.replace(marker,()=>fs.readFileSync(path.join(root,'src',file),'utf8'));
fs.mkdirSync(path.join(root,'dist'),{recursive:true});
fs.writeFileSync(path.join(root,'dist/index.html'),html);
console.log('Built '+path.join(root,'dist/index.html'));

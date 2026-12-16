import { copyFileSync, mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repo = fileURLToPath(new URL('../', import.meta.url));
const target = join(repo, '.cloudbase-build', 'functions', 'toolbox-stats-v1');
mkdirSync(join(target,'server'), {recursive:true});
for (const name of ['index.mjs','store.mjs','package.json','package-lock.json','scf_bootstrap']) {
  copyFileSync(join(repo,'infra/cloudbase',name), join(target,name));
}
chmodSync(join(target,'scf_bootstrap'),0o755);
for (const name of ['analytics.mjs','analytics-report.mjs','request.mjs']) {
  copyFileSync(join(repo,'server',name), join(target,'server',name));
}
console.log('CloudBase function package prepared at',target);

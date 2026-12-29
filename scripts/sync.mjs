import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeZip } from '../wechat-source/extension/zip.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

async function syncFile(srcRel, dstRel) {
  const src = join(root, srcRel);
  const dst = join(root, dstRel);
  const expected = await readFile(src);
  if (check) {
    const actual = existsSync(dst) ? await readFile(dst) : null;
    if (!actual || !actual.equals(expected)) {
      throw Error(`Out of sync: ${dstRel} differs from ${srcRel}. Run "npm run sync".`);
    }
    return;
  }
  await mkdir(dirname(dst), { recursive: true });
  await writeFile(dst, expected);
}

async function syncExtensionZip() {
  const extDir = join(root, 'wechat-source/extension');
  const manifest = JSON.parse(await readFile(join(extDir, 'manifest.json'), 'utf8'));
  const folder = `wechat-archive-extension-${manifest.version}`;
  const zipRel = `public/downloads/${folder}.zip`;
  const zipPath = join(root, zipRel);
  const names = (await readdir(extDir, { withFileTypes: true }))
    .filter(e => e.isFile() && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort();
  const entries = await Promise.all(
    names.map(async name => ({
      filename: `${folder}/${name}`,
      blob: new Blob([await readFile(join(extDir, name))]),
    })),
  );
  const expected = Buffer.from(await (await makeZip(entries)).arrayBuffer());
  if (check) {
    const actual = existsSync(zipPath) ? await readFile(zipPath) : null;
    if (!actual || !actual.equals(expected)) {
      throw Error(`Out of sync: ${zipRel} does not match wechat-source/extension/. Run "npm run sync".`);
    }
    return;
  }
  await mkdir(dirname(zipPath), { recursive: true });
  await writeFile(zipPath, expected);
}

async function checkDesignTokens() {
  const shared = ['--paper', '--paper-2', '--surface', '--ink', '--ink-2', '--muted', '--faint', '--line', '--accent', '--accent-ink', '--accent-soft', '--danger'];
  const files = ['public/assets/site.css', 'public/assets/network.css', 'public/wechat/style.css'];
  const extracted = new Map();
  for (const rel of files) {
    const css = await readFile(join(root, rel), 'utf8');
    const tokens = {};
    for (const name of shared) {
      const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));
      if (!match) throw Error(`Missing shared CSS token ${name} in ${rel}`);
      tokens[name] = match[1].trim().toLowerCase();
    }
    extracted.set(rel, tokens);
  }
  const baseline = extracted.get(files[0]);
  for (const rel of files.slice(1)) {
    const current = extracted.get(rel);
    for (const name of shared) {
      if (current[name] !== baseline[name]) {
        throw Error(`CSS token drift for ${name}: ${files[0]} has ${baseline[name]}, ${rel} has ${current[name]}`);
      }
    }
  }
}

function checkNoOrphans() {
  const forbidden = [
    'public/assets/toolcase.webp',
    'public/downloads/wechat-archive-extension-2.4.0.zip',
  ];
  for (const rel of forbidden) {
    if (existsSync(join(root, rel))) {
      throw Error(`Orphaned static asset found: ${rel}`);
    }
  }
}

await syncFile('wechat-source/extension/core.js', 'wechat-source/web/core.js');
for (const file of ['app.js', 'config.js', 'core.js', 'style.css', 'workspace.js']) {
  await syncFile(`wechat-source/web/${file}`, `public/wechat/${file}`);
}
// The hosted copy of the archive page adds local batch import and analytics.
const archiveSource=await readFile(join(root,'wechat-source/web/index.html'),'utf8');
const archivePage=archiveSource.replaceAll('https://tools.auspex-ai.cn/','/')
  .replace('</head>', '  <script defer src="/assets/analytics.js?v=6"></script>\n</head>')
  .replace('<label for="links">','<div id="import-batch" hidden role="status"></div>\n        <label for="links">')
  .replace('</body>', '<script type="module" src="/assets/bring-articles.js"></script>\n</body>');
const archiveTarget=join(root,'public/wechat/index.html');
if(check){
  if(await readFile(archiveTarget,'utf8')!==archivePage)throw Error('Out of sync: article archive page');
}else await writeFile(archiveTarget,archivePage);
// The single-purpose downloader has no workbench. Add the save action only on the main site.
const quickSource=await readFile(join(root,'utilities/instagram-downloader/public/instagram/index.html'),'utf8');
const quickPage=quickSource.replace('<div id="posts"></div>',
  '<button type="button" class="secondary" id="save-selection" disabled>保存到本机</button><p id="saved-selection" role="status"></p><div id="posts"></div>')
  .replace('</body>', '<script type="module" src="/assets/save-selection.js?v=2"></script>\n</body>');
const quickTarget=join(root,'public/instagram/index.html');
if(check){
  if(await readFile(quickTarget,'utf8')!==quickPage)throw Error('Out of sync: quick photo page');
}else await writeFile(quickTarget,quickPage);
for (const name of ['assets/instagram.css', 'assets/instagram.js', 'assets/instagram-links.js', 'assets/instagram-analytics.js', 'assets/photo-zip.js']) {
  await syncFile('utilities/instagram-downloader/public/' + name, 'public/' + name);
}
await syncExtensionZip();
execFileSync(
  process.execPath,
  ['utilities/connection-speed/build.mjs', ...(check ? ['--check'] : [])],
  { cwd: root, stdio: 'inherit' },
);
await checkDesignTokens();
checkNoOrphans();


// Keep the live downloader controls identical in quick and batch modes.
const [template, page] = await Promise.all(['scripts/batches.html', 'public/instagram/index.html']
  .map(file => readFile(join(root, file), 'utf8')));
const from = page.indexOf('<div class="workspace">');
const to = page.indexOf('<details class="instructions">',from);
if(from < 0 || to < from || template.split('<!-- PHOTO_WORKSPACE -->').length !== 2)
  throw Error('Cannot locate downloader controls for workbench');
const target = join(root, 'public/batches/index.html');
const html = template.replace('<!-- PHOTO_WORKSPACE -->', () => page.slice(from,to).trimEnd());
if(check) {
  if(await readFile(target,'utf8') !== html) throw Error('Out of sync: batch workspace. Run npm run sync.');
} else {
  await mkdir(dirname(target), {recursive:true});
  await writeFile(target,html);
}
console.log(check ? 'All synchronized assets and design tokens verified.' : 'Synchronized WeChat web/extension ZIP and standalone speed test.');

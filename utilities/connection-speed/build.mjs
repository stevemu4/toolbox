import { readFile, writeFile } from 'node:fs/promises';

const file = name => new URL(name, import.meta.url);
const [page, css, js, favicon] = await Promise.all([
  readFile(file('../../public/network/index.html'), 'utf8'),
  readFile(file('../../public/assets/network.css'), 'utf8'),
  readFile(file('../../public/assets/network.js'), 'utf8'),
  readFile(file('../../public/favicon.svg')),
]);

function replaceOnce(input, pattern, replacement, label) {
  let hits = 0;
  const output = input.replace(pattern, (...args) => {
    hits++;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  if (hits !== 1) throw Error(`Expected 1 match for ${label}, found ${hits}`);
  return output;
}

const safeCss = css.replace(/<\/style/gi, '<\\/style');
const safeJs = js.replace(/<\/script/gi, '<\\/script');

// Keep the downloadable, server-free edition in sync without contacting the site on load.
let standalone = page;
standalone = replaceOnce(standalone, /^[ \t]*<link rel="icon" href="\/favicon\.svg"[^>]*>\r?\n/m, '', 'favicon link');
standalone = replaceOnce(standalone, /<link rel="stylesheet" href="\/assets\/network\.css(?:\?[^"]*)?">/, () => '<style>\n' + safeCss + '</style>', 'network.css');
standalone = replaceOnce(standalone, /^[ \t]*<script defer src="\/assets\/analytics\.js(?:\?[^"]*)?"><\/script>\r?\n/m, '', 'analytics.js');
standalone = replaceOnce(standalone, /^[ \t]*<script defer src="\/assets\/network\.js(?:\?[^"]*)?"><\/script>\r?\n/m, '', 'network.js');
standalone = replaceOnce(standalone, /src="\/favicon\.svg"/, () => 'src="data:image/svg+xml;base64,' + favicon.toString('base64') + '"', 'favicon img');
standalone = standalone.replaceAll('href="/"', 'href="https://tools.auspex-ai.cn/"');
standalone = replaceOnce(standalone, /href="\/privacy\/"/, 'href="https://tools.auspex-ai.cn/privacy/"', 'privacy link');
standalone = replaceOnce(standalone, /<\/body>/, () => '<script>\n' + safeJs + '</script>\n</body>', 'closing body');

if (/\/assets\/(analytics|network)\.(js|css)/.test(standalone)) {
  throw Error('Standalone build still contains remote asset references.');
}

const destination = file('index.html');
if (process.argv.includes('--check')) {
  if (await readFile(destination, 'utf8') !== standalone) {
    throw Error('Run node utilities/connection-speed/build.mjs to update the standalone edition.');
  }
} else {
  await writeFile(destination, standalone);
}

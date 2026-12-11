import { readFile, writeFile } from 'node:fs/promises';

const file = name => new URL(name, import.meta.url);
const [page, css, js, favicon] = await Promise.all([
  readFile(file('../../public/network/index.html'), 'utf8'),
  readFile(file('../../public/assets/network.css'), 'utf8'),
  readFile(file('../../public/assets/network.js'), 'utf8'),
  readFile(file('../../public/favicon.svg')),
]);

// Keep the downloadable, server-free edition in sync without contacting the site on load.
const standalone = page
  .replace('  <link rel="icon" href="/favicon.svg" type="image/svg+xml">\n', '')
  .replace('<link rel="stylesheet" href="/assets/network.css">', () => '<style>\n' + css + '</style>')
  .replace('  <script defer src="/assets/analytics.js"></script>\n', '')
  .replace('  <script defer src="/assets/network.js"></script>\n', '')
  .replace('src="/favicon.svg"', () => 'src="data:image/svg+xml;base64,' + favicon.toString('base64') + '"')
  .replaceAll('href="/"', 'href="https://tools.auspex-ai.cn/"')
  .replace('href="/privacy/"', 'href="https://tools.auspex-ai.cn/privacy/"')
  .replace('</body>', () => '<script>\n' + js + '</script>\n</body>');

const destination = file('index.html');
if (process.argv.includes('--check')) {
  if (await readFile(destination, 'utf8') !== standalone) {
    throw Error('Run node utilities/connection-speed/build.mjs to update the standalone edition.');
  }
} else {
  await writeFile(destination, standalone);
}

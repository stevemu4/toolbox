import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

const execFileAsync = promisify(execFile);
const rawOrigin = process.argv[2], output = process.argv[3];
if (!rawOrigin?.startsWith('https://') || !output) throw Error('Usage: node scripts/verify-live.mjs https://domain output.json');
const origin = rawOrigin.replace(/\/+$/, '');
const hash = b => createHash('sha256').update(b).digest('hex');
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

const files = walk('dist');
const results = new Array(files.length);
const resolveArgs = process.env.VERIFY_RESOLVE_IP ? ['--resolve', `${new URL(origin).hostname}:443:${process.env.VERIFY_RESOLVE_IP}`] : [];
let cursor = 0;

await Promise.all(Array.from({ length: Math.min(6, files.length) }, async () => {
  while (cursor < files.length) {
    const index = cursor++;
    const file = files[index];
    const rel = relative('dist', file).split(sep).join('/');
    const pathname = '/' + rel.replace(/index\.html$/, '');
    const expectedSha = hash(readFileSync(file));
    try {
      const { stdout } = await execFileAsync(
        'curl',
        ['--max-time', '25', '--silent', '--show-error', '--fail', ...resolveArgs, origin + pathname],
        { encoding: 'buffer', maxBuffer: 10e6 },
      );
      results[index] = { pathname, ok: hash(stdout) === expectedSha, status: 0, sha256: expectedSha };
    } catch (error) {
      results[index] = {
        pathname,
        ok: false,
        status: typeof error.code === 'number' ? error.code : null,
        sha256: expectedSha,
        error: (error.stderr?.toString?.() || error.message || String(error)).trim(),
      };
    }
  }
}));

writeFileSync(output, JSON.stringify({ origin, resolveIp: process.env.VERIFY_RESOLVE_IP || null, time: new Date().toISOString(), results }, null, 2));
console.log(JSON.stringify({ passed: results.filter(r => r.ok).length, total: results.length, failed: results.filter(r => !r.ok).map(r => r.pathname) }));
if (results.some(r => !r.ok)) process.exitCode = 1;

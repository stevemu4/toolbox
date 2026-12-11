import {assetDirectory, checkAssets} from './assets.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const chromePath = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pixelRatio = Number(process.env.RENDER_PIXEL_RATIO || 2);
if (!Number.isFinite(pixelRatio) || pixelRatio <= 0 || pixelRatio > 4) {
  throw new Error('Invalid RENDER_PIXEL_RATIO: must be between 0 and 4');
}
const viewport = { width: 1920, height: 1080, deviceScaleFactor: pixelRatio, mobile: false };
const fps = 30;

async function openBrowser() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'motion-preview-'));
  const browser = spawn(chromePath, [
    '--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--disable-background-networking', '--disable-component-update',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--no-first-run', '--no-default-browser-check',
    ...(process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : []),
    ...(process.env.CHROME_SINGLE_PROCESS ? ['--single-process', '--disable-gpu'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', process.env.CHROME_DEBUG ? 'inherit' : 'ignore', 'pipe', 'pipe'] });
  let id = 0;
  let incoming = '';
  const pending = new Map();
  const fail = error => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  browser.on('error', fail);
  browser.on('exit', (code, signal) => fail(new Error(`Chrome exited (${code ?? signal})`)));
  browser.stdio[3].on('error', fail);
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    incoming += chunk;
    let end;
    while ((end = incoming.indexOf('\0')) >= 0) {
      const raw = incoming.slice(0, end);
      incoming = incoming.slice(end + 1);
      if (!raw) continue;
      let message;
      try { message = JSON.parse(raw); } catch (err) { fail(err); return; }
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
      else request.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const message = { id: ++id, method, params, ...(sessionId ? { sessionId } : {}) };
    pending.set(id, { method, resolve, reject });
    browser.stdio[3].write(JSON.stringify(message) + '\0');
  });
  const close = async () => {
    if (browser.exitCode === null && browser.signalCode === null) {
      const ended = once(browser, 'exit').catch(() => {});
      browser.kill('SIGTERM');
      const killer = setTimeout(() => {
        if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL');
      }, 5000);
      await ended;
      clearTimeout(killer);
    }
    await rm(profile, { recursive: true, force: true });
  };
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    const run = async expression => {
      const result = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'Page script failed');
      return result.result.value;
    };
    await page('Emulation.setDeviceMetricsOverride', viewport);
    await page('Page.enable');
    const url = pathToFileURL(path.join(here, 'a.html'));
    url.searchParams.set('render', '1');
    url.searchParams.set('assets', pathToFileURL(assetDirectory + path.sep).href);
    const navigation = await page('Page.navigate', { url: url.href });
    if (navigation.errorText) throw new Error(navigation.errorText);
    for (let i = 0; i < 80; i++) {
      const state = await run('({ready: window.READY && window.motionDuration, error: window.motionError})');
      if (state.error) throw Error(state.error);
      if (state.ready) break;
      if (i === 79) throw new Error('The video timeline did not initialize');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const duration = await run('window.motionDuration');
    const capture = async (time, width, quality = 97) => {
      await run(`window.seek(${time})`);
      const { data } = await page('Page.captureScreenshot', {
        format: 'jpeg', quality, optimizeForSpeed: false, fromSurface: true,
        clip: { x: 0, y: 0, width: viewport.width, height: viewport.height, scale: width / (viewport.width * pixelRatio) },
      });
      return Buffer.from(data, 'base64');
    };
    return { duration, capture, close };
  } catch (error) {
    await close();
    throw error;
  }
}

const [mode, destination, ...rest] = process.argv.slice(2);
if (mode === 'check-export') {
  await checkAssets('export');
  process.exit(0);
}
if (!['frames', 'stills'].includes(mode) || !destination) {
  console.error('node render.mjs stills <folder> <second> ...\nnode render.mjs frames <encoder> <mp4> [width] [start frame] [frame count]');
  process.exit(2);
}
if (mode === 'stills' && (!rest.length || rest.some(value => !Number.isFinite(Number(value)) || Number(value) < 0))) {
  throw Error('请至少指定一个非负的静帧时间（秒）。');
}
await checkAssets('visual');
const browser = await openBrowser();
try {
  if (mode === 'stills') {
    await mkdir(destination, { recursive: true });
    for (const value of rest) {
      await writeFile(path.join(destination, `${Number(value).toFixed(2)}.jpg`), await browser.capture(Number(value), 960));
    }
  } else {
    const [filename, widthArg = '3840', firstArg = '0', countArg] = rest;
    const width = Number(widthArg);
    const height = width * 9 / 16;
    const first = Number(firstArg);
    const count = Number(countArg ?? Math.round(browser.duration * fps) - first);
    if (!filename || !Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0 || !Number.isInteger(first) || first < 0 || !Number.isInteger(count) || count < 1) {
      throw new Error('Invalid frame range or frame size');
    }
    const encoder = spawn(destination, ['encode', filename, width, height, fps, count], { stdio: ['pipe', 'inherit', 'inherit'] });
    let encoderError;
    encoder.stdin.on('error', error => { encoderError = error; });
    encoder.on('error', error => { encoderError = error; });
    const ended = once(encoder, 'close');
    ended.catch(() => {});
    try {
      for (let i = 0; i < count; i++) {
        if (encoderError) throw encoderError;
        if (encoder.exitCode !== null || encoder.signalCode !== null) {
          throw new Error(`Video encoder exited early (${encoder.exitCode ?? encoder.signalCode})`);
        }
        const jpeg = await browser.capture((first + i) / fps, width);
        const size = Buffer.alloc(4);
        size.writeUInt32LE(jpeg.length);
        if (!encoder.stdin.write(Buffer.concat([size, jpeg]))) {
          const outcome = await Promise.race([
            once(encoder.stdin, 'drain').then(() => 'drain'),
            ended.then(([code]) => `closed:${code}`),
          ]);
          if (outcome !== 'drain') throw new Error(`Video encoder exited while draining (${outcome})`);
        }
        if (i % 300 === 299 || i + 1 === count) console.log(`Rendered ${i + 1}/${count} frames`);
      }
      encoder.stdin.end();
      const [status] = await ended;
      if (status !== 0) throw new Error(`Video encoder exited (${status})`);
    } finally {
      if (encoder.exitCode === null) encoder.kill('SIGTERM');
    }
  }
} finally {
  await browser.close();
}

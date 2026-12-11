import {stat, access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import './poses.js';

const project = fileURLToPath(new URL('.', import.meta.url));
export const assetDirectory = resolve(process.env.MOTION_ASSET_DIR || project);
export async function checkAssets(mode) {
  const visual = ['linlee-duck-source.png', ...Object.values(globalThis.DUCK_POSES).map(pose => pose.file)];
  const names = mode === 'music' ? ['reference_audio.wav'] : mode === 'export' ? [...visual, 'A_music.m4a'] : visual;
  const missing = [];
  for (const name of names) {
    try {
      const file = resolve(assetDirectory, name);
      const info = await stat(file);
      if (!info.isFile() || !info.size) throw Error();
      await access(file, constants.R_OK);
    } catch { missing.push(name); }
  }
  if (missing.length) {
    throw Error('素材缺失或不可读（' + assetDirectory + '）\n' + missing.map(name => '  ' + name).join('\n') +
      '\n请将原 4K 源工程解压，设置 MOTION_ASSET_DIR 指向包含 poses 文件夹的目录。');
  }
}

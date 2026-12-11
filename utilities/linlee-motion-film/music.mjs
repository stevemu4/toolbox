// Edit the soundtrack from the reference video supplied by the user.
// Usage: node music.mjs [output.wav]
import {assetDirectory, checkAssets} from './assets.mjs';
import {join} from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import './timeline.js';

await checkAssets('music');
const source = readFileSync(join(assetDirectory, 'reference_audio.wav'));
if (source.toString('ascii', 0, 4) !== 'RIFF' || source.toString('ascii', 8, 12) !== 'WAVE') {
  throw new Error('Expected a WAV file');
}
let format, pcm;
for (let offset = 12; offset + 8 <= source.length;) {
  const name = source.toString('ascii', offset, offset + 4);
  const size = source.readUInt32LE(offset + 4);
  if (offset + 8 + size > source.length) throw new Error('Truncated WAV chunk: ' + name);
  const data = source.subarray(offset + 8, offset + 8 + size);
  if (name === 'fmt ') format = data;
  if (name === 'data') pcm = data;
  offset += 8 + size + (size % 2);
}
const pcmFormat = format && (format.readUInt16LE(0) === 1 ||
  (format.readUInt16LE(0) === 0xfffe && format.length >= 40 && format.readUInt32LE(24) === 1));
if (!pcmFormat || !pcm || format.readUInt16LE(14) !== 16) {
  throw new Error('Expected 16-bit PCM WAV');
}
const channels = format.readUInt16LE(2);
const rate = format.readUInt32LE(4);
if (channels !== 2 || rate !== 48000) throw new Error('Expected stereo 48 kHz');
const sourceFrames = Math.floor(pcm.length / (2 * channels));
const duration = globalThis.MOTION.chapters.at(-1).new;
const frames = Math.round(duration * rate);
const bar = 4 * 60 / 132;
// Preserve the opening and ending, repeating one complete 24-bar phrase.
const cut = Math.round(28 * bar * rate);
const repeatFrom = Math.round(4 * bar * rate);
const crossfade = Math.round(.018 * rate);
if (sourceFrames < cut) {
  throw new Error(`reference_audio.wav 长度不足（需要至少 ${(cut / rate).toFixed(2)} 秒，实际 ${(sourceFrames / rate).toFixed(2)} 秒）`);
}
const musicFrames = cut + sourceFrames - repeatFrom;
const gain = 10 ** (.75 / 20);
const sample = (frame, channel) => {
  if (frame < 0 || frame >= sourceFrames) return 0;
  return pcm.readInt16LE((frame * channels + channel) * 2) / 32768;
};
const output = Buffer.alloc(44 + frames * channels * 2);
output.write('RIFF', 0); output.writeUInt32LE(output.length - 8, 4);
output.write('WAVEfmt ', 8); output.writeUInt32LE(16, 16);
output.writeUInt16LE(1, 20); output.writeUInt16LE(channels, 22);
output.writeUInt32LE(rate, 24); output.writeUInt32LE(rate * channels * 2, 28);
output.writeUInt16LE(channels * 2, 32); output.writeUInt16LE(16, 34);
output.write('data', 36); output.writeUInt32LE(frames * channels * 2, 40);
let peak = 0, energy = 0, clipped = 0;
for (let i = 0; i < frames; i++) {
  const fadeIn = Math.min(1, i / (rate * .006));
  const fadeOut = Math.max(0, Math.min(1, (musicFrames - i) / (rate * .42)));
  for (let c = 0; c < channels; c++) {
    let v = 0;
    if (i < cut) {
      v = sample(i, c);
      if (i >= cut - crossfade) {
        const phase = (i - cut + crossfade) / crossfade;
        const mix = .5 - .5 * Math.cos(Math.PI * phase);
        v = v * (1 - mix) + sample(repeatFrom + i - cut, c) * mix;
      }
    } else if (i < musicFrames) {
      v = sample(repeatFrom + i - cut, c);
    }
    v *= gain * fadeIn * fadeOut;
    peak = Math.max(peak, Math.abs(v)); energy += v * v;
    if (Math.abs(v) >= 1) clipped++;
    output.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + (i * channels + c) * 2);
  }
}
if (clipped) throw new Error(`Clipped samples: ${clipped}`);
const filename = process.argv[2] || fileURLToPath(new URL('./A_music.wav', import.meta.url));
writeFileSync(filename, output);
const rms = energy / (frames * channels);
console.log(JSON.stringify({ filename, duration, rate, channels, bpm: 132,
  spliceAt: cut / rate, repeatFrom: repeatFrom / rate, musicEnd: musicFrames / rate,
  peakDBFS: peak > 0 ? 20 * Math.log10(peak) : null, rmsDBFS: rms > 0 ? 10 * Math.log10(rms) : null, clipped }, null, 2));

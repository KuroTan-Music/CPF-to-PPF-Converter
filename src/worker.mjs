import { readFileSync, writeFileSync } from 'node:fs';
import { convertPack } from './convert.mjs';

const [inputPath, stagedPath] = process.argv.slice(2);
let stage = 'read';
try {
  const source = readFileSync(inputPath);
  stage = 'invalidPack';
  const { output, summary } = convertPack(source, inputPath);
  stage = 'write';
  writeFileSync(stagedPath, output, { flag: 'wx' });
  console.log(JSON.stringify({ ok: true, title: summary.title, items: summary.items, warnings: summary.waveSizeWarnings }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, code: stage, detail: String(error.message).slice(0, 350) }));
  process.exitCode = 1;
}

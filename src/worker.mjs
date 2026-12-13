import { readFileSync, writeFileSync } from 'node:fs';
import { convertCpf } from './convert.mjs';

const [inputPath, stagedPath] = process.argv.slice(2);
let stage = 'read';
try {
  const source = readFileSync(inputPath);
  stage = 'invalidPack';
  const { ppf, summary } = convertCpf(source);
  stage = 'write';
  writeFileSync(stagedPath, ppf, { flag: 'wx' });
  console.log(JSON.stringify({ ok: true, title: summary.title, items: summary.items, warnings: summary.waveSizeWarnings }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, code: stage, detail: String(error.message).slice(0, 350) }));
  process.exitCode = 1;
}

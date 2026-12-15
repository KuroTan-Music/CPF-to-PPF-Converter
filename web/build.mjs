import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('./', import.meta.url);
const dist = new URL('./dist/', root);
const version = (await readFile(new URL('../VERSION', root), 'utf8')).trim();
await mkdir(dist, { recursive: true });

await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['main.mjs', 'worker.mjs'],
  outdir: fileURLToPath(dist),
  bundle: true,
  minify: true,
  platform: 'browser',
  target: ['chrome105', 'firefox115', 'safari16'],
  format: 'esm',
  alias: { 'node:assert/strict': './assert.mjs' },
  inject: ['./buffer.mjs'],
  define: { APP_VERSION: JSON.stringify(version) },
  legalComments: 'linked',
});

for (const file of ['index.html', 'style.css']) {
  await copyFile(new URL(file, root), new URL(file, dist));
}
await copyFile(new URL('../LICENSE', root), new URL('LICENSE', dist));

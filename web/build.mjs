import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import themes from '../app/themes.json' with { type: 'json' };

const root = new URL('./', import.meta.url);
const dist = new URL('./dist/', root);
const version = (await readFile(new URL('VERSION', root), 'utf8')).trim();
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
await copyFile(new URL('../app/appearance.css', root), new URL('appearance.css', dist));

function themeRule(selector, mode) {
  const variables = Object.entries(themes[mode]).map(([name, color]) => `  --${name}: ${color};`);
  return [`${selector} {`, `  color-scheme: ${mode.toLowerCase()};`, ...variables, '}', ''].join('\n');
}

await writeFile(new URL('themes.css', dist), [
  themeRule(':root', 'Light'),
  themeRule(':root[data-theme="dark"]', 'Dark'),
  '@media (prefers-color-scheme: dark) {',
  themeRule(':root:not([data-theme])', 'Dark').trimEnd().split('\n').map(line => '  ' + line).join('\n'),
  '}\n',
].join('\n'));

import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Conversions, startWorker } from '../mac/conversions.mjs';
import { validatePpi } from '../src/cpi.mjs';
import { validatePpf } from '../src/ppf.mjs';
import { selectLocale } from '../mac/locales.mjs';
import { forgetDroppedFiles, promisedInputs, receiveDroppedFiles } from '../mac/drop-files.mjs';
import { buildCpi, packPayload } from './synthetic-cpi.mjs';
import { syntheticCpf } from './synthetic-cpf.mjs';

async function until(check) {
  for (let tries = 0; tries < 250; tries++) {
    if (check()) return;
    await wait(20);
  }
  throw new Error('Timed out waiting for a conversion.');
}

test('Mac chooses the first supported system language unless a saved choice exists', async () => {
  const locales = JSON.parse(await readFile(new URL('../app/locales.json', import.meta.url), 'utf8'));
  const select = (saved, ...preferred) => selectLocale(locales, saved, preferred).id;
  assert.equal(select(undefined, 'fi-FI', 'ko-KR', 'en-US'), 'ko');
  assert.equal(select('unsupported', 'zh_Hant_HK'), 'zh-Hant');
  assert.equal(select(undefined, 'zh-Hans-TW'), 'zh-Hans');
  assert.equal(select(undefined, 'pt-BR'), 'pt-BR');
  assert.equal(select(undefined, 'pt'), 'pt-PT');
  assert.equal(select(undefined, 'fi-FI'), 'en');
  assert.equal(select('ru', 'ko-KR'), 'ru');
  assert.equal(select(undefined, 'nn-NO'), 'nb');
  assert.equal(select(undefined, 'sr-Cyrl-RS'), 'sr');
  assert.equal(select(undefined, 'fa-IR'), 'fa');
  assert.equal(select(undefined, 'sr-Latn-RS'), 'sr-Latn');
  assert.equal(new Set(locales.map(locale => locale.id.replace('-Latn', ''))).size, 30);
  assert.equal(locales.length, 31);
  const menu = JSON.parse(await readFile(new URL('../mac/menu-labels.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(menu).length, locales.length);
  const placeholders = value => [...value.matchAll(/\{\d+\}/g)].map(([slot]) => slot).sort();
  for (const locale of locales) {
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(locales[0]).sort(), locale.id);
    assert.deepEqual(Object.keys(menu[locale.id]).sort(), Object.keys(menu.en).sort(), locale.id);
    assert.ok(Object.values(menu[locale.id]).every(label => label.trim()), locale.id + ' menu');
    for (const [key, value] of Object.entries(locales[0])) {
      assert.ok(locale[key].trim(), locale.id + '.' + key);
      assert.deepEqual(placeholders(locale[key]), placeholders(value), locale.id + '.' + key);
    }
  }
});

test('Mac converts mixed CPF and CPI queues and writes PPI for CPI inputs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cpi-mac-'));
  const destination = join(directory, 'output');
  await mkdir(destination);
  const cpfPath = join(directory, 'My Styles.cpf');
  const cpiPath = join(directory, 'My Install.CPI');
  const ignoredPath = join(directory, 'already.ppi');
  const cpiBytes = buildCpi({
    model: 'PSR-SX920', xpid: Buffer.from('89abcdef', 'hex'),
    sections: [{ tag: 'PACK', data: packPayload('Mac Install', [['Lead', 'vce', Buffer.concat([Buffer.alloc(400), Buffer.from('tone')])], ['Style', 'sty', Buffer.alloc(300, 5)]]) }],
  }).bytes;
  await writeFile(cpfPath, syntheticCpf('Mac Styles').bytes);
  await writeFile(cpiPath, cpiBytes);
  const queue = new Conversions({ settingsPath: join(directory, 'settings.json'), onUpdate() {}, chooseConflict() { throw new Error('Unexpected conflict.'); } });
  try {
    await queue.setDestination(destination);
    queue.add([cpfPath, ignoredPath, cpiPath]);
    assert.deepEqual(queue.snapshot().rows.map(row => row.name), ['My Styles.cpf', 'My Install.CPI']);
    queue.start();
    await queue.run.done;
    assert.equal(queue.lastBatch.success, 2);
    assert.deepEqual(queue.snapshot().rows.map(row => [row.code, row.outputName, row.title, row.items]), [
      ['converted', 'My Styles.ppf', 'Mac Styles', 2],
      ['converted', 'My Install.ppi', 'Mac Install', 2],
    ]);
    assert.deepEqual((await readdir(destination)).sort(), ['My Install.ppi', 'My Styles.ppf']);
    const ppi = await readFile(join(destination, 'My Install.ppi'));
    assert.deepEqual(validatePpi(ppi), { title: 'Mac Install', items: 2, counts: { vce: 1, sty: 1 }, waveSizeWarnings: 0 });
    assert.equal(ppi.subarray(52, 56).toString('hex'), '89abcdef');
  } finally {
    await queue.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Mac moves selected rows together and converts the restored queue in the displayed order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cpf-order-'));
  const settingsPath = join(directory, 'settings.json');
  const paths = ['a', 'b', 'c', 'd'].map(stem => join(directory, stem + '.cpf'));
  const converted = [];
  const options = {
    settingsPath, onUpdate() {}, chooseConflict() { throw new Error('Unexpected conflict.'); },
    makeWorker(input, staged) {
      converted.push(input);
      return startWorker(input, staged);
    },
  };
  try {
    for (const path of paths) await writeFile(path, syntheticCpf('Synthetic').bytes);
    const queue = new Conversions(options);
    await queue.setDestination(directory);
    queue.add(paths);
    const [a, b, c, d] = paths;
    await queue.move([c, a], d, true);
    await queue.move([a], a, true);
    await queue.move([b], '/missing.cpf', false);
    await queue.close();
    const reopened = new Conversions(options);
    await reopened.restore();
    assert.deepEqual(reopened.snapshot().rows.map(row => row.path), [b, d, a, c]);
    reopened.start();
    await reopened.move([b], c, true);
    await reopened.run.done;
    assert.deepEqual(converted, [b, d, a, c]);
    assert.equal(reopened.lastBatch.success, 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Mac imports temporary and in-memory CPF drops while keeping original files intact', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'cpf-drop-'));
  const source = join(scratch, 'From archive.CPF');
  const importRoot = join(scratch, 'imports');
  const bytes = syntheticCpf('Dropped pack').bytes;
  try {
    await writeFile(source, bytes);
    const { paths, failed } = await receiveDroppedFiles([
      { path: source }, { name: '../unsafe.cpf', bytes: new ArrayBuffer(0) },
      { name: 'Promised.cpf', bytes: Uint8Array.from(bytes).buffer },
    ], importRoot);
    assert.equal(failed, false);
    assert.equal(paths.length, 2);
    assert.equal(basename(paths[0]), 'From archive.CPF');
    assert.equal(basename(paths[1]), 'Promised.cpf');
    for (const path of paths) assert.deepEqual(await readFile(path), bytes);
    await forgetDroppedFiles([source, ...paths], importRoot);
    assert.deepEqual(await readdir(importRoot), []);
    assert.deepEqual(await readFile(source), bytes);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('archive promises can arrive before the CPF exists or while it is still being written', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cpf-archive-'));
  const stage = join(folder, 'promise');
  await mkdir(stage);
  const external = join(folder, 'original.cpf');
  const alias = join(stage, 'alias.cpf');
  const promised = join(stage, 'Bandizip ♫.CPF');
  const bytes = syntheticCpf('Archive').bytes;
  try {
    await writeFile(external, 'original');
    await symlink(external, alias);
    let finished = false;
    const reader = promisedInputs(stage, [alias, external, promised, promised]).then(result => {
      finished = true;
      return result;
    });
    await wait(250);
    await writeFile(promised, bytes.subarray(0, 48));
    await wait(400);
    assert.equal(finished, false, 'must not queue a partially written CPF');
    await appendFile(promised, bytes.subarray(48));
    const { files, failed } = await reader;
    assert.equal(failed, true); // Both the symlink and the outside path are rejected.
    assert.equal(files.length, 1);
    const imports = join(folder, 'imports');
    const result = await receiveDroppedFiles(files, imports, true);
    assert.equal(result.failed, false);
    assert.equal(result.paths.length, 1);
    await rm(stage, { recursive: true });
    assert.deepEqual(await readFile(result.paths[0]), bytes);
    await forgetDroppedFiles(result.paths, imports);
    assert.deepEqual(await readdir(imports), []);
    assert.equal(await readFile(external, 'utf8'), 'original');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('closing immediately after removal waits for the imported CPF to be deleted', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cpf-close-'));
  const importRoot = join(folder, 'imports');
  const { paths } = await receiveDroppedFiles([{ name: 'Archived.cpf', bytes: new ArrayBuffer(4) }], importRoot);
  let finishRemoval;
  const gate = new Promise(resolve => { finishRemoval = resolve; });
  const queue = new Conversions({
    settingsPath: join(folder, 'settings.json'), onUpdate() {},
    async forgetFiles(discarded) {
      if (discarded.length) {
        await gate;
        await forgetDroppedFiles(discarded, importRoot);
      }
    },
  });
  try {
    queue.add(paths);
    queue.remove(paths);
    let closed = false;
    const closing = queue.close().then(() => { closed = true; });
    await queue.pendingSettings;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false);
    finishRemoval();
    await closing;
    assert.deepEqual(await readdir(importRoot), []);
    assert.deepEqual(JSON.parse(await readFile(queue.settingsPath, 'utf8')).queuedFiles, []);
  } finally {
    finishRemoval();
    await queue.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('Mac queue keeps atomic publication safe across skip, cancel, and restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cpf-conversions-'));
  const destination = join(directory, 'output');
  await mkdir(destination);
  const settingsPath = join(directory, 'settings.json');
  const paths = ['01-finished', '02-stalled', '03-finished', '04-stalled', '05-queued']
    .map(name => join(directory, name + '.cpf'));
  for (const path of paths) await writeFile(path, syntheticCpf('Synthetic').bytes);

  let stopCalls = 0;
  const queue = new Conversions({
    settingsPath, onUpdate() {}, chooseConflict() { throw new Error('Unexpected conflict.'); },
    makeWorker(input, staged) {
      if (!basename(input).endsWith('-stalled.cpf')) return startWorker(input, staged);
      let resolve;
      const stagedFile = writeFile(staged, 'incomplete');
      return {
        result: new Promise(done => { resolve = done; }),
        stop() {
          stopCalls++;
          void stagedFile.then(() => resolve({ ok: false, code: 'worker' }));
        },
      };
    },
  });
  try {
    await queue.setDestination(destination);
    queue.add(paths);
    queue.start();
    await until(() => queue.snapshot().run?.index === 1 && queue.snapshot().run.canSkip);
    queue.interrupt('skip');
    await until(() => queue.snapshot().run?.index === 3 && queue.snapshot().run.canSkip);
    queue.interrupt('cancel');
    await queue.close();

    assert.equal(stopCalls, 2);
    assert.deepEqual(queue.snapshot().rows.map(row => row.code),
      ['converted', 'skippedCurrent', 'converted', 'cancelled', 'cancelled']);
    assert.deepEqual((await readdir(destination)).sort(), ['01-finished.ppf', '03-finished.ppf']);
    assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), { destination, queuedFiles: [] });

    const reopened = new Conversions({ settingsPath, onUpdate() {}, chooseConflict() {} });
    await reopened.restore();
    assert.equal(reopened.language, undefined);
    await queue.setLanguage('ja');
    const secondOutput = join(directory, 'restart');
    await mkdir(secondOutput);
    await queue.setDestination(secondOutput);
    queue.start();
    await until(() => queue.snapshot().run?.index === 1 && queue.snapshot().run.canSkip);
    await queue.close();
    await reopened.restore();
    assert.equal(reopened.language, 'ja');
    assert.equal(reopened.destination, secondOutput);
    assert.deepEqual(reopened.snapshot().rows.map(row => [row.path, row.code]),
      paths.slice(2).map(path => [path, 'queued']));
    assert.deepEqual(await readdir(secondOutput), ['01-finished.ppf']);
  } finally {
    await queue.close();
    await rm(directory, { recursive: true, force: true });
  }
});

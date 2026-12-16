import assert from 'node:assert/strict';
import { app, dialog, Menu, nativeTheme } from 'electron';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { syntheticCpf } from './synthetic-cpf.mjs';
import { validatePpf } from '../src/ppf.mjs';
import { launch } from '../mac/main.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'cpf-electron-smoke-'));
const destination = join(scratch, 'output');
const userData = join(scratch, 'preferences');
await mkdir(destination);
await mkdir(userData);
app.setPath('userData', userData);

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await wait(50);
  }
  throw new Error('Timed out waiting for the Electron app.');
}

let window;
async function smoke() {
  const failed = join(scratch, '01-invalid.cpf');
  const good = join(scratch, '02-numbered.cpf');
  await writeFile(failed, syntheticCpf('Missing wave', '404.APCp').bytes);
  await writeFile(good, syntheticCpf('테스트 Pack12').bytes);
  await writeFile(join(destination, '02-numbered.ppf'), 'existing file');
  const choices = [];
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [failed, good] });
  dialog.showMessageBox = async (_window, options) => {
    choices.push(options);
    return { response: 1 };
  };

  const addon = process.argv.find(arg => arg.startsWith('--file-promises='))?.slice('--file-promises='.length);
  const captureDir = process.argv.find(arg => arg.startsWith('--language-captures='))?.slice('--language-captures='.length);
  const locales = JSON.parse(await readFile(new URL('../app/locales.json', import.meta.url), 'utf8'));
  const appearance = JSON.parse(await readFile(new URL('../app/appearance.json', import.meta.url), 'utf8'));
  const menus = JSON.parse(await readFile(new URL('../mac/menu-labels.json', import.meta.url), 'utf8'));
  await writeFile(join(userData, 'preferences.json'), JSON.stringify({ destination: scratch, language: 'sr-Latn', theme: 'light' }));
  window = await launch({ show: false, filePromisesAddon: addon });
  const evaluate = script => window.webContents.executeJavaScript(script);
  async function chooseTheme(mode) {
    await evaluate(`document.querySelector('#theme').click();
      document.querySelector('[data-mode="${mode}"]').click();`);
    await until(() => nativeTheme.themeSource === mode);
  }
  await until(() => evaluate('document.querySelectorAll("#language option").length === 31'));
  assert.equal(await evaluate('document.querySelector("#language").value'), 'sr-Latn');
  assert.equal(nativeTheme.themeSource, 'light');
  assert.match(window.getTitle(), /^CPF to PPF Converter \d+\.\d+\.\d+ - Autor: KuroTan$/);
  window.setSize(720, 475);
  for (const locale of locales) {
    await evaluate(`{
      const picker = document.querySelector('#language');
      picker.value = ${JSON.stringify(locale.id)};
      picker.dispatchEvent(new Event('change'));
    }`);
    await until(() => Menu.getApplicationMenu().items[1].label === menus[locale.id].edit);
    assert.equal(await evaluate('document.documentElement.lang'), locale.id);
    assert.equal(await evaluate('document.documentElement.dir'), ['ar', 'fa'].includes(locale.id) ? 'rtl' : 'ltr');
    assert.equal(await evaluate('document.querySelector("#add").textContent'), locale.add);
    assert.equal(await evaluate('document.querySelector("#folder-search").placeholder'), locale.folderSearch);
    assert.equal(await evaluate('document.querySelector("#folder-new").textContent'), locale.newFolder);
    assert.equal(await evaluate('document.querySelector("#folder-cancel").textContent'), locale.cancelBatch);
    assert.equal(Menu.getApplicationMenu().items[2].label, menus[locale.id].window);
    for (const theme of ['dark', 'light']) {
      await chooseTheme(theme);
      assert.equal(await evaluate('document.documentElement.style.colorScheme'), theme);
      assert.equal(await evaluate(`document.querySelector('[data-mode="${theme}"] .appearance-tooltip').textContent`),
        appearance.labels[locale.id][theme]);
      assert.deepEqual(await evaluate(`{
        const clipped = [...document.querySelectorAll('main button, main select')].filter(element => {
          const bounds = element.getBoundingClientRect();
          return element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1 ||
            bounds.left < -1 || bounds.right > innerWidth + 1 || bounds.bottom > innerHeight + 1;
        });
        clipped.map(element => element.id);
      }`), [], locale.id + ' ' + theme);
      if (captureDir && ['fa', 'hi', 'th', 'ro', 'pl', 'sr-Latn'].includes(locale.id)) {
        await window.webContents.capturePage(undefined, { stayHidden: true });
        const image = await window.webContents.capturePage(undefined, { stayHidden: true });
        await writeFile(join(captureDir, locale.id + '-' + theme + '.png'), image.toPNG());
      }
    }
  }
  await chooseTheme('system');
  await until(() => evaluate('document.documentElement.style.colorScheme').then(mode => mode === (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')));
  await until(async () => {
    const settings = JSON.parse(await readFile(join(userData, 'preferences.json'), 'utf8'));
    return settings.theme === 'system';
  });
  await evaluate('const select = document.querySelector("#language"); select.value = "fa"; select.dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.documentElement.dir'), 'rtl');
  await evaluate('document.querySelector("#language").value = "en"; document.querySelector("#language").dispatchEvent(new Event("change"))');

  await evaluate('document.querySelector("#browse").click()');
  await until(() => evaluate('!document.querySelector("#folder-new").disabled && document.querySelector("#folder-picker").open'));
  await evaluate(`{
    document.querySelector('#folder-new').click();
    document.querySelector('#new-folder-name').value = 'Smoke folder';
    document.querySelector('#new-folder-form').requestSubmit();
  }`);
  await until(() => evaluate('document.querySelector("#folder-picker-path").value.endsWith("/Smoke folder")'));
  await evaluate('document.querySelector("#folder-up").click()');
  await until(() => evaluate('!document.querySelector("#folder-search").disabled'));
  await evaluate(`{
    const search = document.querySelector('#folder-search');
    search.value = 'output';
    search.dispatchEvent(new Event('input'));
    const folders = document.querySelectorAll('#folder-entries button');
    if (folders.length !== 1 || folders[0].textContent !== 'output') throw new Error('Folder search did not filter the list');
    folders[0].click();
  }`);
  await until(() => evaluate('document.querySelector("#folder-picker-path").value.endsWith("/output") && !document.querySelector("#folder-select").disabled'));
  await evaluate('document.querySelector("#folder-select").click()');
  await until(() => evaluate('!document.querySelector("#folder-picker").open'));
  await evaluate('document.querySelector("#add").click()');
  await until(() => evaluate('document.querySelectorAll("#files tr").length === 2 && !document.querySelector("#convert").disabled'));
  await until(async () => {
    const remembered = JSON.parse(await readFile(join(userData, 'preferences.json'), 'utf8').catch(() => '{}'));
    return remembered.queuedFiles?.length === 2 && remembered.destination === destination && remembered.language === 'en';
  });
  async function dragRow(from, to, after) {
    await evaluate(`{
      const rows = document.querySelectorAll('#files tr');
      const source = rows[${from}];
      const target = rows[${to}];
      if (!source.draggable) source.querySelector('input').click();
      if (!source.draggable) throw new Error('Selected row is not draggable');
      const dataTransfer = new DataTransfer();
      const { top, height } = target.getBoundingClientRect();
      const event = { dataTransfer, bubbles: true, cancelable: true, clientY: top + height * ${after ? 0.75 : 0.25} };
      source.dispatchEvent(new DragEvent('dragstart', event));
      target.dispatchEvent(new DragEvent('dragover', event));
      if (target.dataset.insertion !== '${after ? 'after' : 'before'}') throw new Error('Missing row insertion indicator');
      target.dispatchEvent(new DragEvent('drop', event));
    }`);
  }
  await dragRow(0, 1, true);
  await until(() => evaluate('document.querySelector("#files tr:first-child").textContent.includes("02-numbered.cpf")'));
  await until(async () => JSON.parse(await readFile(join(userData, 'preferences.json'), 'utf8')).queuedFiles[0] === good);
  await dragRow(1, 0, false);
  await until(() => evaluate('document.querySelector("#files tr:first-child").textContent.includes("01-invalid.cpf")'));
  await evaluate('document.querySelector("#files input").click()');
  await evaluate('document.querySelector("#convert").click()');
  await until(() => evaluate('document.querySelector("#batch-status").textContent === "Converted 1 of 2"'));
  assert.equal(choices.length, 1);
  assert.equal(choices[0].detail, '02-numbered.ppf');
  assert.equal(await readFile(join(destination, '02-numbered.ppf'), 'utf8'), 'existing file');
  assert.equal(validatePpf(await readFile(join(destination, '02-numbered (1).ppf'))).items, 2);
  assert.deepEqual((await readdir(destination)).sort(), ['02-numbered (1).ppf', '02-numbered.ppf']);
  assert.match(await evaluate('document.querySelector("#files tr:last-child").textContent'), /02-numbered \(1\)\.ppf/);
  await evaluate('document.querySelector("#files input").click(); document.querySelector("#details").click()');
  assert.match(await evaluate('document.querySelector("#diagnostic-text").textContent'), /404\.APCp/);
  assert.equal(await evaluate('document.querySelector("#diagnostic").open'), true);
  await evaluate('document.querySelector("#diagnostic").close()');
  assert.equal(await evaluate('!document.querySelector("#retry").hidden && !document.querySelector("#retry").disabled'), true);
  await writeFile(failed, syntheticCpf('Recovered CPF').bytes);
  await evaluate('document.querySelector("#retry").click()');
  await until(() => evaluate('document.querySelector("#batch-status").textContent === "Converted 1 of 1"'));
  assert.equal(choices.length, 1, 'retry does not launch a duplicate-output prompt for previously converted files');
  assert.equal(validatePpf(await readFile(join(destination, '01-invalid.ppf'))).items, 2);
  assert.match(await evaluate('document.querySelector("#files tr:last-child").textContent'), /02-numbered \(1\)\.ppf/);
  assert.equal(await evaluate('document.querySelector("#retry").hidden'), true);
  await evaluate('document.querySelector("#clear").click()');
  await until(() => evaluate('document.querySelectorAll("#files tr").length === 0'));
  const packedBytes = [...syntheticCpf('Dropped CPF').bytes];
  await evaluate(`{
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(${JSON.stringify(packedBytes)})], 'dropped.CPF'));
    dataTransfer.items.add(new File(['ignored'], 'other.txt'));
    document.querySelector('.file-list').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }`);
  await until(() => evaluate('document.querySelectorAll("#files tr").length === 1 && !document.querySelector("#convert").disabled'));
  assert.match(await evaluate('document.querySelector("#files").textContent'), /dropped\.CPF/);
  assert.deepEqual(await evaluate(`{
    const row = document.querySelector('#files tr');
    const checkbox = row.querySelector('input');
    const label = row.cells[1].querySelector('.cell-text').getBoundingClientRect();
    document.elementFromPoint(label.left + 2, label.top + label.height / 2).click();
    const afterText = checkbox.checked;
    const detail = row.cells[3].getBoundingClientRect();
    document.elementFromPoint(detail.left + 3, detail.top + detail.height / 2).click();
    const afterBlank = checkbox.checked;
    const canRemove = !document.querySelector('#remove').disabled;
    checkbox.click();
    [afterText, afterBlank, canRemove, checkbox.checked];
  }`), [false, true, true, false]);
  await evaluate('document.querySelector("#convert").click()');
  await until(() => evaluate('document.querySelector("#batch-status").textContent === "Converted 1 of 1"'));
  assert.equal(validatePpf(await readFile(join(destination, 'dropped.ppf'))).items, 2);
  await evaluate('document.querySelector("#clear").click()');
  await until(() => evaluate('document.querySelectorAll("#files tr").length === 0'));
  const { x, y } = await evaluate(`{
    const list = document.querySelector('.file-list').getBoundingClientRect();
    ({ x: list.left + 20, y: list.top + 75 });
  }`);
  const debuggerClient = window.webContents.debugger;
  debuggerClient.attach('1.3');
  try {
    const data = { items: [], files: [good], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await debuggerClient.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
    }
    await until(() => evaluate('document.querySelectorAll("#files tr").length === 1'));
  } finally {
    debuggerClient.detach();
  }
  assert.match(await evaluate('document.querySelector("#files").textContent'), /02-numbered\.cpf/);
  await evaluate('document.querySelector("#clear").click()');
  await until(() => evaluate('document.querySelectorAll("#files tr").length === 0'));
  for (const heading of ['file', 'status', 'detail']) {
    assert.ok(await evaluate(`{
      const cell = document.querySelector('#${heading}-heading').parentElement;
      const before = cell.getBoundingClientRect().width;
      cell.querySelector('.column-grip').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      cell.getBoundingClientRect().width > before;
    }`));
  }
  const screenshot = process.argv.find(arg => arg.startsWith('--capture='))?.slice(10);
  if (screenshot) {
    const image = await window.webContents.capturePage(undefined, { stayHidden: true });
    await writeFile(screenshot, image.toPNG());
  }
  console.log('Electron UI, shared engine, numbered output, diagnostics and settings passed.');
}

void smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  // This test controls its own app sandbox and fixture directory.
  if (window && !window.isDestroyed()) window.destroy();
  await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
  app.exit(process.exitCode ?? 0);
});

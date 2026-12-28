import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Conversions } from './conversions.mjs';
import { forgetDroppedFiles, promisedInputs, receiveDroppedFiles } from './drop-files.mjs';
import { createFolder, listFolders, writableFolder } from './folders.mjs';
import { selectLocale } from './locales.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const readJson = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'));
const locales = readJson('../app/locales.json');
const themes = readJson('../app/themes.json');
const appearance = readJson('../app/appearance.json');
const menuLabels = readJson('./menu-labels.json');
const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
const product = 'CPF to PPF Converter';
app.setName(product);
protocol.registerSchemesAsPrivileged([{ scheme: 'cpf-app', privileges: { standard: true, secure: true } }]);
const contentTypes = new Map([
  ['/index.html', 'text/html; charset=utf-8'],
  ['/window.css', 'text/css; charset=utf-8'],
  ['/window.mjs', 'text/javascript; charset=utf-8'],
  ['/folder-picker.mjs', 'text/javascript; charset=utf-8'],
  ['/appearance.css', 'text/css; charset=utf-8'],
  ['/appearance.mjs', 'text/javascript; charset=utf-8'],
]);

let window;
let queue;
let locale = locales[0];
let quitting = false;
let finalizing;
let pendingDrop = Promise.resolve();
const dropAbort = new AbortController();

function closeApplication() {
  dropAbort.abort();
  finalizing ??= pendingDrop.then(() => queue.close()).finally(() => {
    quitting = true;
    app.quit();
  });
}

function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Unexpected sender.');
    }
    return action(...args);
  });
}

function applyNativeLanguage() {
  const credit = locale.credit.replace('{0}', 'KuroTan');
  const title = product + ' ' + version;
  window.setTitle(title + ' - ' + credit);
  if (process.platform !== 'darwin') return;
  const labels = menuLabels[locale.id];
  const item = role => ({ role, label: role === 'close' ? locale.close : labels[role] });
  const separator = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: product, submenu: [
      { label: labels.about, click: () => dialog.showMessageBox(window, {
        title: labels.about, message: title, detail: credit, buttons: [locale.close],
      }) }, separator, item('services'), separator, item('hide'), item('hideOthers'), item('unhide'),
      separator, item('quit'),
    ] },
    { label: labels.edit, submenu: [
      item('undo'), item('redo'), separator, item('cut'), item('copy'), item('paste'),
      item('pasteAndMatchStyle'), item('delete'), item('selectAll'), separator,
      { label: labels.speech, submenu: [item('startSpeaking'), item('stopSpeaking')] },
    ] },
    { role: 'window', label: labels.window, submenu: [
      item('minimize'), item('zoom'), item('close'), separator, item('front'),
    ] },
  ]));
}

async function openWindow(show, filePromisesAddon) {
  window = new BrowserWindow({
    width: 980, height: 640, minWidth: 720, minHeight: 475, title: product, backgroundColor: '#151813',
    show: false,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('page-title-updated', event => event.preventDefault());
  window.on('close', event => {
    if (!quitting) {
      event.preventDefault();
      closeApplication();
    }
  });
  const importRoot = join(app.getPath('userData'), 'imported-cpf');
  const nativeImports = new Set();
  const withImports = state => ({ ...state, importing: nativeImports.size > 0 });
  let dropTarget;
  queue = new Conversions({
    settingsPath: join(app.getPath('userData'), 'preferences.json'),
    forgetFiles: paths => forgetDroppedFiles(paths, importRoot),
    onUpdate: state => {
      if (!window.isDestroyed()) window.webContents.send('queue:changed', withImports(state));
    },
    chooseConflict: async (preferred, signal) => {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: locale.conflictTitle, message: locale.conflictPrompt, detail: basename(preferred),
        buttons: [locale.overwrite, locale.numbered, locale.skip], defaultId: 1, cancelId: 2, signal,
      });
      return ['overwrite', 'numbered', 'skip'][response];
    },
  });
  await queue.restore();
  nativeTheme.themeSource = queue.theme ?? 'system';
  locale = selectLocale(locales, queue.language, app.getPreferredSystemLanguages());
  applyNativeLanguage();
  handle('app:bootstrap', () => ({ locales, themes, appearance, theme: queue.theme, home: app.getPath('home'), locale: locale.id, version, state: withImports(queue.snapshot()) }));
  handle('app:language', id => {
    const selected = locales.find(entry => entry.id === id);
    if (!selected) return;
    locale = selected;
    applyNativeLanguage();
    return queue.setLanguage(id);
  });
  handle('app:theme', mode => {
    if (!['system', 'light', 'dark'].includes(mode)) return;
    nativeTheme.themeSource = mode;
    return queue.setTheme(mode);
  });
  handle('queue:choose-input', async () => {
    if (queue.run) return;
    const result = await dialog.showOpenDialog(window, {
      title: locale.add, buttonLabel: locale.add, properties: ['openFile', 'multiSelections'],
      filters: [{ name: locale.chooseFiles, extensions: ['cpf', 'cpi'] }],
    });
    if (!result.canceled) queue.add(result.filePaths);
  });
  handle('folder:list', listFolders);
  handle('folder:create', (path, name) => {
    if (queue.run || finalizing) throw new Error('Folder selection is unavailable.');
    return createFolder(path, name);
  });
  handle('folder:select', async path => {
    if (queue.run || finalizing) throw new Error('Folder selection is unavailable.');
    const destination = await writableFolder(path);
    if (queue.run || finalizing) throw new Error('Folder selection is unavailable.');
    await queue.setDestination(destination);
  });
  function enqueueDrops(files, fromPromise = false) {
    if (finalizing || queue.run || !Array.isArray(files)) return false;
    const drop = pendingDrop.then(async () => {
      if (queue.run) return false;
      const { paths, failed } = await receiveDroppedFiles(files, importRoot, fromPromise);
      queue.add(paths);
      return !failed;
    });
    pendingDrop = drop.catch(() => false);
    return pendingDrop;
  }
  handle('queue:drop', files => enqueueDrops(files));
  handle('queue:drop-region', (x, y, width, height) => {
    if ([x, y, width, height].every(Number.isFinite)) dropTarget?.setRegion(x, y, width, height, !queue.run && !finalizing);
  });
  handle('queue:remove', paths => {
    if (Array.isArray(paths)) queue.remove(paths.filter(path => typeof path === 'string'));
  });
  handle('queue:clear', () => queue.remove(queue.rows.map(row => row.path)));
  handle('queue:move', (paths, target, after) => {
    if (!finalizing && Array.isArray(paths) && paths.every(path => typeof path === 'string') &&
        typeof target === 'string' && typeof after === 'boolean') return queue.move(paths, target, after);
  });
  function startConversion(retry) {
    pendingDrop = pendingDrop.then(() => {
      if (!finalizing && nativeImports.size === 0) queue.start(retry);
    });
    return pendingDrop;
  }
  handle('queue:start', () => startConversion(false));
  handle('queue:retry', () => startConversion(true));
  handle('queue:skip', () => queue.interrupt('skip'));
  handle('queue:cancel', () => queue.interrupt('cancel'));
  if (process.platform === 'darwin') {
    if (existsSync(filePromisesAddon)) {
      const promiseRoot = await mkdtemp(join(tmpdir(), 'cpf-promises-'));
      dropTarget = require(filePromisesAddon);
      dropTarget.attach(Number(window.getMediaSourceId().split(':')[1]), promiseRoot, async (folder, started, paths, failed) => {
        if (dirname(folder) !== promiseRoot) return;
        if (started) {
          nativeImports.add(folder);
          queue.update();
          return;
        }
        try {
          const ready = await promisedInputs(folder, paths, dropAbort.signal);
          if (ready.failed || !paths.length) failed = true;
          if (ready.files.length && !await enqueueDrops(ready.files, true)) failed = true;
        } catch {
          failed = true;
        } finally {
          await rm(folder, { recursive: true, force: true }).catch(() => {});
          nativeImports.delete(folder);
          queue.update();
          if (!finalizing && !window.isDestroyed()) window.webContents.send('queue:drop-result', !failed);
        }
      });
      window.on('closed', () => { void rm(promiseRoot, { recursive: true, force: true }).catch(() => {}); });
    }
  } else {
    window.setMenuBarVisibility(false);
  }
  await window.loadURL('cpf-app://window/index.html');
  if (show) window.show();
  return window;
}

export async function launch({ show = true, filePromisesAddon = join(here, 'file-promises.node') } = {}) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('before-quit', event => {
    if (queue && !quitting) {
      event.preventDefault();
      closeApplication();
    }
  });
  await app.whenReady();
  protocol.handle('cpf-app', async request => {
    const location = new URL(request.url);
    const type = contentTypes.get(location.pathname);
    if (location.hostname !== 'window' || !type) return new Response(null, { status: 404 });
    const directory = location.pathname.startsWith('/appearance.') ? join(here, '..', 'app') : here;
    const bytes = await readFile(join(directory, location.pathname.slice(1)));
    return new Response(bytes, { headers: { 'Content-Type': type } });
  });
  return openWindow(show, filePromisesAddon);
}

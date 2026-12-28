import locales from '../app/locales.json';
import appearance from '../app/appearance.json';
import { createAppearancePicker } from '../app/appearance.mjs';
import { selectLocale } from '../mac/locales.mjs';
import webLocales from './locales.json';
import { clearFiles, deleteFiles, loadFiles, openQueue, saveFiles } from './queue-store.mjs';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
const rows = [];
let remembered;
let theme;
try {
  remembered = localStorage.getItem('cpf-language');
  theme = localStorage.getItem('cpf-theme');
} catch {}
let locale = selectLocale(locales, remembered, navigator.languages);
let labels;
let batch;
let notice;
let database;
let updatingQueue = true;
let storageError = false;
let syncPending = false;
const queueChannel = new BroadcastChannel('cpf-converter-queue');
const sourceErrors = new Set(['read', 'invalidPack', 'worker']);
const isFailed = row => sourceErrors.has(row.code);

const appearancePicker = createAppearancePicker(ui.appearance, appearance, theme, mode => {
  applyAppearance(mode);
  try { localStorage.setItem('cpf-theme', mode); } catch {}
});

function applyAppearance(mode) {
  if (mode === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = mode;
}

function format(message, ...values) {
  return message.replace(/\{(\d+)\}/g, (_, index) => values[index]);
}

function setLanguage() {
  const { id } = locale;
  const root = document.documentElement;
  root.lang = id;
  root.dir = id === 'ar' || id === 'fa' ? 'rtl' : 'ltr';
  labels = { ...locale, ...webLocales[id], credit: format(locale.credit, 'KuroTan') };
  ui.language.value = id;
  ui.language.setAttribute('aria-label', labels.language);
  for (const [id, key] of Object.entries({
    privacy: 'privacy', add: 'add', 'drop-hint': 'drop', 'queue-heading': 'list', clear: 'clearList',
    empty: 'empty', convert: 'convert', cancel: 'cancelBatch', credit: 'credit', retry: 'retry',
    'error-details': 'errorDetails', 'diagnostics-title': 'errorDetails', 'diagnostics-close': 'close',
  })) ui[id].textContent = labels[key];
  appearancePicker.updateLabels(appearance.labels[id]);
  ui.input.setAttribute('aria-label', labels.add);
  for (const row of rows) updateRow(row);
  updateControls();
}

function updateControls() {
  const locked = !!batch || updatingQueue;
  ui.input.disabled = locked;
  ui.add.setAttribute('aria-disabled', String(locked));
  ui.clear.disabled = locked || !rows.length;
  const hasFailed = rows.some(isFailed);
  ui.convert.disabled = locked || !rows.length;
  ui.retry.hidden = !hasFailed;
  ui.retry.disabled = locked;
  ui['error-details'].hidden = !hasFailed;
  ui['error-details'].disabled = locked;
  ui.cancel.hidden = !batch;
  ui.empty.hidden = updatingQueue || rows.length > 0;
  for (const row of rows) row.remove.disabled = locked;
  ui.status.textContent = batch ? format(labels.progress, batch.index + 1, batch.rows.length) : notice
    ? format(labels[notice.key], ...notice.values) : '';
  ui['storage-status'].textContent = storageError || rows.some(row => row.id === undefined) ? labels.queueStorage : '';
}

function updateRow(row) {
  const failed = sourceErrors.has(row.code);
  const status = failed ? labels.failed : labels[row.code];
  const details = [status];
  if (row.summary && row.code !== 'converting') {
    details.push(format(labels.itemSummary, row.summary.title, row.summary.items));
    if (row.summary.waveSizeWarnings) details.push(format(labels.warningDetail, row.summary.waveSizeWarnings));
  } else if (failed) {
    details.push(labels[row.code]);
  }
  row.status.dataset.state = failed ? 'error' : row.code;
  row.status.textContent = details.join(' · ');
  row.remove.textContent = labels.removeFile;
  row.remove.setAttribute('aria-label', labels.removeFile + ' ' + row.file.name);
  row.download.textContent = labels.download;
  row.diagnostic.firstElementChild.textContent = labels.errorDetails;
  row.diagnostic.hidden = !row.detail;
  row.diagnostic.lastElementChild.textContent = row.detail ?? '';
}

function renderFile(file, id) {
  const item = document.createElement('li');
  const description = document.createElement('div');
  const name = document.createElement('strong');
  name.dir = 'auto';
  name.textContent = file.name;
  const status = document.createElement('small');
  status.dir = 'auto';
  const diagnostic = document.createElement('details');
  diagnostic.append(document.createElement('summary'), document.createElement('pre'));
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const download = document.createElement('a');
  download.hidden = true;
  const remove = document.createElement('button');
  remove.type = 'button';
  const row = { file, id, item, status, diagnostic, download, remove, code: 'queued' };
  remove.addEventListener('click', () => void removeFiles([row]));
  actions.append(download, remove);
  description.append(name, status, diagnostic);
  item.append(description, actions);
  ui.files.append(item);
  updateRow(row);
  return row;
}

function detachRow(row) {
  if (row.download.hasAttribute('href')) URL.revokeObjectURL(row.download.href);
  row.item.remove();
}

async function reconcileQueue() {
  const saved = await loadFiles(database);
  const existing = new Map(rows.filter(row => row.id !== undefined).map(row => [row.id, row]));
  const ids = new Set(saved.map(row => row.id));
  let changed = false;
  for (const [id, row] of existing) {
    if (ids.has(id)) continue;
    detachRow(row);
    changed = true;
  }
  const synced = saved.map(({ file, id }) => {
    if (existing.has(id)) return existing.get(id);
    changed = true;
    return renderFile(file, id);
  });
  synced.push(...rows.filter(row => row.id === undefined));
  for (const [index, row] of synced.entries()) {
    const current = ui.files.children[index];
    if (current !== row.item) ui.files.insertBefore(row.item, current ?? null);
  }
  rows.length = 0;
  rows.push(...synced);
  if (changed) notice = undefined;
  storageError = false;
}

function unlockQueue() {
  updatingQueue = false;
  updateControls();
  void syncQueue();
}

async function syncQueue() {
  if (!syncPending || !database || updatingQueue || batch) return;
  syncPending = false;
  updatingQueue = true;
  updateControls();
  try {
    await reconcileQueue();
  } catch {
    storageError = true;
  } finally {
    unlockQueue();
  }
}

function requestSync() {
  syncPending = true;
  void syncQueue();
}

async function restoreQueue() {
  try {
    database = await openQueue();
    await reconcileQueue();
  } catch {
    database?.close();
    database = undefined;
    storageError = true;
  } finally {
    unlockQueue();
  }
}

async function addFiles(files) {
  if (batch || updatingQueue) return;
  const inputs = files.filter(file => /\.(cpf|cpi)$/i.test(file.name));
  if (!inputs.length) {
    notice = { key: 'cpfOnly', values: [] };
    updateControls();
    return;
  }
  notice = undefined;
  updatingQueue = true;
  updateControls();
  let ids = [];
  if (database) {
    try {
      ids = await saveFiles(database, inputs);
      storageError = false;
      queueChannel.postMessage('changed');
      syncPending = true;
    } catch {
      storageError = true;
    }
  }
  inputs.forEach((file, index) => rows.push(renderFile(file, ids[index])));
  unlockQueue();
}

async function removeFiles(selected, all = false) {
  if (batch || updatingQueue) return;
  const moveFocus = selected.some(row => row.item.contains(document.activeElement));
  const index = rows.indexOf(selected[0]);
  const neighbor = rows[index + 1] ?? rows[index - 1];
  updatingQueue = true;
  updateControls();
  try {
    const savedIds = selected.flatMap(row => row.id === undefined ? [] : [row.id]);
    if (database && (all || savedIds.length)) {
      if (all) await clearFiles(database);
      else await deleteFiles(database, savedIds);
      queueChannel.postMessage('changed');
    }
    for (const row of selected) {
      detachRow(row);
      rows.splice(rows.indexOf(row), 1);
    }
    notice = undefined;
    storageError = !database;
  } catch {
    storageError = true;
  } finally {
    unlockQueue();
    if (moveFocus) {
      const focusRow = selected[0].item.isConnected ? selected[0] : neighbor;
      (focusRow?.item.isConnected ? focusRow.remove : ui.input).focus();
    }
  }
}

function finish(cancelled = false) {
  const run = batch;
  run.worker?.terminate();
  batch = undefined;
  notice = { key: cancelled ? 'cancelledSummary' : 'finished', values: [run.success, run.rows.length] };
  updateControls();
  void syncQueue();
}

function next(dispatch) {
  const row = batch.rows[batch.index];
  if (!row) {
    finish();
    return;
  }
  batch.previousCode = row.code;
  row.code = 'converting';
  updateRow(row);
  updateControls();
  dispatch(row.file);
}

function start(retry = false) {
  if (batch || updatingQueue) return;
  const pending = retry ? rows.filter(isFailed) : [...rows];
  if (!pending.length) return;
  const run = { rows: pending, index: 0, success: 0 };
  batch = run;
  function workerFailed(detail) {
    if (batch !== run) return;
    const row = run.rows[run.index];
    row.code = 'worker';
    row.detail = detail || undefined;
    clearOutput(row);
    updateRow(row);
    finish();
  }
  function dispatch(file) {
    try {
      run.worker.postMessage({ file, name: file.name });
    } catch (error) {
      workerFailed(error.message);
    }
  }
  try {
    const worker = new Worker(new URL('./worker.js', import.meta.url));
    run.worker = worker;
    worker.onerror = event => workerFailed(event.message);
    worker.onmessageerror = () => workerFailed();
    worker.onmessage = ({ data }) => {
      if (batch !== run) return;
      const row = run.rows[run.index];
      clearOutput(row);
      row.detail = data.detail;
      if (data.summary) {
        row.summary = data.summary;
        row.code = data.summary.waveSizeWarnings ? 'warning' : 'success';
        const output = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        row.download.href = URL.createObjectURL(new Blob([output], { type: 'application/octet-stream' }));
        row.download.download = row.file.name.slice(0, -4) + data.extension;
        row.download.hidden = false;
        run.success++;
      } else {
        row.code = data.code;
      }
      updateRow(row);
      run.index++;
      next(dispatch);
    };
    next(dispatch);
  } catch (error) {
    workerFailed(error.message);
  }
}

function clearOutput(row) {
  if (row.download.hasAttribute('href')) URL.revokeObjectURL(row.download.href);
  row.download.removeAttribute('href');
  row.download.hidden = true;
  row.summary = undefined;
}

for (const entry of locales) {
  const option = document.createElement('option');
  option.value = entry.id;
  option.lang = entry.id;
  option.dir = 'auto';
  option.textContent = entry.name;
  ui.language.append(option);
}
ui.version.textContent = 'v' + APP_VERSION;
ui.language.addEventListener('change', () => {
  const selected = locales.find(entry => entry.id === ui.language.value);
  if (!selected) return;
  locale = selected;
  try { localStorage.setItem('cpf-language', locale.id); } catch {}
  setLanguage();
});
ui.input.addEventListener('change', () => {
  const files = [...ui.input.files];
  ui.input.value = '';
  if (files.length) void addFiles(files);
});
document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  if (event.dataTransfer.files.length) event.preventDefault();
});
ui.drop.addEventListener('dragover', event => {
  if (batch || updatingQueue || !event.dataTransfer.types.includes('Files')) return;
  event.dataTransfer.dropEffect = 'copy';
  ui.drop.classList.add('over');
});
ui.drop.addEventListener('dragleave', event => {
  if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove('over');
});
ui.drop.addEventListener('drop', event => {
  ui.drop.classList.remove('over');
  if (batch || updatingQueue) return;
  if (event.dataTransfer.files.length) void addFiles([...event.dataTransfer.files]);
  else if (event.dataTransfer.types.includes('Files')) {
    notice = { key: 'dropUnavailable', values: [] };
    updateControls();
  }
});
ui.clear.addEventListener('click', () => void removeFiles([...rows], true));
ui.convert.addEventListener('click', () => start());
ui.retry.addEventListener('click', () => start(true));
ui['error-details'].addEventListener('click', () => {
  const details = rows.filter(isFailed).map(row => {
    const section = document.createElement('article');
    const name = document.createElement('strong');
    const diagnostic = document.createElement('pre');
    name.dir = 'auto';
    name.textContent = row.file.name;
    diagnostic.textContent = row.detail || labels[row.code];
    section.append(name, diagnostic);
    return section;
  });
  ui['diagnostics-list'].replaceChildren(...details);
  ui.diagnostics.showModal();
});
ui.cancel.addEventListener('click', () => {
  const row = batch.rows[batch.index];
  row.code = batch.previousCode;
  updateRow(row);
  finish(true);
});
queueChannel.addEventListener('message', requestSync);
window.addEventListener('pageshow', requestSync);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) requestSync();
});
applyAppearance(appearancePicker.mode);
setLanguage();
void restoreQueue();

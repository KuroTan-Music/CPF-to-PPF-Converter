import locales from '../app/locales.json';
import appearance from '../app/appearance.json';
import { createAppearancePicker } from '../app/appearance.mjs';
import { selectLocale } from '../mac/locales.mjs';
import webLocales from './locales.json';
import { deleteFiles, loadFiles, openQueue, saveFiles } from './queue-store.mjs';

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
const sourceErrors = new Set(['read', 'invalidPack', 'worker']);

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
    empty: 'empty', convert: 'convert', cancel: 'cancelBatch', credit: 'credit',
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
  ui.convert.disabled = locked || !rows.some(row => row.code === 'queued');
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
  if (row.summary) {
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
  rows.push(row);
  updateRow(row);
}

async function restoreQueue() {
  try {
    database = await openQueue();
    for (const { file, id } of await loadFiles(database)) renderFile(file, id);
  } catch {
    database?.close();
    database = undefined;
    storageError = true;
  } finally {
    updatingQueue = false;
    updateControls();
  }
}

async function addFiles(files) {
  if (batch || updatingQueue) return;
  const inputs = files.filter(file => /\.cpf$/i.test(file.name));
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
    } catch {
      storageError = true;
    }
  }
  inputs.forEach((file, index) => renderFile(file, ids[index]));
  updatingQueue = false;
  updateControls();
}

async function removeFiles(selected) {
  if (batch || updatingQueue) return;
  const moveFocus = selected.some(row => row.item.contains(document.activeElement));
  const index = rows.indexOf(selected[0]);
  const neighbor = rows[index + 1] ?? rows[index - 1];
  updatingQueue = true;
  updateControls();
  try {
    const savedIds = selected.flatMap(row => row.id === undefined ? [] : [row.id]);
    if (savedIds.length) await deleteFiles(database, savedIds);
    for (const row of selected) {
      if (row.download.hasAttribute('href')) URL.revokeObjectURL(row.download.href);
      row.item.remove();
      rows.splice(rows.indexOf(row), 1);
    }
    notice = undefined;
    storageError = !database;
  } catch {
    storageError = true;
  } finally {
    updatingQueue = false;
    updateControls();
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
}

function next() {
  const row = batch.rows[batch.index];
  if (!row) {
    finish();
    return;
  }
  row.code = 'converting';
  updateRow(row);
  updateControls();
  batch.worker.postMessage(row.file);
}

function start() {
  if (batch || updatingQueue) return;
  const pending = rows.filter(row => row.code === 'queued');
  if (!pending.length) return;
  const run = { rows: pending, index: 0, success: 0 };
  batch = run;
  function workerFailed() {
    const row = run.rows[run.index];
    row.code = 'worker';
    updateRow(row);
    finish();
  }
  try {
    const worker = new Worker(new URL('./worker.js', import.meta.url));
    run.worker = worker;
    worker.onerror = () => { if (batch === run) workerFailed(); };
    worker.onmessageerror = worker.onerror;
    worker.onmessage = ({ data }) => {
      if (batch !== run) return;
      const row = run.rows[run.index];
      if (data.summary) {
        row.summary = data.summary;
        row.code = data.summary.waveSizeWarnings ? 'warning' : 'success';
        const output = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        row.download.href = URL.createObjectURL(new Blob([output], { type: 'application/octet-stream' }));
        row.download.download = row.file.name.slice(0, -4) + '.ppf';
        row.download.hidden = false;
        run.success++;
      } else {
        row.code = data.code;
        row.detail = data.detail;
      }
      updateRow(row);
      run.index++;
      next();
    };
    next();
  } catch {
    workerFailed();
  }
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
ui.clear.addEventListener('click', () => void removeFiles([...rows]));
ui.convert.addEventListener('click', start);
ui.cancel.addEventListener('click', () => {
  const row = batch.rows[batch.index];
  row.code = 'queued';
  updateRow(row);
  finish(true);
});
applyAppearance(appearancePicker.mode);
setLanguage();
void restoreQueue();

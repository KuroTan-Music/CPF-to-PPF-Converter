import locales from '../app/locales.json';
import { selectLocale } from '../mac/locales.mjs';
import webLocales from './locales.json';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
const rows = [];
let remembered;
try { remembered = localStorage.getItem('cpf-language'); } catch {}
let locale = selectLocale(locales, remembered, navigator.languages);
let labels;
let batch;
let notice;
const sourceErrors = new Set(['read', 'invalidPack', 'worker']);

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
  ui.input.setAttribute('aria-label', labels.add);
  for (const row of rows) updateRow(row);
  updateControls();
}

function updateControls() {
  ui.input.disabled = !!batch;
  ui.clear.disabled = !!batch || !rows.length;
  ui.convert.disabled = !!batch || !rows.some(row => row.code === 'queued');
  ui.cancel.hidden = !batch;
  ui.empty.hidden = rows.length > 0;
  ui.status.textContent = batch ? format(labels.progress, batch.index + 1, batch.rows.length) : notice
    ? format(labels[notice.key], ...notice.values) : '';
}

function updateRow(row) {
  const status = sourceErrors.has(row.code) ? labels.failed : labels[row.code];
  const details = [status];
  if (row.summary) {
    details.push(format(labels.itemSummary, row.summary.title, row.summary.items));
    if (row.summary.waveSizeWarnings) details.push(format(labels.warningDetail, row.summary.waveSizeWarnings));
  } else if (sourceErrors.has(row.code)) {
    details.push(labels[row.code]);
  }
  row.status.textContent = details.join(' · ');
  row.download.textContent = labels.download;
  row.diagnostic.firstElementChild.textContent = labels.errorDetails;
  row.diagnostic.hidden = !row.detail;
  row.diagnostic.lastElementChild.textContent = row.detail ?? '';
}

function addFiles(files) {
  if (batch) return;
  let accepted = false;
  for (const file of files) {
    if (!/\.cpf$/i.test(file.name)) continue;
    accepted = true;
    const item = document.createElement('li');
    const description = document.createElement('div');
    const name = document.createElement('strong');
    name.dir = 'auto';
    name.textContent = file.name;
    const status = document.createElement('small');
    status.dir = 'auto';
    const diagnostic = document.createElement('details');
    diagnostic.append(document.createElement('summary'), document.createElement('pre'));
    const download = document.createElement('a');
    download.hidden = true;
    description.append(name, status, diagnostic);
    item.append(description, download);
    ui.files.append(item);
    const row = { file, status, diagnostic, download, code: 'queued' };
    rows.push(row);
    updateRow(row);
  }
  notice = accepted ? undefined : { key: 'cpfOnly', values: [] };
  updateControls();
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
  if (batch) return;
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
  addFiles(ui.input.files);
  ui.input.value = '';
});
document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  if (event.dataTransfer.files.length) event.preventDefault();
});
ui.drop.addEventListener('dragover', event => {
  if (batch || !event.dataTransfer.types.includes('Files')) return;
  event.dataTransfer.dropEffect = 'copy';
  ui.drop.classList.add('over');
});
ui.drop.addEventListener('dragleave', event => {
  if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove('over');
});
ui.drop.addEventListener('drop', event => {
  ui.drop.classList.remove('over');
  if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
});
ui.clear.addEventListener('click', () => {
  for (const row of rows) if (row.download.hasAttribute('href')) URL.revokeObjectURL(row.download.href);
  rows.length = 0;
  ui.files.replaceChildren();
  notice = undefined;
  updateControls();
});
ui.convert.addEventListener('click', start);
ui.cancel.addEventListener('click', () => {
  const row = batch.rows[batch.index];
  row.code = 'queued';
  updateRow(row);
  finish(true);
});
setLanguage();

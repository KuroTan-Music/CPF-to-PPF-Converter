import { createAppearancePicker } from './appearance.mjs';
import { createFolderPicker } from './folder-picker.mjs';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
const api = window.converter;
const setup = await api.bootstrap();
const folderPicker = createFolderPicker(ui, api, setup.home);
let state = setup.state;
let strings = setup.locales.find(entry => entry.id === setup.locale);
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const appearancePicker = createAppearancePicker(ui.appearance, setup.appearance, setup.theme, mode => {
  applyTheme();
  void api.theme(mode);
});
systemTheme.addEventListener('change', applyTheme);
let dropFailed = false;
let lastTable;
let draggingRows;
let insertionRow;
const rowDragType = 'application/x-cpf-converter-rows';
const selected = new Set();
const errors = new Set(['read', 'invalidPack', 'write', 'worker']);

function format(message, ...values) {
  return message.replace(/\{(\d+)\}/g, (_, index) => values[index] ?? '');
}

function describe(row) {
  if (errors.has(row.code)) return strings[row.code];
  if (row.code === 'skipped') return strings.exists;
  if (row.code === 'converted' || row.code === 'warning') {
    const summary = [format(strings.itemSummary, row.title, row.items)];
    if (row.code === 'warning') summary.push(format(strings.warningDetail, row.warnings));
    const expectedOutput = row.name.slice(0, -4) + (/\.cpi$/i.test(row.name) ? '.ppi' : '.ppf');
    if (row.outputName !== expectedOutput) summary.push(row.outputName);
    return summary.join(' · ');
  }
  return '';
}

function translateStatus(row) {
  if (errors.has(row.code)) return strings.failed;
  if (row.code === 'converted') return strings.success;
  if (row.code === 'skippedCurrent') return strings.skipped;
  return strings[row.code];
}

function selectionChanged() {
  ui.remove.disabled = !!state.run || selected.size === 0;
  ui.details.disabled = state.run
    ? !state.run.canSkip
    : selected.size !== 1 || !state.rows.find(row => selected.has(row.path))?.diagnostic;
}

function render() {
  const active = state.run;
  const live = new Set(state.rows.map(row => row.path));
  for (const path of selected) if (!live.has(path)) selected.delete(path);
  ui.add.disabled = !!active;
  ui.clear.disabled = !!active || !state.rows.length;
  ui.browse.disabled = !!active;
  ui.convert.disabled = active ? !active.canCancel : state.importing || !state.destination || !state.rows.length;
  ui.convert.textContent = active ? strings.cancelBatch : strings.convert;
  ui.convert.className = active ? 'danger' : 'primary';
  ui.details.textContent = active ? strings.skipCurrent : strings.errorDetails;
  ui.retry.hidden = !state.rows.some(row => errors.has(row.code));
  ui.retry.disabled = !!active || state.importing || !state.destination;
  ui.folder.value = state.destination;
  ui.folder.title = state.destination;
  const batch = state.lastBatch;
  ui['batch-status'].textContent = active
    ? format(strings.progress, active.index + 1, active.total)
    : [state.importing ? strings.importing : batch && format(batch.cancelled ? strings.cancelledSummary : strings.finished, batch.success, batch.total),
      state.settingsError && strings.preferenceError, dropFailed && strings.read].filter(Boolean).join(' · ');
  ui.progress.hidden = !active;
  if (active) {
    ui.progress.max = active.total;
    ui.progress.value = active.index;
    ui.progress.setAttribute('aria-label', ui['batch-status'].textContent);
  }
  const columns = state.rows.map(({ path, name, code, title, items, warnings, outputName }) =>
    [path, name, code, title, items, warnings, outputName]);
  const tableState = JSON.stringify([strings.id, !!active, columns]);
  if (tableState === lastTable) {
    selectionChanged();
    return;
  }
  lastTable = tableState;
  clearRowDrag();
  const rows = document.createDocumentFragment();
  for (const row of state.rows) {
    const tr = document.createElement('tr');
    tr.dataset.path = row.path;
    tr.classList.toggle('selected', selected.has(row.path));
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(row.path);
    checkbox.disabled = !!active;
    tr.draggable = !active && checkbox.checked;
    checkbox.setAttribute('aria-label', row.name);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(row.path);
      else selected.delete(row.path);
      tr.classList.toggle('selected', checkbox.checked);
      tr.draggable = !active && checkbox.checked;
      selectionChanged();
    });
    tr.addEventListener('click', (event) => {
      if (!checkbox.disabled && !event.target.closest('input, .cell-text')) checkbox.click();
    });
    tr.insertCell().append(checkbox);
    const filename = tr.insertCell();
    filename.dir = 'auto';
    filename.title = row.path;
    const status = tr.insertCell();
    status.title = translateStatus(row);
    status.className = 'status ' + (errors.has(row.code) ? 'error' : row.code === 'converted' ? 'success' : row.code);
    const detail = tr.insertCell();
    detail.title = describe(row);
    for (const [cell, text] of [[filename, row.name], [status, status.title], [detail, detail.title]]) {
      const label = document.createElement('span');
      label.className = 'cell-text';
      label.textContent = text;
      cell.append(label);
    }
    rows.append(tr);
  }
  ui.files.replaceChildren(rows);
  selectionChanged();
}

function applyTheme() {
  const mode = appearancePicker.mode;
  const dark = mode === 'dark' || (mode === 'system' && systemTheme.matches);
  const theme = dark ? 'Dark' : 'Light';
  for (const [name, color] of Object.entries(setup.themes[theme])) {
    document.documentElement.style.setProperty('--' + name, color);
  }
  document.documentElement.style.colorScheme = theme.toLowerCase();
}

function applyLanguage() {
  document.documentElement.lang = strings.id;
  document.documentElement.dir = ['ar', 'fa'].includes(strings.id) ? 'rtl' : 'ltr';
  ui.language.setAttribute('aria-label', strings.language);
  ui.add.textContent = strings.add;
  ui.remove.textContent = strings.remove;
  ui.clear.textContent = strings.clearList;
  ui.browse.textContent = strings.browse;
  ui['folder-label'].textContent = strings.output;
  ui['file-heading'].textContent = strings.files;
  ui['status-heading'].textContent = strings.status;
  ui['detail-heading'].textContent = strings.detail;
  ui['diagnostic-title'].textContent = strings.errorDetails;
  ui['close-diagnostic'].textContent = strings.close;
  ui.retry.textContent = strings.retry;
  appearancePicker.updateLabels(setup.appearance.labels[strings.id]);
  folderPicker.translate(strings);
  render();
}

for (const entry of setup.locales) {
  const option = document.createElement('option');
  option.value = entry.id;
  option.textContent = entry.name;
  ui.language.append(option);
}
ui.language.value = strings.id;
ui.language.addEventListener('change', () => {
  strings = setup.locales.find(entry => entry.id === ui.language.value);
  void api.language(strings.id);
  applyLanguage();
});
ui.add.addEventListener('click', () => api.add());
ui.browse.addEventListener('click', () => folderPicker.open(state.destination));
ui.remove.addEventListener('click', () => api.remove([...selected]));
ui.clear.addEventListener('click', () => api.clear());
ui.convert.addEventListener('click', () => state.run ? api.cancel() : api.start());
ui.retry.addEventListener('click', () => api.retry());
ui.details.addEventListener('click', () => {
  if (state.run) return api.skip();
  const row = state.rows.find(entry => selected.has(entry.path));
  if (!row?.diagnostic) return;
  ui['diagnostic-name'].textContent = row.name;
  ui['diagnostic-summary'].textContent = describe(row);
  ui['diagnostic-text'].textContent = row.diagnostic;
  ui.diagnostic.showModal();
});

const fileList = ui['file-table'].parentElement;
function markInsertion(row, after) {
  if (insertionRow) delete insertionRow.dataset.insertion;
  insertionRow = row;
  if (row) row.dataset.insertion = after ? 'after' : 'before';
}

function clearRowDrag() {
  draggingRows = undefined;
  markInsertion();
}

function rowDropPosition(event) {
  const row = event.target.closest('#files tr');
  if (!row || draggingRows.has(row.dataset.path)) return {};
  const { top, height } = row.getBoundingClientRect();
  return { row, after: event.clientY >= top + height / 2 };
}

ui.files.addEventListener('dragstart', event => {
  const row = event.target.closest('tr');
  if (state.run || !row?.draggable) return;
  draggingRows = new Set(selected);
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(rowDragType, 'move');
});
document.addEventListener('dragend', clearRowDrag);
function describeDropRegion() {
  const { x, y, width, height } = fileList.getBoundingClientRect();
  void api.dropRegion(x, y, width, height);
}
new ResizeObserver(describeDropRegion).observe(fileList);
api.onDropResult(success => { dropFailed = !success; render(); });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => event.preventDefault());
fileList.addEventListener('dragover', event => {
  if (draggingRows && event.dataTransfer.types.includes(rowDragType)) {
    const { row, after } = rowDropPosition(event);
    event.dataTransfer.dropEffect = row ? 'move' : 'none';
    markInsertion(row, after);
    return;
  }
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = state.run ? 'none' : 'copy';
  fileList.classList.toggle('drag-over', !state.run);
});
fileList.addEventListener('dragleave', event => {
  if (!fileList.contains(event.relatedTarget)) {
    fileList.classList.remove('drag-over');
    markInsertion();
  }
});
fileList.addEventListener('drop', async event => {
  event.preventDefault();
  fileList.classList.remove('drag-over');
  if (state.run) return;
  if (draggingRows && event.dataTransfer.types.includes(rowDragType)) {
    const { row, after } = rowDropPosition(event);
    const paths = [...draggingRows];
    clearRowDrag();
    if (row) await api.move(paths, row.dataset.path, after);
    return;
  }
  const files = [...event.dataTransfer.files].filter(file => /\.(cpf|cpi)$/i.test(file.name));
  if (files.length === 0) return;
  try {
    dropFailed = !(await api.drop(files));
  } catch {
    dropFailed = true;
  }
  render();
});

const table = ui['file-table'];
const columns = [...table.querySelectorAll('col')];
const headers = [...table.querySelectorAll('th')];
const minimums = [110, 128, 160];
function resizeColumn(index, width) {
  const widths = headers.map(header => header.getBoundingClientRect().width);
  widths[index] = Math.max(minimums[index - 1], width);
  widths.forEach((value, number) => { columns[number].style.width = value + 'px'; });
  table.style.width = widths.reduce((total, value) => total + value, 0) + 'px';
}

for (const [number, grip] of [...table.querySelectorAll('.column-grip')].entries()) {
  const index = number + 1;
  let drag;
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, width: headers[index].getBoundingClientRect().width };
  });
  grip.addEventListener('pointermove', event => {
    if (!drag) return;
    const delta = event.clientX - drag.x;
    resizeColumn(index, drag.width + (document.dir === 'rtl' ? -delta : delta));
  });
  grip.addEventListener('lostpointercapture', () => { drag = undefined; });
  grip.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const increase = event.key === (document.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
    resizeColumn(index, headers[index].getBoundingClientRect().width + (increase ? 20 : -20));
  });
}
api.onChange(next => {
  const runChanged = !!state.run !== !!next.run;
  state = next;
  render();
  if (runChanged) describeDropRegion();
});
applyTheme();
applyLanguage();

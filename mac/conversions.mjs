import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workerFile = fileURLToPath(new URL('../src/worker.mjs', import.meta.url));
const isInput = path => typeof path === 'string' && isAbsolute(path) && ['.cpf', '.cpi'].includes(extname(path).toLowerCase());
const outputExtension = path => extname(path).toLowerCase() === '.cpi' ? '.ppi' : '.ppf';
const failures = new Set(['read', 'invalidPack', 'worker', 'write']);

export function startWorker(input, stagingPath) {
  const child = spawn(process.execPath, [workerFile, input, stagingPath], {
    env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '';
  let diagnostic = '';
  child.stdout.setEncoding('utf8').on('data', part => { output = (output + part).slice(0, 8192); });
  child.stderr.setEncoding('utf8').on('data', part => { diagnostic = (diagnostic + part).slice(0, 8192); });
  child.on('error', error => { diagnostic = error.message; });

  return {
    stop: () => child.kill(),
    result: new Promise(done => {
      child.once('close', code => {
        try {
          const result = JSON.parse(output);
          if (result.ok && code === 0) return done(result);
          if (!result.ok && ['read', 'invalidPack', 'write'].includes(result.code)) return done(result);
        } catch {
          // A killed or crashed process may have written no result.
        }
        done({ ok: false, code: 'worker', detail: diagnostic || 'Conversion process exited without a result.' });
      });
    }),
  };
}

async function saveWithoutReplacing(source, target) {
  try {
    await link(source, target);
  } catch (error) {
    // FAT and some external volumes cannot create hard links.
    if (!['EOPNOTSUPP', 'ENOTSUP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error;
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
}

export class Conversions {
  constructor({ settingsPath, onUpdate, chooseConflict, makeWorker = startWorker, forgetFiles = async () => {} }) {
    this.settingsPath = settingsPath;
    this.onUpdate = onUpdate;
    this.chooseConflict = chooseConflict;
    this.makeWorker = makeWorker;
    this.forgetFiles = forgetFiles;
    this.destination = '';
    this.language = undefined;
    this.theme = undefined;
    this.rows = [];
    this.run = null;
    this.lastBatch = null;
    this.pendingSettings = Promise.resolve();
    this.pendingRemoval = Promise.resolve();
    this.settingsError = false;
  }

  async restore() {
    try {
      const saved = JSON.parse(await readFile(this.settingsPath, 'utf8'));
      if (typeof saved.destination === 'string' && isAbsolute(saved.destination)) this.destination = saved.destination;
      if (typeof saved.language === 'string') this.language = saved.language;
      if (['system', 'light', 'dark'].includes(saved.theme)) this.theme = saved.theme;
      if (Array.isArray(saved.queuedFiles)) this.add(saved.queuedFiles, false);
    } catch {
      // A fresh installation or damaged preferences starts with an empty queue.
    }
  }

  snapshot() {
    const run = this.run;
    return {
      destination: this.destination,
      rows: this.rows.map(row => ({ ...row })),
      lastBatch: this.lastBatch,
      settingsError: this.settingsError,
      run: run ? {
        index: run.index, total: run.rows.length,
        canSkip: run.phase === 'converting' && !run.request && !!run.worker,
        canCancel: run.phase === 'converting' && !['cancel', 'exit'].includes(run.request),
      } : null,
    };
  }

  update() {
    this.onUpdate(this.snapshot());
  }

  persist() {
    const contents = JSON.stringify({
      destination: this.destination,
      queuedFiles: this.rows.filter(row => row.code === 'queued').map(row => row.path),
      language: this.language,
      theme: this.theme,
    });
    this.pendingSettings = this.pendingSettings.then(async () => {
      const temp = this.settingsPath + '.' + randomUUID() + '.tmp';
      try {
        await mkdir(dirname(this.settingsPath), { recursive: true });
        await writeFile(temp, contents, { flag: 'wx' });
        await rename(temp, this.settingsPath);
        this.settingsError = false;
      } catch {
        this.settingsError = true;
      } finally {
        await rm(temp, { force: true }).catch(() => {});
      }
    });
    return this.pendingSettings;
  }

  add(paths, remember = true) {
    if (this.run) return;
    const known = new Set(this.rows.map(row => row.path));
    let changed = false;
    for (const input of paths) {
      if (!isInput(input)) continue;
      const path = resolve(input);
      if (known.has(path)) continue;
      known.add(path);
      this.rows.push({ path, name: basename(path), code: 'queued' });
      changed = true;
    }
    if (!changed) return;
    this.lastBatch = null;
    this.update();
    if (remember) void this.persist().then(() => this.update());
  }

  remove(paths) {
    if (this.run) return;
    const removed = new Set(paths);
    const discarded = this.rows.filter(row => removed.has(row.path)).map(row => row.path);
    this.rows = this.rows.filter(row => !removed.has(row.path));
    this.lastBatch = null;
    this.update();
    const saved = this.persist();
    this.pendingRemoval = this.pendingRemoval.then(async () => {
      await saved;
      if (!this.settingsError) {
        const retained = new Set(this.rows.map(row => row.path));
        await this.forgetFiles(discarded.filter(path => !retained.has(path)));
      }
      this.update();
    });
  }

  async move(paths, targetPath, after) {
    if (this.run) return;
    const selected = new Set(paths);
    if (selected.has(targetPath)) return;
    const moving = this.rows.filter(row => selected.has(row.path));
    const remaining = this.rows.filter(row => !selected.has(row.path));
    const target = remaining.findIndex(row => row.path === targetPath);
    if (!moving.length || target < 0) return;
    remaining.splice(target + Number(after), 0, ...moving);
    if (remaining.every((row, index) => row === this.rows[index])) return;
    this.rows = remaining;
    this.update();
    await this.persist();
    this.update();
  }

  async setDestination(path) {
    if (this.run || typeof path !== 'string' || !isAbsolute(path)) return;
    this.destination = path;
    this.update();
    await this.persist();
    this.update();
  }

  async setLanguage(id) {
    this.language = id;
    await this.persist();
    this.update();
  }

  async setTheme(mode) {
    this.theme = mode;
    await this.persist();
    this.update();
  }

  start(retry = false) {
    if (this.run || this.rows.length === 0 || !this.destination) return;
    const rows = retry ? this.rows.filter(row => failures.has(row.code)) : this.rows;
    if (!rows.length) return;
    for (const row of rows) {
      row.code = 'queued';
      delete row.diagnostic;
      delete row.title;
      delete row.items;
      delete row.warnings;
      delete row.outputName;
    }
    const run = { rows, index: 0, success: 0, request: null, worker: null, phase: 'converting', prompt: null };
    this.run = run;
    this.lastBatch = null;
    run.done = this.convertBatch(run);
  }

  interrupt(request) {
    const run = this.run;
    if (!run || (request !== 'exit' && run.phase !== 'converting')) return;
    if (run.request === 'exit' || (run.request === 'cancel' && request !== 'exit')) return;
    if (request === 'skip' && !run.worker) return;
    // A close arriving after Cancel should still clear the cancelled queue.
    const alreadyStopping = !!run.request;
    if (run.request !== 'cancel') run.request = request;
    run.prompt?.abort();
    if (!alreadyStopping) run.worker?.stop();
    this.update();
  }

  async close() {
    const run = this.run;
    if (run) {
      this.interrupt('exit');
      await run.done;
    }
    await this.pendingSettings;
    await this.pendingRemoval;
    if (!this.settingsError) await this.forgetFiles(this.rows.filter(row => row.code !== 'queued').map(row => row.path));
  }

  async convertBatch(run) {
    try {
      for (const [index, row] of run.rows.entries()) {
        if (run.request) break;
        run.index = index;
        run.phase = 'converting';
        row.code = 'converting';
        this.update();
        await this.persist();
        if (run.request) break;

        const stem = basename(row.path, extname(row.path));
        const extension = outputExtension(row.path);
        const staged = join(this.destination, '.' + randomUUID() + extension + '.part');
        const preferred = join(this.destination, stem + extension);
        try {
          run.worker = this.makeWorker(row.path, staged);
          this.update();
          const result = await run.worker.result;
          run.worker = null;
          if (run.request) {
            if (run.request === 'skip') {
              row.code = 'skippedCurrent';
              run.request = null;
              continue;
            }
            break;
          }
          if (!result.ok) {
            row.code = result.code;
            row.diagnostic = result.detail;
            continue;
          }
          run.phase = 'saving';
          this.update();
          const output = await this.publish(staged, preferred, stem, extension, run);
          if (output) {
            run.success++;
            row.code = result.warnings > 0 ? 'warning' : 'converted';
            row.title = result.title;
            row.items = result.items;
            row.warnings = result.warnings;
            row.outputName = basename(output);
          } else {
            row.code = 'skipped';
          }
        } catch (error) {
          row.code = run.phase === 'saving' ? 'write' : 'worker';
          row.diagnostic = error.message;
        } finally {
          run.worker = null;
          await rm(staged, { force: true }).catch(() => {});
          this.update();
        }
      }
      if (run.request === 'cancel') {
        for (const row of run.rows) {
          if (row.code === 'queued' || row.code === 'converting') row.code = 'cancelled';
        }
      }
    } finally {
      this.lastBatch = { success: run.success, total: run.rows.length, cancelled: run.request === 'cancel' };
      this.run = null;
      await this.persist();
      this.update();
    }
  }

  async publish(staged, preferred, stem, extension, run) {
    try {
      await saveWithoutReplacing(staged, preferred);
      return preferred;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    run.prompt = new AbortController();
    try {
      if (run.request) return undefined;
      const choice = await this.chooseConflict(preferred, run.prompt.signal);
      if (run.request) return undefined;
      if (choice === 'overwrite') {
        await rename(staged, preferred);
        return preferred;
      }
      if (choice === 'numbered') {
        for (let number = 1; !run.request; number++) {
          const output = join(this.destination, stem + ' (' + number + ')' + extension);
          try {
            await saveWithoutReplacing(staged, output);
            return output;
          } catch (error) {
            if (error.code !== 'EEXIST') throw error;
          }
        }
      }
    } finally {
      run.prompt = null;
    }
  }
}

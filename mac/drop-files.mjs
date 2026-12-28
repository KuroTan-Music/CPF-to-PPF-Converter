import { copyFile, link, lstat, mkdir, mkdtemp, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const isCpf = name => typeof name === 'string' && /\.(cpf|cpi)$/i.test(name);
const temporaryRoots = [tmpdir(), '/private/tmp', '/private/var/folders'];

// Some archive apps acknowledge the promise before creating the file. Wait for
// the files in this drop together, including entries extracted one after another.
export async function promisedInputs(folder, paths, signal) {
  const root = await realpath(folder);
  const entries = [];
  let failed = false;
  for (const path of new Set(paths)) {
    if (!isCpf(path)) continue;
    const parent = await realpath(dirname(path)).catch(() => null);
    if (parent !== root) {
      failed = true;
      continue;
    }
    entries.push({ path: join(root, basename(path)), ready: false });
  }
  let lastProgress = performance.now();
  while (entries.some(entry => !entry.ready && !entry.invalid)) {
    signal?.throwIfAborted();
    const now = performance.now();
    for (const entry of entries) {
      if (entry.invalid) continue;
      let info;
      try {
        info = await lstat(entry.path);
      } catch (error) {
        if (error.code !== 'ENOENT') entry.invalid = true;
      }
      if (info && !info.isFile()) entry.invalid = true;
      if (entry.invalid) { failed = true; continue; }
      const stamp = info && [info.ino, info.size, info.ctimeMs].join('/');
      if (stamp !== entry.stamp) {
        entry.stamp = stamp;
        entry.changed = lastProgress = now;
      }
      entry.ready = !!info && now - entry.changed >= 1000;
    }
    if (entries.every(entry => entry.ready || entry.invalid)) break;
    if (now - lastProgress >= 60000) { failed = true; break; }
    await wait(200, undefined, { signal });
  }
  const files = entries.filter(entry => entry.ready && !entry.invalid).map(({ path }) => ({ path }));
  return { files, failed };
}

export async function receiveDroppedFiles(files, importRoot, fromPromise = false) {
  const paths = [];
  let failed = false;
  for (const file of files) {
    const source = file?.path;
    const name = typeof source === 'string' ? basename(source) : file?.name;
    if (!isCpf(name) || basename(name) !== name) continue;
    let folder;
    try {
      if (source) {
        if (!isAbsolute(source) || !(await stat(source)).isFile()) {
          failed = true;
          continue;
        }
        const actual = await realpath(source);
        if (!fromPromise && !temporaryRoots.some(root => actual.startsWith(root.replace(/\/$/, '') + sep))) {
          paths.push(source);
          continue;
        }
      } else if (!(file.bytes instanceof ArrayBuffer)) {
        failed = true;
        continue;
      }
      await mkdir(importRoot, { recursive: true });
      folder = await mkdtemp(join(importRoot, 'drop-'));
      const path = join(folder, name);
      if (fromPromise) {
        // A private staged file can be retained without copying a large pack.
        try {
          await link(source, path);
        } catch (error) {
          if (!['EXDEV', 'ENOTSUP', 'EPERM', 'EOPNOTSUPP', 'EMLINK'].includes(error.code)) throw error;
          await copyFile(source, path);
        }
      } else if (source) await copyFile(source, path);
      else await writeFile(path, Buffer.from(file.bytes), { flag: 'wx' });
      paths.push(path);
    } catch {
      failed = true;
      if (folder) await forgetDroppedFiles([join(folder, name)], importRoot);
    }
  }
  return { paths, failed };
}

export async function forgetDroppedFiles(paths, importRoot) {
  for (const path of paths) {
    if (!isCpf(path) || !/^drop-[^/]+\/[^/]+$/.test(relative(importRoot, path))) continue;
    await rm(path, { force: true }).catch(() => {});
    await rmdir(dirname(path)).catch(() => {});
  }
}

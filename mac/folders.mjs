import { access, mkdir, readdir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

function directoryPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
    throw new TypeError('Expected an absolute folder path.');
  }
  return normalize(path);
}

export async function listFolders(path) {
  const directory = directoryPath(path);
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = await Promise.all(entries.map(async entry => {
    if (entry.name.startsWith('.')) return null;
    const child = join(directory, entry.name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && (await stat(child).catch(() => null))?.isDirectory())) {
      return { name: entry.name, path: child };
    }
    return null;
  }));
  return { path: directory, parent: dirname(directory), folders: folders.filter(Boolean) };
}

export async function createFolder(path, name) {
  const directory = directoryPath(path);
  if (typeof name !== 'string' || !name.trim() || name.includes('\0') ||
    name === '.' || name === '..' || basename(name) !== name) {
    throw new TypeError('Expected a folder name.');
  }
  const target = join(directory, name);
  await mkdir(target);
  return target;
}

export async function writableFolder(path) {
  const directory = directoryPath(path);
  if (!(await stat(directory)).isDirectory()) throw new TypeError('Expected a folder.');
  await access(directory, constants.W_OK | constants.X_OK);
  return directory;
}

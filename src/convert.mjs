import { convertCpi } from './cpi.mjs';
import { readCpf } from './cpf.mjs';
import { align, writeChunk } from './chunks.mjs';
import { validatePpf } from './ppf.mjs';

export function convertCpf(bytes) {
  const pack = readCpf(bytes);
  const headers = [
    ['XPFH', Buffer.alloc(0)],
    ['EUID', pack.uid],
    ['ETIT', pack.title],
  ];
  if (pack.icon) headers.push(['EICQ', pack.icon]);
  const headerBytes = headers.reduce((size, [, data]) => size + 8 + align(data.length, 4), 0);
  const itemBytes = pack.items.reduce((size, item) => size + 8 + item.outputSize, 0);
  const ppf = Buffer.alloc(headerBytes + itemBytes);
  let offset = 0;
  for (const [tag, data] of headers) offset = writeChunk(ppf, offset, tag, data);
  for (const item of pack.items) offset = writeChunk(ppf, offset, 'BLOB', pack.readItemBytes(item));

  return { ppf, summary: validatePpf(ppf) };
}

const formats = new Map([
  ['.cpf', { convert: convertCpf, input: 'ppf', output: '.ppf' }],
  ['.cpi', { convert: convertCpi, input: 'ppi', output: '.ppi' }],
]);

export function extensionOf(name) {
  const match = /\.[^./\\]+$/.exec(String(name));
  return match ? match[0].toLowerCase() : '';
}

export function isSupportedExtension(name) {
  return formats.has(extensionOf(name));
}

export function outputExtensionFor(name) {
  const format = formats.get(extensionOf(name));
  if (!format) throw new Error('Unsupported input format: ' + name);
  return format.output;
}

export function convertPack(bytes, name) {
  const format = formats.get(extensionOf(name));
  if (!format) throw new Error('Unsupported input format: ' + name);
  const result = format.convert(bytes);
  return { output: result[format.input], summary: result.summary, extension: format.output };
}

export { convertCpi };

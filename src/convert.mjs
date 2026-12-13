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

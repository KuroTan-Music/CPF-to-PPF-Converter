import assert from 'node:assert/strict';
import { align, encodeChunk } from './chunks.mjs';
import { findCpfPattern } from './cpf-pattern.mjs';
import { readPng } from './png.mjs';

const guid = /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;
const itemId = /^(?:\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}|[0-9a-f]{32,64})$/i;
const decoder = new TextDecoder('utf-8', { fatal: true });
const waveType = Buffer.from('APCp');
const waveExtension = encodeChunk('EEXT', waveType);

function decodeTitle(decode, uidPadding, entryLimit) {
  const header = decode(64, 8);
  const length = header.readUInt32BE(4);
  assert.equal(header.toString('latin1', 0, 4), 'ETIT', 'CPF pack title is missing');
  assert.ok(length >= 16 && length % 16 === 0 && 80 + length <= entryLimit, 'Invalid CPF pack title extent');
  const padded = decode(80, length);
  // The last byte stores the unpadded length modulo 16, even when the entire block is padding.
  const remainder = padded.at(-1);
  const padding = 16 - remainder;
  assert.ok(remainder < 16 && padding < length, 'Invalid CPF pack title padding length');
  const title = padded.subarray(0, length - padding);
  const prefixLength = Math.min(padding - 1, uidPadding.length);
  assert.ok(padded.subarray(title.length, title.length + prefixLength).equals(uidPadding.subarray(0, prefixLength)),
    'Unexpected CPF pack title padding');
  assert.ok(!/[\u0000-\u001f\u007f]/u.test(decoder.decode(title)), 'Invalid character in CPF pack title');
  return { title, next: 80 + length };
}

function readItem(decode, start) {
  const fields = new Map();
  let offset = 0;
  while (offset < 4096) {
    const header = decode(start + offset, 8, offset);
    const tag = header.toString('latin1', 0, 4);
    const size = header.readUInt32BE(4);
    const payload = offset + 8;
    const end = payload + align(size, 4);
    if (tag === 'FBIN') {
      assert.ok(size > 0, 'Empty CPF item payload');
      const fieldOrder = [...fields.keys()].join(',');
      assert.match(fieldOrder, /^EUID,ETIT(?:,EEXT)?(?:,EICO)?$/, 'Unexpected CPF item field order');
      const uid = decoder.decode(fields.get('EUID').data);
      assert.match(uid, itemId, 'Malformed CPF item ID');
      const extension = fields.get('EEXT');
      const signature = decode(start + payload, Math.min(16, size), payload);
      const isWave = signature.toString('latin1', 0, 4) === 'FORM' &&
        signature.toString('latin1', 8, 12) === 'YTWV' &&
        signature.readUInt32BE(4) + 8 === size;

      // Some source packs omit EEXT for waveform entries.
      const missingWaveType = !extension && isWave && signature.toString('latin1', 12, 16) === 'APCp';
      const repairAt = missingWaveType ? fields.get('ETIT').end : undefined;
      const isTypedWave = isWave && (repairAt !== undefined || extension?.data.equals(waveType));
      return {
        uid, bytes: end, repairAt,
        outputSize: end + (repairAt === undefined ? 0 : waveExtension.length),
        waveName: isTypedWave ? decoder.decode(fields.get('ETIT').data) : undefined,
      };
    }

    assert.ok(['EUID', 'ETIT', 'EEXT', 'EICO'].includes(tag) && !fields.has(tag) && end <= 4096,
      'Unexpected CPF item metadata at offset ' + (start + offset));
    fields.set(tag, { data: decode(start + payload, size, payload), end });
    offset = end;
  }
  throw new Error('CPF item metadata exceeds the supported size');
}

function repairDuplicateWaveIds(items) {
  const usedIds = new Set(items.map(item => item.uid.toLowerCase()));
  const seen = new Map();
  for (const item of items) {
    const key = item.uid.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, item.waveName ? new Set([item.waveName]) : null);
      continue;
    }

    // UVF links use the waveform filename. Keep both payloads and change only the repeated EUID.
    const names = seen.get(key);
    assert.ok(item.waveName && names && !names.has(item.waveName), 'Duplicate CPF item ID');
    names.add(item.waveName);
    const end = key.endsWith('}') ? key.length - 1 : key.length;
    const start = end - 12;
    const limit = 0x1000000000000n;
    let suffix = BigInt('0x' + key.slice(start, end));
    let replacement;
    do {
      suffix = (suffix + 1n) % limit;
      replacement = item.uid.slice(0, start) + suffix.toString(16).padStart(12, '0') + item.uid.slice(end);
    } while (usedIds.has(replacement.toLowerCase()));
    usedIds.add(replacement.toLowerCase());
    item.outputUid = replacement;
  }
}

export function readCpf(file) {
  assert.ok(Buffer.isBuffer(file) && file.length >= 200 && (file.length - 104) % 16 === 0, 'Invalid CPF file length');
  assert.equal(file.toString('latin1', 0, 4), 'XPFH', 'Invalid CPF file header');
  assert.equal(file.readUInt32BE(4), 8, 'Unexpected CPF header size');
  assert.equal(file.toString('latin1', 8, 12), 'ENCI', 'Missing CPF ENCI header');
  assert.equal(file.toString('latin1', 16, 20), 'CSEC', 'Missing CPF CSEC header');
  assert.equal(file.readUInt32BE(20), 80, 'Unexpected CPF CSEC size');

  const storedBody = file.subarray(104);
  // The word scan needs a 4-byte-aligned view, including when a caller supplies a Buffer slice.
  const body = storedBody.byteOffset % 4 === 0 ? storedBody : Buffer.from(Uint8Array.from(storedBody).buffer);
  const pattern = findCpfPattern(body);
  assert.ok(pattern, 'Unsupported CPF contents: could not recover the chunk pattern');
  const { mask, firstItem } = pattern;

  function decode(start, length, phase = 0) {
    assert.ok(start >= 0 && start + length <= body.length, 'CPF chunk exceeds the file');
    const result = Buffer.allocUnsafe(length);
    for (let index = 0; index < length; index++) {
      result[index] = body[start + index] ^ mask[(phase + index) & 127];
    }
    return result;
  }

  const uid = decode(16, 38);
  assert.match(decoder.decode(uid), guid, 'Malformed CPF pack ID');
  const uidPadding = decode(16, 48).subarray(38, 47);
  const { title, next } = decodeTitle(decode, uidPadding, firstItem);
  const iconHeader = decode(next, 8);
  let start = next;
  let icon;
  if (iconHeader.toString('latin1', 0, 4) === 'EICQ') {
    const size = iconHeader.readUInt32BE(4);
    assert.ok(size > 0 && size % 16 === 0 && next + 16 + size <= firstItem, 'Invalid CPF icon extent');
    icon = readPng(decode(next + 16, size));
    start = next + 16 + size;
  }

  const items = [];
  while (start < body.length) {
    const wrapper = decode(start, 8);
    let wrappedSize;
    if (wrapper.toString('latin1', 0, 4) === 'BLOB') {
      wrappedSize = wrapper.readUInt32BE(4);
      start += 16;
    }
    const item = readItem(decode, start);
    const extent = align(item.bytes, 16);
    assert.ok(wrappedSize === undefined || wrappedSize === extent || wrappedSize === extent + 16,
      'Invalid CPF BLOB extent');
    const end = start + (wrappedSize ?? extent);
    assert.ok(end <= body.length, 'CPF item exceeds the file');
    items.push({ ...item, start });

    const hasFinalPadding = body.length - end === 16 && wrappedSize === undefined &&
      item.bytes % 16 === 0 && item.waveName !== undefined;
    if (end === body.length || hasFinalPadding) break;
    start = end + 16;
    assert.ok(start < body.length, 'Orphan CPF item header');
  }
  assert.ok(items.length > 0, 'CPF pack has no items');
  repairDuplicateWaveIds(items);

  return {
    uid, title, icon, items,
    readItemBytes(item) {
      const bytes = decode(item.start, item.bytes);
      if (item.outputUid) bytes.write(item.outputUid, 8, item.uid.length, 'ascii');
      if (item.repairAt === undefined) return bytes;
      return Buffer.concat([
        bytes.subarray(0, item.repairAt), waveExtension, bytes.subarray(item.repairAt),
      ]);
    },
  };
}

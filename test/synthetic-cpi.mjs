import { encodeChunk } from '../src/chunks.mjs';

const align16 = length => Math.ceil(length / 16) * 16;

function rotateRight(byte, count) {
  return ((byte >> count) | (byte << (8 - count))) & 0xff;
}

function swapNibbles(byte) {
  return ((byte & 0x0f) << 4) | (byte >> 4);
}

export function expandMask(seed) {
  const stream = Buffer.alloc(128);
  for (let group = 0; group < 4; group++) {
    for (let index = 0; index < 16; index++) stream[group * 16 + index] = rotateRight(seed[index], group);
  }
  for (let index = 0; index < 64; index++) stream[64 + index] = swapNibbles(stream[index]);
  return stream;
}

export function packPayload(title, items, extras = []) {
  const parts = [encodeChunk('ETIT', Buffer.from(title, 'utf8'))];
  for (const [tag, value] of extras) parts.push(encodeChunk(tag, Buffer.from(value, 'latin1')));
  for (const [name, type, contents] of items) {
    const fields = Buffer.concat([
      encodeChunk('ETIT', Buffer.from(name, 'utf8')),
      encodeChunk('EEXT', Buffer.from(type, 'latin1')),
      encodeChunk('FBIN', contents),
    ]);
    parts.push(encodeChunk('BLOB', fields));
  }
  return Buffer.concat(parts);
}

// Builds a YEM-style protected install file from PPI-level section data.
// `sections` is an ordered list such as VWDL, VWST, VPRS and PACK.
export function buildCpi({ model = 'PSR-SX600', encoding = 'UTF-8', xpid = Buffer.from('12345678', 'hex'),
  csec = Buffer.alloc(80, 0x5a), seed = Buffer.from('00112233445566778899aabbccddeeff', 'hex'), sections }) {
  const mask = expandMask(seed);
  const header = [encodeChunk('XMDL', Buffer.from(model, 'ascii'))];
  if (encoding) header.push(encodeChunk('XCCC', Buffer.from(encoding, 'ascii')));
  header.push(encodeChunk('XPID', xpid));
  const headerBody = Buffer.concat(header);
  const marker = Buffer.alloc(8);
  marker.write('XPIH', 0, 4, 'latin1');
  marker.writeUInt32BE(headerBody.length, 4);

  const bodyParts = [];
  let offset = 0;
  for (const section of sections) {
    const dataLength = section.data.length;
    let size;
    if (section.tag === 'VWDL' || section.tag === 'VWST') size = dataLength + 16;
    else if (section.tag === 'VPRS') size = dataLength + 4;
    else size = dataLength + 8;
    const next = align16(offset + 8 + size);
    const spanLength = next - (offset + 16);
    const headerBytes = Buffer.alloc(8);
    headerBytes.write(section.tag, 0, 4, 'latin1');
    headerBytes.writeUInt32BE(size, 4);
    for (let index = 0; index < 8; index++) headerBytes[index] ^= mask[index];
    const preamble = section.preamble ?? Buffer.from('0f8dafdf2e6ed73d', 'hex');
    const plain = Buffer.alloc(spanLength);
    section.data.copy(plain, 0);
    if (section.trailer) section.trailer.copy(plain, dataLength);
    const encrypted = Buffer.alloc(spanLength);
    for (let index = 0; index < spanLength; index++) encrypted[index] = plain[index] ^ mask[index & 127];
    bodyParts.push(headerBytes, preamble, encrypted);
    offset = next;
  }
  const csecChunk = encodeChunk('CSEC', csec);
  return { bytes: Buffer.concat([marker, headerBody, csecChunk, ...bodyParts]), mask };
}

import assert from 'node:assert/strict';

const decoder = new TextDecoder('utf-8', { fatal: true });
const headerTags = new Set(['XMDL', 'XCCC', 'XPID']);
const sectionTags = new Set(['VWDL', 'VWST', 'VPRS', 'PACK']);
const trailingBytesLimit = 127;

const align = (length, boundary) => Math.ceil(length / boundary) * boundary;

function rotateRight(byte, count) {
  return ((byte >> count) | (byte << (8 - count))) & 0xff;
}

function swapNibbles(byte) {
  return ((byte & 0x0f) << 4) | (byte >> 4);
}

// The 128-byte XOR stream is built from a 16-byte seed. Each following 16-byte
// group rotates every seed byte right by one more bit, and the second half of
// the stream swaps the nibbles of the first half.
function expandSeed(seed) {
  const stream = Buffer.alloc(128);
  for (let group = 0; group < 4; group++) {
    for (let index = 0; index < 16; index++) stream[group * 16 + index] = rotateRight(seed[index], group);
  }
  for (let index = 0; index < 64; index++) stream[64 + index] = swapNibbles(stream[index]);
  return stream;
}

function xorMasked(bytes, stream, length = bytes.length) {
  assert.ok(length <= bytes.length && stream.length === 128);
  const result = Buffer.allocUnsafe(length);
  for (let index = 0; index < length; index++) result[index] = bytes[index] ^ stream[index & 127];
  return result;
}

function readXpihHeader(bytes) {
  assert.ok(bytes.length >= 16 && bytes.toString('latin1', 0, 4) === 'XPIH', 'Invalid CPI file header');
  const headerSize = bytes.readUInt32BE(4);
  assert.ok(headerSize >= 16 && 8 + headerSize <= bytes.length && headerSize % 4 === 0, 'Invalid CPI header size');
  const chunks = [];
  let offset = 8;
  const headerEnd = 8 + headerSize;
  while (offset < headerEnd) {
    assert.ok(offset + 8 <= headerEnd, 'Truncated CPI header chunk');
    const tag = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const next = align(dataEnd, 4);
    assert.ok(next <= headerEnd, 'CPI header chunk exceeds its container');
    assert.ok(headerTags.has(tag), 'Unexpected CPI header field: ' + tag);
    assert.ok(!chunks.some(chunk => chunk.tag === tag), 'Duplicate CPI header field: ' + tag);
    chunks.push({ tag, data: bytes.subarray(dataStart, dataEnd) });
    offset = next;
  }
  assert.ok(offset === headerEnd, 'Invalid CPI header layout');
  const model = chunks.find(chunk => chunk.tag === 'XMDL');
  const xpid = chunks.find(chunk => chunk.tag === 'XPID');
  assert.ok(model && model.data.length > 0, 'Missing CPI instrument model');
  assert.ok(xpid && xpid.data.length === 4, 'Missing CPI pack ID');
  const csecOffset = headerEnd;
  let dataOffset = headerEnd;
  if (csecOffset + 8 <= bytes.length && bytes.toString('latin1', csecOffset, csecOffset + 4) === 'CSEC') {
    const size = bytes.readUInt32BE(csecOffset + 4);
    dataOffset = csecOffset + 8 + size;
    assert.ok(size > 0 && dataOffset <= bytes.length, 'Invalid CPI security field');
  }
  return { chunks, dataOffset };
}

function decodeTitle(bytes) {
  try {
    const title = decoder.decode(bytes).replace(/\0+$/u, '');
    return title.length > 0 ? title : undefined;
  } catch {
    return undefined;
  }
}

function readItemType(blob) {
  let offset = 0;
  const tags = [];
  let type;
  while (offset < blob.length) {
    if (offset + 8 > blob.length) return undefined;
    const tag = blob.toString('latin1', offset, offset + 4);
    const size = blob.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > blob.length) return undefined;
    tags.push(tag);
    if (tag === 'EEXT' && type === undefined) type = blob.toString('latin1', dataStart, dataEnd);
    offset = align(dataEnd, 4);
  }
  if (!/^ETIT,EEXT(?:,EICO)?,FBIN$/.test(tags.join(','))) return undefined;
  return type ?? '';
}

// Walks the top-level chunks of a PACK payload: one ETIT title followed by BLOB items.
function readPack(payload) {
  let offset = 0;
  let title;
  let lastEnd = 0;
  const counts = new Map();
  let items = 0;
  while (offset + 8 <= payload.length) {
    const tag = payload.toString('latin1', offset, offset + 4);
    const size = payload.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > payload.length) break;
    if (offset === 0) {
      if (tag !== 'ETIT' || size === 0) return undefined;
      title = decodeTitle(payload.subarray(dataStart, dataEnd));
      if (title === undefined) return undefined;
    } else if (tag === 'BLOB') {
      if (size === 0) break;
      const type = readItemType(payload.subarray(dataStart, dataEnd));
      if (type === undefined) return undefined;
      counts.set(type, (counts.get(type) ?? 0) + 1);
      items++;
    } else if (tag === 'EEXT' || tag === 'EICO') {
      // Pack-level fields such as EEXT "cpf" can sit between the title and items.
    } else {
      break;
    }
    lastEnd = dataEnd;
    offset = align(dataEnd, 4);
  }
  if (title === undefined) return undefined;
  return { title, items, counts, end: lastEnd };
}

// Finds runs in the ciphertext where bytes repeat every 128 positions. In the
// unused parts of a pack such runs are masked regions with a repeating
// plaintext; wherever that plaintext is zero, the run exposes the keystream.
function* repeatedRuns(body) {
  const length = body.length;
  let index = 0;
  while (index + 128 < length) {
    if (body[index] !== body[index + 128]) {
      index++;
      continue;
    }
    let end = index + 1;
    while (end + 128 < length && body[end] === body[end + 128]) end++;
    yield index;
    index = end + 1;
  }
}

// A keystream rotation is valid when every 16-byte group rotates the seed
// bytes one more bit to the right and the second half swaps the nibbles of
// the first half.
function isStreamRotation(block, rotation) {
  for (let index = 0; index < 16; index++) {
    const byte = block[(rotation + index) & 127];
    if (block[(rotation + 16 + index) & 127] !== rotateRight(byte, 1)) return false;
    if (block[(rotation + 32 + index) & 127] !== rotateRight(byte, 2)) return false;
    if (block[(rotation + 48 + index) & 127] !== rotateRight(byte, 3)) return false;
  }
  for (let index = 0; index < 64; index++) {
    if (block[(rotation + 64 + index) & 127] !== swapNibbles(block[(rotation + index) & 127])) return false;
  }
  return true;
}

function recoverSections(body) {
  const openingTags = ['PACK', 'VWDL', 'VWST', 'VPRS'];
  // The keystream starts every section, so its first bytes turn the opening
  // tag of the body into a prefix that a masked zero run must contain.
  const prefixes = openingTags.map(tag => {
    const prefix = Buffer.allocUnsafe(4);
    for (let index = 0; index < 4; index++) prefix[index] = body[index] ^ tag.charCodeAt(index);
    return prefix;
  });
  const triedStreams = new Set();
  const attempt = (block, rotation) => {
    if (!isStreamRotation(block, rotation)) return undefined;
    const stream = Buffer.allocUnsafe(128);
    for (let index = 0; index < 128; index++) stream[index] = block[(rotation + index) & 127];
    if (!expandSeed(stream.subarray(0, 16)).equals(stream)) return undefined;
    const fingerprint = stream.toString('hex');
    if (triedStreams.has(fingerprint)) return undefined;
    triedStreams.add(fingerprint);
    return decryptSections(body, stream);
  };
  for (const start of repeatedRuns(body)) {
    const block = body.subarray(start, start + 128);
    for (const prefix of prefixes) {
      let rotation = block.indexOf(prefix);
      while (rotation !== -1 && rotation <= 124) {
        const decoded = attempt(block, rotation);
        if (decoded) return decoded;
        rotation = block.indexOf(prefix, rotation + 1);
      }
      for (let wrapped = 125; wrapped < 128; wrapped++) {
        let matches = true;
        for (let index = 0; index < 4; index++) {
          if (block[(wrapped + index) & 127] !== prefix[index]) {
            matches = false;
            break;
          }
        }
        if (!matches) continue;
        const decoded = attempt(block, wrapped);
        if (decoded) return decoded;
      }
    }
  }
  throw new Error('Unsupported CPI protection: could not recover the encryption stream');
}

function decryptSections(body, stream) {
  const sections = [];
  let offset = 0;
  while (offset < body.length) {
    if (offset + 8 > body.length) return undefined;
    const header = xorMasked(body.subarray(offset, offset + 8), stream, 8);
    const tag = header.toString('latin1', 0, 4);
    const size = header.readUInt32BE(4);
    if (!sectionTags.has(tag) || size < 8 || (tag !== 'PACK' && sections.some(section => section.tag === tag))) return undefined;
    const chunkEnd = offset + 8 + size;
    if (chunkEnd > body.length) return undefined;
    let payloadLength;
    if (tag === 'VWDL' || tag === 'VWST') {
      if (size < 16) return undefined;
      payloadLength = size - 16;
    } else if (tag === 'VPRS') {
      if (size < 12) return undefined;
      payloadLength = size - 4;
    } else {
      payloadLength = size - 8;
    }
    const payloadStart = offset + 16;
    if (tag === 'PACK') {
      // The final BLOB can extend into the chunk's alignment padding, which
      // continues the same XOR stream up to the next 16-byte boundary.
      payloadLength = align(chunkEnd, 16) - payloadStart;
    }
    if (payloadLength < 0 || payloadStart + payloadLength > body.length) return undefined;
    let data = xorMasked(body.subarray(payloadStart, payloadStart + payloadLength), stream, payloadLength);
    let pack;
    if (tag === 'PACK') {
      pack = readPack(data);
      if (!pack || data.length - pack.end > trailingBytesLimit) return undefined;
      data = data.subarray(0, pack.end);
    }
    sections.push({ tag, data, pack });
    offset = align(chunkEnd, 16);
    if (offset > body.length) return undefined;
  }
  if (!sections.length) return undefined;
  const packs = sections.filter(section => section.tag === 'PACK').map(section => section.pack);
  if (!packs.length) return undefined;
  return { sections, packs };
}

function encodeHeaderChunk(tag, data) {
  const result = Buffer.alloc(align(8 + data.length, 4));
  result.write(tag, 0, 4, 'latin1');
  result.writeUInt32BE(data.length, 4);
  data.copy(result, 8);
  return result;
}

function buildPpiHeader(chunks) {
  const fields = chunks.filter(chunk => chunk.tag === 'XMDL' || chunk.tag === 'XCCC' || chunk.tag === 'XPID');
  const encoded = fields.map(chunk => encodeHeaderChunk(chunk.tag, chunk.data));
  const headerSize = encoded.reduce((total, chunk) => total + chunk.length, 0);
  const marker = Buffer.alloc(8);
  marker.write('XPIH', 0, 4, 'latin1');
  marker.writeUInt32BE(headerSize, 4);
  return Buffer.concat([marker, ...encoded]);
}

function encodeSection(tag, data) {
  const header = Buffer.alloc(8);
  header.write(tag, 0, 4, 'latin1');
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
}

function buildPpi(headerChunks, sections) {
  const parts = [buildPpiHeader(headerChunks)];
  for (const section of sections) {
    const encoded = encodeSection(section.tag, section.data);
    parts.push(encoded);
    if (encoded.length % 4 !== 0) parts.push(Buffer.alloc(align(encoded.length, 4) - encoded.length));
  }
  return Buffer.concat(parts);
}

function readPpi(bytes) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length >= 16, 'Invalid PPI file length');
  assert.equal(bytes.toString('latin1', 0, 4), 'XPIH', 'Invalid PPI file header');
  const headerSize = bytes.readUInt32BE(4);
  assert.ok(headerSize >= 16 && 8 + headerSize <= bytes.length && headerSize % 4 === 0, 'Invalid PPI header size');
  const chunks = [];
  let offset = 8;
  const headerEnd = 8 + headerSize;
  while (offset < headerEnd) {
    assert.ok(offset + 8 <= headerEnd, 'Truncated PPI header chunk');
    const tag = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const next = align(dataEnd, 4);
    assert.ok(next <= headerEnd, 'PPI header chunk exceeds its container');
    assert.ok(['XMDL', 'XCCC', 'XPID', 'XPIP'].includes(tag), 'Unexpected PPI header field: ' + tag);
    chunks.push({ tag, data: bytes.subarray(dataStart, dataEnd) });
    offset = next;
  }
  assert.ok(offset === headerEnd, 'Invalid PPI header layout');
  assert.ok(chunks.some(chunk => chunk.tag === 'XMDL') && chunks.some(chunk => chunk.tag === 'XPID'), 'Incomplete PPI header');
  const sections = [];
  let cursor = headerEnd;
  while (cursor < bytes.length) {
    assert.ok(cursor + 8 <= bytes.length, 'Truncated PPI section header');
    const tag = bytes.toString('latin1', cursor, cursor + 4);
    const size = bytes.readUInt32BE(cursor + 4);
    const dataStart = cursor + 8;
    const dataEnd = dataStart + size;
    assert.ok(sectionTags.has(tag), 'Unexpected PPI section: ' + tag);
    assert.ok(dataEnd <= bytes.length, 'PPI section exceeds the file');
    assert.ok(tag === 'PACK' || !sections.some(section => section.tag === tag), 'Duplicate PPI section: ' + tag);
    sections.push({ tag, data: bytes.subarray(dataStart, dataEnd) });
    cursor = align(dataEnd, 4);
    if (cursor > bytes.length) throw new Error('PPI section padding exceeds the file');
  }
  const packed = sections.filter(section => section.tag === 'PACK');
  assert.ok(packed.length > 0, 'PPI pack has no PACK section');
  const packs = packed.map(section => {
    const pack = readPack(section.data);
    assert.ok(pack, 'Invalid PPI PACK payload');
    return pack;
  });
  return { chunks, sections, packs };
}

function summarizePacks(packs) {
  const counts = new Map();
  let items = 0;
  for (const pack of packs) {
    items += pack.items;
    for (const [type, count] of pack.counts) counts.set(type, (counts.get(type) ?? 0) + count);
  }
  return {
    title: packs.map(pack => pack.title).join(' + '),
    items,
    counts: Object.fromEntries(counts),
    waveSizeWarnings: 0,
  };
}

export function validatePpi(bytes) {
  const { packs } = readPpi(bytes);
  return summarizePacks(packs);
}

export function convertCpi(bytes) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length >= 200, 'Invalid CPI file length');
  const header = readXpihHeader(bytes);
  assert.ok(header.dataOffset < bytes.length, 'CPI pack has no payload');
  const body = bytes.subarray(header.dataOffset);
  const decoded = recoverSections(body);
  const ppi = buildPpi(header.chunks, decoded.sections);
  const summary = validatePpi(ppi);
  assert.equal(summary.items, decoded.packs.reduce((total, pack) => total + pack.items, 0));
  return { ppi, summary };
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeChunk } from '../src/chunks.mjs';
import { convertCpi, validatePpi } from '../src/cpi.mjs';
import { convertPack, extensionOf, isSupportedExtension, outputExtensionFor } from '../src/convert.mjs';
import { buildCpi, expandMask, packPayload } from './synthetic-cpi.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sample = name => join(root, 'Sample files', name);

function paddedSection(tag, data) {
  const header = Buffer.alloc(8);
  header.write(tag, 0, 4, 'latin1');
  header.writeUInt32BE(data.length, 4);
  const chunk = Buffer.concat([header, data]);
  return chunk.length % 4 === 0 ? chunk : Buffer.concat([chunk, Buffer.alloc(4 - (chunk.length % 4))]);
}

function expectedPpi(fields, sections) {
  const header = Buffer.concat(fields.map(([tag, data]) => encodeChunk(tag, data)));
  const marker = Buffer.alloc(8);
  marker.write('XPIH', 0, 4, 'latin1');
  marker.writeUInt32BE(header.length, 4);
  return Buffer.concat([marker, header, ...sections.map(section => paddedSection(section.tag, section.data))]);
}

function pattern(length, start = 1) {
  const data = Buffer.alloc(length);
  for (let index = 0; index < length; index++) data[index] = (index * 37 + start) & 0xff;
  return data;
}

test('builds a PPI from a multi-section CPI and keeps the CPI pack ID', () => {
  const pack = packPayload('Demo Pack', [
    ['Demo Style', 'sty', pattern(310)],
    ['Demo Voice', 'vce', pattern(500)],
    ['Drum Kit', 'drm', Buffer.concat([Buffer.alloc(700), pattern(130)])],
  ]);
  const vwdl = Buffer.concat([pattern(64, 3), Buffer.alloc(1024), pattern(100, 9)]);
  const vwst = Buffer.concat([Buffer.alloc(2600), pattern(129, 5), Buffer.alloc(520)]);
  const vprs = Buffer.concat([Buffer.from('UTG VPRM 26 12 28 22 35 A    10 ', 'latin1'), pattern(300, 7), Buffer.alloc(256)]);
  const xpid = Buffer.from('a1b2c3d4', 'hex');
  const sections = [
    { tag: 'VWDL', data: vwdl },
    { tag: 'VWST', data: vwst },
    { tag: 'VPRS', data: vprs },
    { tag: 'PACK', data: pack },
  ];
  const { bytes } = buildCpi({ model: 'PSR-SX920', xpid, sections });
  const { ppi, summary } = convertCpi(bytes);
  assert.deepEqual(summary, { title: 'Demo Pack', items: 3, counts: { sty: 1, vce: 1, drm: 1 }, waveSizeWarnings: 0 });
  const expected = expectedPpi([
    ['XMDL', Buffer.from('PSR-SX920', 'ascii')],
    ['XCCC', Buffer.from('UTF-8', 'ascii')],
    ['XPID', xpid],
  ], sections);
  assert.deepEqual(ppi, expected);
  assert.deepEqual(summary, validatePpi(ppi));
});

test('converts a PACK-only CPI and drops trailing alignment bytes outside the chunks', () => {
  const pack = packPayload('RussianClassical 001', [
    ['01 Waltz', 'sty', Buffer.concat([Buffer.alloc(600), pattern(77, 2)])],
    ['02 Allegro', 'sty', pattern(333, 4)],
  ]);
  const seed = Buffer.from('c37f2126068db57926254403259203f6', 'hex');
  // A trailing region mirrors the real SX600 sample: junk alignment bytes and a trailer.
  const trailer = Buffer.concat([pattern(2, 8), pattern(12, 11)]);
  const region = Buffer.concat([pack, trailer]);
  const mask = expandMask(seed);
  const bodyLength = Math.ceil((16 + region.length) / 16) * 16;
  const body = Buffer.alloc(bodyLength);
  const header = Buffer.alloc(8);
  header.write('PACK', 0, 4, 'latin1');
  header.writeUInt32BE(region.length, 4);
  for (let index = 0; index < 8; index++) body[index] = header[index] ^ mask[index];
  Buffer.from('e55a6525231fb6fe', 'hex').copy(body, 8);
  for (let index = 0; index < region.length; index++) body[16 + index] = region[index] ^ mask[index & 127];
  const csec = encodeChunk('CSEC', Buffer.alloc(80, 0x11));
  const cpiFile = buildPackedCpi(body, csec);
  const { ppi } = convertCpi(cpiFile);
  const expected = expectedPpi([
    ['XMDL', Buffer.from('PSR-SX600', 'ascii')],
    ['XCCC', Buffer.from('UTF-8', 'ascii')],
    ['XPID', Buffer.from('0a0b0c0d', 'hex')],
  ], [{ tag: 'PACK', data: pack }]);
  assert.deepEqual(ppi, expected);
});

function buildPackedCpi(body, csec) {
  const header = Buffer.concat([
    encodeChunk('XMDL', Buffer.from('PSR-SX600', 'ascii')),
    encodeChunk('XCCC', Buffer.from('UTF-8', 'ascii')),
    encodeChunk('XPID', Buffer.from('0a0b0c0d', 'hex')),
  ]);
  const marker = Buffer.alloc(8);
  marker.write('XPIH', 0, 4, 'latin1');
  marker.writeUInt32BE(header.length, 4);
  return Buffer.concat([marker, header, csec, body]);
}

function ppiView(bytes) {
  assert.equal(bytes.toString('latin1', 0, 4), 'XPIH');
  const headerEnd = 8 + bytes.readUInt32BE(4);
  const header = [];
  let offset = 8;
  while (offset < headerEnd) {
    const tag = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32BE(offset + 4);
    header.push({ tag, data: bytes.subarray(offset + 8, offset + 8 + size) });
    offset += Math.ceil((8 + size) / 4) * 4;
  }
  const sections = [];
  let cursor = headerEnd;
  while (cursor < bytes.length) {
    const tag = bytes.toString('latin1', cursor, cursor + 4);
    const size = bytes.readUInt32BE(cursor + 4);
    sections.push({ tag, data: bytes.subarray(cursor + 8, cursor + 8 + size) });
    cursor += Math.ceil((8 + size) / 4) * 4;
  }
  return { header, sections };
}

test('supports models without an encoding field and other keystream seeds', () => {
  const seeds = [
    '00112233445566778899aabbccddeeff',
    'ffeeddccbbaa99887766554433221100',
    '5b0e77a1c4d2093f8a6b1e0d92c3f45a',
  ];
  for (const seedHex of seeds) {
    const pack = packPayload('Seed Test', [
      ['Blip', 'vce', Buffer.concat([Buffer.alloc(400), pattern(64, 3)])],
    ]);
    const vwst = Buffer.concat([Buffer.alloc(420), pattern(140, 21)]);
    const { bytes } = buildCpi({
      model: 'PSR-S970', encoding: null, xpid: Buffer.from('55667788', 'hex'),
      seed: Buffer.from(seedHex, 'hex'), sections: [{ tag: 'VWST', data: vwst }, { tag: 'PACK', data: pack }],
    });
    const { ppi, summary } = convertCpi(bytes);
    assert.equal(summary.title, 'Seed Test');
    const view = ppiView(ppi);
    assert.deepEqual(view.header.map(field => field.tag), ['XMDL', 'XPID']);
    assert.deepEqual(view.sections.map(section => section.tag), ['VWST', 'PACK']);
    assert.deepEqual(view.sections[0].data, vwst);
    assert.deepEqual(summary.counts, { vce: 1 });
  }
});

test('converts a multi-pack CPI whose later packs carry pack-level fields', () => {
  const first = packPayload('First Pack', [
    ['Piano', 'vce', pattern(300, 3)],
    ['Strings', 'vce', pattern(260, 4)],
  ]);
  const second = packPayload('Second Pack', [
    ['Lead', 'sa2', Buffer.concat([Buffer.alloc(380), pattern(70, 5)])],
  ], [['EEXT', 'cpf']]);
  const third = packPayload('Third Pack', [
    ['Style A', 'sty', pattern(420, 6)],
    ['Style B', 'sty', pattern(510, 7)],
    ['Drum Kit', 'drm', pattern(260, 8)],
  ], [['EEXT', 'cpf']]);
  const vwdl = Buffer.concat([pattern(32, 2), Buffer.alloc(700), pattern(48, 9)]);
  const vprs = Buffer.concat([Buffer.from('UTG VPRM 21 04 13 19 15 A     0 ', 'latin1'), pattern(320, 7), Buffer.alloc(128)]);
  const sections = [
    { tag: 'VWDL', data: vwdl },
    { tag: 'VPRS', data: vprs },
    { tag: 'PACK', data: first },
    { tag: 'PACK', data: second },
    { tag: 'PACK', data: third },
  ];
  const { bytes } = buildCpi({ model: 'Genos', xpid: Buffer.from('81bad1c5', 'hex'), sections, seed: Buffer.from('9c41d05e7712ab34cd56ef7801a2b3c4', 'hex') });
  const { ppi, summary } = convertCpi(bytes);
  assert.deepEqual(summary, {
    title: 'First Pack + Second Pack + Third Pack', items: 6,
    counts: { vce: 2, sa2: 1, sty: 2, drm: 1 }, waveSizeWarnings: 0,
  });
  const expected = expectedPpi([
    ['XMDL', Buffer.from('Genos', 'ascii')],
    ['XCCC', Buffer.from('UTF-8', 'ascii')],
    ['XPID', Buffer.from('81bad1c5', 'hex')],
  ], sections);
  assert.deepEqual(ppi, expected);
  assert.deepEqual(validatePpi(ppi), summary);
  const duplicateWaves = buildCpi({
    sections: [{ tag: 'VWDL', data: vwdl }, { tag: 'VWDL', data: vwdl }, { tag: 'PACK', data: first }],
  }).bytes;
  assert.throws(() => convertCpi(duplicateWaves), /Unsupported CPI protection/);
});

test('rejects files that are not recoverable CPIs', () => {
  assert.throws(() => convertCpi(Buffer.alloc(64)), /Invalid CPI file length/);
  assert.throws(() => convertCpi(Buffer.alloc(512, 7)), /Invalid CPI file header/);
  assert.throws(() => convertCpi(Buffer.concat([Buffer.from('XPIH'), Buffer.alloc(508)])), /Invalid CPI header size/);
  const pack = packPayload('Broken', [['Item', 'sty', pattern(300, 2)]]);
  const { bytes } = buildCpi({ sections: [{ tag: 'PACK', data: pack }] });
  // Corrupting the body destroys the repeating mask structure.
  const broken = Buffer.from(bytes);
  broken.fill(0, 144, 400);
  assert.throws(() => convertCpi(broken), /Unsupported CPI protection|Invalid CPI/);
});

test('dispatches by extension and writes the PPI through the Node worker', () => {
  assert.equal(extensionOf('/tmp/My Pack.CPI'), '.cpi');
  assert.equal(extensionOf('pack.cpf'), '.cpf');
  assert.equal(extensionOf('pack.ppf'), '.ppf');
  assert.equal(outputExtensionFor('pack.CPI'), '.ppi');
  assert.equal(outputExtensionFor('pack.cpf'), '.ppf');
  assert.equal(isSupportedExtension('pack.cpi'), true);
  assert.equal(isSupportedExtension('pack.ppi'), false);
  assert.throws(() => convertPack(Buffer.alloc(0), 'pack.ppi'), /Unsupported input format/);

  const pack = packPayload('Worker Pack', [['One', 'sty', Buffer.concat([Buffer.alloc(300), pattern(64)])]]);
  const { bytes } = buildCpi({ sections: [{ tag: 'PACK', data: pack }] });
  const result = convertPack(bytes, 'anything.cpi');
  assert.equal(result.extension, '.ppi');
  assert.equal(result.summary.title, 'Worker Pack');

  const directory = mkdtempSync(join(tmpdir(), 'cpi-worker-'));
  try {
    const input = join(directory, 'example.cpi');
    const staged = join(directory, '.staged.ppi.part');
    writeFileSync(input, bytes, { flag: 'wx' });
    const worker = spawnSync(process.execPath, [join(root, 'src/worker.mjs'), input, staged], { encoding: 'utf8' });
    assert.equal(worker.status, 0, worker.stderr);
    assert.deepEqual(JSON.parse(worker.stdout), { ok: true, title: 'Worker Pack', items: 1, warnings: 0 });
    assert.deepEqual(readFileSync(staged), result.output);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [name, check] of [
  ['RussianClassical_SX600.cpi', (result) => {
    assert.deepEqual(result.summary, { title: 'RussianClassical 001', items: 20, counts: { sty: 20 }, waveSizeWarnings: 0 });
    const view = ppiView(result.ppi);
    assert.deepEqual(view.header.map(field => field.tag), ['XMDL', 'XCCC', 'XPID']);
    assert.equal(view.header[0].data.toString('ascii'), 'PSR-SX600');
    assert.equal(view.header[1].data.toString('ascii'), 'UTF-8');
    assert.equal(view.header[2].data.toString('hex'), '4095fb38');
    assert.deepEqual(view.sections.map(section => section.tag), ['PACK']);
  }],
  ['Trance.cpi', (result) => {
    assert.deepEqual(result.summary, { title: 'Trance Master', items: 100, counts: { vce: 61, drm: 3, STY: 36 }, waveSizeWarnings: 0 });
    const reference = readFileSync(sample('Trance.ppi'));
    assert.equal(result.ppi.length, reference.length);
    const differences = [];
    for (let index = 0; index < reference.length; index++) {
      if (reference[index] !== result.ppi[index]) differences.push(index);
    }
    // The only difference from YEM's own PPI is the 4-byte pack ID, which keeps the CPI ID.
    assert.deepEqual(differences, [52, 53, 54, 55]);
    assert.equal(result.ppi.subarray(52, 56).toString('hex'), '165808e0');
  }],
]) {
  test(`converts the real ${name} sample when it is present`, { skip: !existsSync(sample(name)) || (name === 'Trance.cpi' && !existsSync(sample('Trance.ppi'))) }, () => {
    check(convertCpi(readFileSync(sample(name))));
  });
}

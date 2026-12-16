import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readChunks } from '../src/chunks.mjs';
import { convertCpf } from '../src/convert.mjs';
import { validatePpf } from '../src/ppf.mjs';
import { mask, packId, syntheticCpf, voiceId, voiceName, waveId, waveName } from './synthetic-cpf.mjs';

test('CPF filename changes preserve title, items and waveform content', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cpf-ppf-test-'));
  const paths = [join(directory, 'example.cpf'), join(directory, '다른 이름.cpf')];
  // This UTF-8 title occupies exactly 16 bytes, so the CPF has a full padding block.
  const title = '테스트 Pack12';
  assert.equal(Buffer.byteLength(title), 16);
  const { bytes, voice, wave } = syntheticCpf(title);
  try {
    for (const path of paths) writeFileSync(path, bytes, { flag: 'wx' });
    const [first, renamed] = paths.map(path => convertCpf(readFileSync(path)));
    assert.deepEqual(first.ppf, renamed.ppf);
    assert.deepEqual(first.summary, { title, items: 2, counts: { uvf: 1, APCp: 1 }, waveSizeWarnings: 0 });
    const [marker, uid, titleField, voiceItem, waveItem] = [...readChunks(first.ppf)];
    assert.deepEqual([marker.tag, uid.tag, titleField.tag, voiceItem.tag, waveItem.tag],
      ['XPFH', 'EUID', 'ETIT', 'BLOB', 'BLOB']);
    assert.deepEqual(uid.data, packId);
    assert.deepEqual(titleField.data, Buffer.from(title));
    for (const [blob, id, name, type, contents] of [
      [voiceItem, voiceId, voiceName, 'uvf', voice],
      [waveItem, waveId, waveName, 'APCp', wave],
    ]) {
      assert.deepEqual([...readChunks(blob.data)], [
        { tag: 'EUID', data: id }, { tag: 'ETIT', data: name },
        { tag: 'EEXT', data: Buffer.from(type) }, { tag: 'FBIN', data: contents },
      ]);
    }
  } finally {
    for (const path of paths) {
      try {
        unlinkSync(path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    rmdirSync(directory);
  }
});

test('Rejects a CPF with a missing waveform and a truncated PPF', () => {
  assert.throws(() => convertCpf(syntheticCpf('Sample kit', '404.APCp').bytes), /missing waveform references.*404\.APCp/);
  const { ppf } = convertCpf(syntheticCpf('Sample kit').bytes);
  assert.throws(() => validatePpf(ppf.subarray(0, -1)), /chunk exceeds its container/);
});

test('Preserves embedded WAV, MP3 and UTF-8 TXT items and rejects malformed payloads', () => {
  const wav = Buffer.alloc(46);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM, mono, 16 bit
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(2, 40);
  const mp3 = Buffer.alloc(417); // One 128 kb/s MPEG-1 Layer III frame at 44.1 kHz.
  Buffer.from('fffb9000', 'hex').copy(mp3);
  const txt = Buffer.from('Pack notes · 안내\r\n');
  const contents = [wav, mp3, txt];
  const extraItems = ['WAV', 'mp3', 'txt'].map((type, index) => ({
    id: Buffer.from((index + 100).toString(16).padStart(32, '0')),
    title: Buffer.from('Embedded ' + type), type, contents: contents[index],
  }));
  const { ppf, summary } = convertCpf(syntheticCpf('Embedded files', '123.APCp', { extraItems }).bytes);
  assert.deepEqual(summary.counts, { uvf: 1, WAV: 1, mp3: 1, txt: 1, APCp: 1 });
  for (const [index, blob] of [...readChunks(ppf)].slice(4, 7).entries()) {
    const fields = [...readChunks(blob.data)];
    assert.deepEqual(fields[1].data, extraItems[index].title);
    assert.deepEqual(fields[2].data, Buffer.from(extraItems[index].type));
    assert.deepEqual(fields.at(-1).data, contents[index]);
  }
  for (const [index, bad] of [wav.subarray(0, -1), mp3.subarray(0, -1), Buffer.from([0xff])].entries()) {
    const item = { ...extraItems[index], contents: bad };
    assert.throws(() => convertCpf(syntheticCpf('Invalid item', '123.APCp', { extraItems: [item] }).bytes),
      new RegExp('Invalid PPF ' + item.type.toUpperCase()));
  }
});

test('Renumbers duplicate waveform IDs while preserving the waves and their UVF links', () => {
  const { wave } = syntheticCpf('Wave');
  const otherWave = Buffer.from(wave);
  otherWave[16] ^= 1;
  const reserved = Buffer.from('{ad012345-0000-0000-0000-000000000003}');
  const extraItems = [
    { id: waveId, title: Buffer.from('124'), type: 'APCp', contents: otherWave },
    { id: reserved, title: Buffer.from('125'), type: 'APCp', contents: wave },
  ];
  const reference = '123.APCp</waveFilePath><waveFilePath>124.APCp';
  const { bytes, voice } = syntheticCpf('Repeated wave ID', reference, { extraItems });
  const { ppf, summary } = convertCpf(bytes);
  assert.deepEqual(convertCpf(bytes).ppf, ppf);
  assert.equal(summary.items, 4);
  const [voiceItem, firstWave, reservedWave, renamedWave] = [...readChunks(ppf)].slice(3)
    .map(chunk => [...readChunks(chunk.data)]);
  assert.deepEqual(voiceItem.at(-1).data, voice);
  assert.deepEqual(firstWave[0].data, waveId);
  assert.deepEqual(firstWave[1].data, Buffer.from('124'));
  assert.deepEqual(firstWave.at(-1).data, otherWave);
  assert.deepEqual(reservedWave[0].data, reserved);
  assert.deepEqual(renamedWave[0].data, Buffer.from('{ad012345-0000-0000-0000-000000000004}'));
  assert.deepEqual(renamedWave[1].data, waveName);
  assert.deepEqual(renamedWave.at(-1).data, wave);
});

test('Rejects duplicate CPF item IDs without distinct waveform names and payload types', () => {
  const { wave } = syntheticCpf('Wave');
  for (const item of [
    { id: waveId, title: waveName, type: 'APCp', contents: wave },
    { id: waveId, title: Buffer.from('124'), type: 'txt', contents: Buffer.from('Note') },
    { id: voiceId, title: Buffer.from('124'), type: 'APCp', contents: wave },
  ]) {
    assert.throws(() => convertCpf(syntheticCpf('Invalid duplicate', '123.APCp', { extraItems: [item] }).bytes),
      /Duplicate CPF item ID/);
  }
});

test('Converts a standalone CPF with the legacy UVF version between namespace attributes', () => {
  const { bytes, voice } = syntheticCpf('Legacy voice', '123.APCp', { legacyXml: true });
  const { ppf, summary } = convertCpf(bytes);
  assert.deepEqual(summary.counts, { uvf: 1, APCp: 1 });
  const voiceItem = [...readChunks(ppf)].find(chunk => chunk.tag === 'BLOB');
  assert.deepEqual([...readChunks(voiceItem.data)].at(-1).data, voice);
});

test('Rejects a malformed CPF title instead of guessing its length', () => {
  const { bytes } = syntheticCpf('Sample kit');
  // Replace the title padding's length byte with an impossible value.
  bytes[104 + 80 + 15] = 0x20 ^ mask[15];
  assert.throws(() => convertCpf(bytes), /Invalid CPF pack title padding length/);
});

test('Converts an aligned typed waveform followed by a full CPF padding block', () => {
  const { bytes, wave } = syntheticCpf('Final waveform', '123.APCp', { finalTypedWave: true });
  const { ppf, summary } = convertCpf(bytes);
  assert.deepEqual(summary.counts, { uvf: 1, APCp: 1 });
  const lastItem = [...readChunks(ppf)].at(-1);
  assert.deepEqual([...readChunks(lastItem.data)].at(-1).data, wave);
});

const midi = Buffer.from('4d546864000000060000000100604d54726b0000000400ff2f00', 'hex');
const registration = Buffer.from('SpfF\0example');

function fixtureItem(type, contents, index) {
  return {
    id: Buffer.from('{ad012345-0000-0000-0000-' + String(100 + index).padStart(12, '0') + '}'),
    title: Buffer.from('원본 ' + type),
    type,
    contents,
  };
}

test('Validates mixed-case EEXT types and preserves every item field', () => {
  const extraItems = ['STY', 'sty', 'MID', 'mid', 'RGT', 'rgt'].map((type, index) =>
    fixtureItem(type, type.toLowerCase() === 'rgt' ? registration : midi, index));
  const { bytes } = syntheticCpf('Mixed-case pack', '123.APCp', { extraItems });
  const { ppf, summary } = convertCpf(bytes);
  assert.deepEqual(summary.counts, { uvf: 1, STY: 1, sty: 1, MID: 1, mid: 1, RGT: 1, rgt: 1, APCp: 1 });
  const blobs = [...readChunks(ppf)].filter(chunk => chunk.tag === 'BLOB');
  for (const [index, { id, title, type, contents }] of extraItems.entries()) {
    assert.deepEqual([...readChunks(blobs[index + 1].data)], [
      { tag: 'EUID', data: id }, { tag: 'ETIT', data: title },
      { tag: 'EEXT', data: Buffer.from(type) }, { tag: 'FBIN', data: contents },
    ]);
  }
});

test('Still rejects unknown types and corrupted uppercase MIDI and registration items', () => {
  for (const [type, contents, error] of [
    ['XYZ', midi, /Unsupported PPF item type: XYZ/],
    ['STY', Buffer.from('broken'), /Invalid PPF MIDI payload/],
    ['MID', midi.subarray(0, -1), /Invalid PPF MIDI payload/],
    ['RGT', Buffer.from('broken'), /Invalid PPF item payload/],
  ]) {
    const extraItems = [fixtureItem(type, contents, 0)];
    const { bytes } = syntheticCpf('Invalid item', '123.APCp', { extraItems });
    assert.throws(() => convertCpf(bytes), error);
  }
});
test('Accepts complete legacy mono waves with an overstated FORM extent', () => {
  const wave = Buffer.alloc(62);
  wave.write('FORM');
  wave.write('YTWVCOMM', 8);
  wave.writeUInt32BE(18, 16);
  wave.writeUInt16BE(1, 20);
  wave.writeUInt32BE(4, 22);
  wave.writeUInt16BE(16, 26);
  wave.write('SSND', 38);
  wave.writeUInt32BE(16, 42);

  for (const excess of [2, 4, 6, 8]) {
    wave.writeUInt32BE(wave.length - 8 + excess, 4);
    const { bytes } = syntheticCpf('Legacy wave', '123.APCp', { extraItems: [{
      id: Buffer.from('{ad012345-0000-0000-0000-000000000003}'),
      title: Buffer.from('Legacy wave'), type: 'APCp', contents: wave,
    }] });
    const { ppf, summary } = convertCpf(bytes);
    assert.equal(summary.waveSizeWarnings, excess === 8 ? 1 : 0);
    assert.ok(ppf.includes(wave), 'preserves original waveform bytes');
  }

  wave.writeUInt32BE(wave.length - 8 + 4, 4);
  wave.writeUInt32BE(6, 22);
  const { bytes } = syntheticCpf('Short wave', '123.APCp', { extraItems: [{
    id: Buffer.from('{ad012345-0000-0000-0000-000000000003}'),
    title: Buffer.from('Short wave'), type: 'APCp', contents: wave,
  }] });
  assert.equal(convertCpf(bytes).summary.waveSizeWarnings, 1);
});

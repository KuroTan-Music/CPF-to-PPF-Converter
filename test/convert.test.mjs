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

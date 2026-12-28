import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { convertCpf, convertCpi } from '../src/convert.mjs';
import { syntheticCpf } from '../test/synthetic-cpf.mjs';
import { buildCpi, packPayload } from '../test/synthetic-cpi.mjs';

const code = await readFile(new URL('./dist/worker.js', import.meta.url), 'utf8');

function loadWorker() {
  const replies = [];
  const self = { postMessage: (data, transfer = []) => replies.push(structuredClone(data, { transfer })) };
  // Use a fresh global environment to exercise the browser bundle without Node's Buffer.
  runInNewContext(code, { self, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer });
  return async (bytes, name) => {
    await self.onmessage({ data: { file: new Blob([bytes]), name } });
    assert.equal(replies.length, 1);
    return replies.shift();
  };
}

test('the browser worker returns the same PPF bytes and summary as Node', async () => {
  const worker = loadWorker();
  for (const options of [{}, { legacyXml: true }, { finalTypedWave: true }]) {
    const { bytes } = syntheticCpf('테스트 Pack12', undefined, options);
    const expected = convertCpf(bytes);
    const result = await worker(bytes, 'example.cpf');
    assert.equal(result.code, undefined, result.detail);
    assert.equal(result.extension, '.ppf');
    assert.deepEqual(Buffer.from(result.buffer, result.byteOffset, result.byteLength), expected.ppf);
    assert.deepEqual(result.summary, expected.summary);
  }
});

test('the browser worker converts a CPI pack to PPI bytes and summary like Node', async () => {
  const worker = loadWorker();
  const pack = packPayload('Browser Trance', [['Lead', 'vce', Buffer.concat([Buffer.alloc(400), Buffer.from('wave data')])]]);
  const { bytes } = buildCpi({ model: 'PSR-SX920', sections: [{ tag: 'PACK', data: pack }] });
  const expected = convertCpi(bytes);
  const result = await worker(bytes, 'Browser Trance.CPI');
  assert.equal(result.code, undefined, result.detail);
  assert.equal(result.extension, '.ppi');
  assert.deepEqual(Buffer.from(result.buffer, result.byteOffset, result.byteLength), expected.ppi);
  assert.deepEqual(result.summary, expected.summary);
});

test('the worker reports invalid packs and can process the next file', async () => {
  const worker = loadWorker();
  const bad = syntheticCpf('Missing wave', '404.APCp').bytes;
  const result = await worker(bad, 'bad.cpf');
  assert.equal(result.code, 'invalidPack');
  assert.match(result.detail, /missing waveform references.*404\.APCp/);
  assert.equal((await worker(syntheticCpf('Valid pack').bytes, 'valid.cpf')).summary.items, 2);
  const brokenCpi = await worker(Buffer.alloc(600, 3), 'broken.cpi');
  assert.equal(brokenCpi.code, 'invalidPack');
  assert.match(brokenCpi.detail, /Invalid CPI file header/);
  const unsupported = await worker(Buffer.alloc(600), 'pack.ppi');
  assert.equal(unsupported.code, 'invalidPack');
  assert.match(unsupported.detail, /Unsupported input format/);
});

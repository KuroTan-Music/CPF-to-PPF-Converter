import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { convertCpf } from '../src/convert.mjs';
import { syntheticCpf } from '../test/synthetic-cpf.mjs';

const code = await readFile(new URL('./dist/worker.js', import.meta.url), 'utf8');

function loadWorker() {
  const replies = [];
  const self = { postMessage: (data, transfer = []) => replies.push(structuredClone(data, { transfer })) };
  // Use a fresh global environment to exercise the browser bundle without Node's Buffer.
  runInNewContext(code, { self, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer });
  return async file => {
    await self.onmessage({ data: file });
    assert.equal(replies.length, 1);
    return replies.shift();
  };
}

test('the browser worker returns the same PPF bytes and summary as Node', async () => {
  const worker = loadWorker();
  for (const options of [{}, { legacyXml: true }, { finalTypedWave: true }]) {
    const { bytes } = syntheticCpf('테스트 Pack12', undefined, options);
    const expected = convertCpf(bytes);
    const result = await worker(new Blob([bytes]));
    assert.equal(result.code, undefined, result.detail);
    assert.deepEqual(Buffer.from(result.buffer, result.byteOffset, result.byteLength), expected.ppf);
    assert.deepEqual(result.summary, expected.summary);
  }
});

test('the worker reports invalid packs and can process the next file', async () => {
  const worker = loadWorker();
  const bad = syntheticCpf('Missing wave', '404.APCp').bytes;
  const result = await worker(new Blob([bad]));
  assert.equal(result.code, 'invalidPack');
  assert.match(result.detail, /missing waveform references.*404\.APCp/);
  assert.equal((await worker(new Blob([syntheticCpf('Valid pack').bytes]))).summary.items, 2);
});

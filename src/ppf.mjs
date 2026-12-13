import assert from 'node:assert/strict';
import { readChunks } from './chunks.mjs';
import { readPng } from './png.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });
const packIdPattern = /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;
const itemIdPattern = /^(?:\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}|[0-9a-f]{32,64})$/i;
const midiTypes = new Set(['prs', 'sty', 'mid', 'scp', 'sst', 'pad', 'aus']);
const waveElement = /<(waveFile|waveFilePath)>([^<]*)<\/\1>/g;
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

function readWavePath(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (entity, key) => {
    if (key.startsWith('#x')) return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
    if (key.startsWith('#')) return String.fromCodePoint(Number.parseInt(key.slice(1), 10));
    return entities.get(key) ?? entity;
  });
}

export function validatePpf(bytes) {
  const chunks = readChunks(bytes);
  const marker = chunks.next().value;
  const packUid = chunks.next().value;
  const packTitle = chunks.next().value;
  assert.equal(marker?.tag, 'XPFH', 'Missing PPF marker');
  assert.equal(marker.data.length, 0, 'Invalid PPF marker');
  assert.equal(packUid?.tag, 'EUID', 'Missing PPF pack ID');
  assert.match(decoder.decode(packUid.data), packIdPattern, 'Malformed PPF pack ID');
  assert.equal(packTitle?.tag, 'ETIT', 'Missing PPF pack title');
  const title = decoder.decode(packTitle.data);
  assert.ok(title.length > 0, 'Empty PPF pack title');

  const seen = new Set();
  const waves = new Set();
  const references = new Set();
  const counts = new Map();
  let iconSeen = false;
  let waveSizeWarnings = 0;
  for (const chunk of chunks) {
    if (!iconSeen && seen.size === 0 && chunk.tag === 'EICQ') {
      readPng(chunk.data);
      iconSeen = true;
      continue;
    }

    assert.equal(chunk.tag, 'BLOB', 'Unexpected PPF pack chunk');
    const fields = [...readChunks(chunk.data)];
    assert.match(fields.map(field => field.tag).join(','), /^EUID,ETIT(?:,EEXT)?(?:,EICO)?,FBIN$/,
      'Unexpected PPF item fields');
    const uid = decoder.decode(fields[0].data);
    assert.match(uid, itemIdPattern, 'Malformed PPF item ID');
    assert.ok(!seen.has(uid), 'Duplicate PPF item ID');
    seen.add(uid);
    const name = decoder.decode(fields[1].data);
    const typeField = fields.find(field => field.tag === 'EEXT');
    const originalType = typeField ? decoder.decode(typeField.data) : '';
    const type = originalType.toLowerCase();
    const payload = fields.at(-1).data;
    counts.set(originalType, (counts.get(originalType) ?? 0) + 1);

    if (type === 'apcp') {
      assert.ok(payload.length >= 12 && payload.toString('latin1', 0, 4) === 'FORM' &&
        payload.toString('latin1', 8, 12) === 'YTWV', 'Invalid PPF wave payload');
      if (payload.readUInt32BE(4) + 8 !== payload.length) waveSizeWarnings++;
      const key = name + '.APCp';
      assert.ok(!waves.has(key), 'Duplicate PPF waveform name');
      waves.add(key);
    } else if (type === 'uvf') {
      const xml = decoder.decode(payload);
      assert.match(xml, /^(?:\s*<\?xml[^?]*\?>)?\s*<uvf:voiceData[\s>]/u, 'Invalid UVF root');
      assert.match(xml, /<\/uvf:voiceData>\s*$/u, 'Incomplete UVF root');
      for (const match of xml.matchAll(waveElement)) references.add(readWavePath(match[2]));
    } else if (midiTypes.has(type)) {
      assert.ok(payload.length >= 22 && payload.toString('latin1', 0, 4) === 'MThd' &&
        payload.readUInt32BE(4) === 6 && payload.toString('latin1', 14, 18) === 'MTrk' &&
        payload.readUInt32BE(18) <= payload.length - 22,
      'Invalid PPF MIDI payload');
    } else if (type === 'rgt' || type === 'tsv') {
      assert.equal(payload.toString('latin1', 0, 4), type === 'rgt' ? 'SpfF' : 'TITL', 'Invalid PPF item payload');
    } else {
      throw new Error('Unsupported PPF item type: ' + (originalType || '(missing)'));
    }
  }
  assert.ok(seen.size > 0, 'PPF pack has no items');
  const missing = [...references].filter(reference => !waves.has(reference));
  if (missing.length > 0) throw new Error('PPF contains missing waveform references: ' + missing.slice(0, 5).join(', '));

  return { title, items: seen.size, counts: Object.fromEntries(counts), waveSizeWarnings };
}

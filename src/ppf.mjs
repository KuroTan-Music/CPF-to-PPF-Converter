import assert from 'node:assert/strict';
import { readChunks } from './chunks.mjs';
import { readPng } from './png.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });
const packIdPattern = /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;
const itemIdPattern = /^(?:\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}|[0-9a-f]{32,64})$/i;
const midiTypes = new Set(['prs', 'sty', 'mid', 'scp', 'sst', 'pad', 'aus']);
const waveElement = /<(waveFile|waveFilePath)>([^<]*)<\/\1>/g;
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);
const legacyWaveMetadata = new Set(['MARK', 'INST', 'COMT']);
const mpeg1Bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2Bitrates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const mpeg1SampleRates = [44100, 48000, 32000];

function isRiffWave(payload) {
  if (payload.length < 12 || payload.toString('latin1', 0, 4) !== 'RIFF' ||
      payload.readUInt32LE(4) + 8 !== payload.length || payload.toString('latin1', 8, 12) !== 'WAVE') return false;
  let hasFormat = false;
  let hasData = false;
  for (let offset = 12; offset < payload.length;) {
    if (offset + 8 > payload.length) return false;
    const tag = payload.toString('latin1', offset, offset + 4);
    const size = payload.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > payload.length) return false;
    if (tag === 'fmt ') {
      if (hasFormat || size < 16 || !payload.readUInt16LE(start) || !payload.readUInt16LE(start + 2) ||
          !payload.readUInt32LE(start + 4) || !payload.readUInt16LE(start + 12)) return false;
      hasFormat = true;
    } else if (tag === 'data') {
      if (!hasFormat || hasData || size === 0) return false;
      hasData = true;
    }
  }
  return hasFormat && hasData;
}

function isMp3(payload) {
  let offset = 0;
  if (payload.toString('latin1', 0, 3) === 'ID3') {
    if (payload.length < 10 || ![2, 3, 4].includes(payload[3])) return false;
    const size = payload.subarray(6, 10);
    if (size.some(byte => byte > 127)) return false;
    const footer = payload[3] === 4 && (payload[5] & 0x10) !== 0 ? 10 : 0;
    offset = 10 + size.reduce((length, byte) => length * 128 + byte, 0) + footer;
  }
  const firstFrame = offset;
  while (offset < payload.length) {
    if (offset > firstFrame && payload.length - offset === 128 &&
        payload.toString('latin1', offset, offset + 3) === 'TAG') return true;
    if (offset + 4 > payload.length || payload[offset] !== 0xff || (payload[offset + 1] & 0xe6) !== 0xe2) return false;
    const version = (payload[offset + 1] >> 3) & 3;
    const bitrateIndex = payload[offset + 2] >> 4;
    const rate = mpeg1SampleRates[(payload[offset + 2] >> 2) & 3];
    const bitrate = (version === 3 ? mpeg1Bitrates : mpeg2Bitrates)[bitrateIndex];
    if (version === 1 || !bitrate || !rate) return false;
    const sampleRate = rate / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const padding = (payload[offset + 2] >> 1) & 1;
    offset += Math.floor((version === 3 ? 144000 : 72000) * bitrate / sampleRate) + padding;
  }
  return offset > firstFrame && offset === payload.length;
}

function isUtf8Text(payload) {
  try {
    return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(decoder.decode(payload));
  } catch {
    return false;
  }
}

function isCompleteLegacyWave(payload, declaredSize) {
  // Older COMM/SSND waveforms can overstate the outer FORM extent by a few bytes.
  if (![2, 4, 6].includes(declaredSize - payload.length) || payload.length < 38 ||
      payload.toString('latin1', 12, 16) !== 'COMM' || payload.readUInt32BE(16) !== 18 ||
      payload.readUInt16BE(20) !== 1 || payload.readUInt16BE(26) !== 16) return false;

  const frames = payload.readUInt32BE(22);
  const seen = new Set();
  for (let offset = 38; offset + 8 <= payload.length;) {
    const tag = payload.toString('latin1', offset, offset + 4);
    const size = payload.readUInt32BE(offset + 4);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > payload.length) return false;
    if (tag === 'SSND') {
      return next === payload.length && frames > 0 && size === 8 + frames * 2 &&
        payload.readUInt32BE(start) === 0 && payload.readUInt32BE(start + 4) === 0;
    }
    if (!legacyWaveMetadata.has(tag) || seen.has(tag) || (tag === 'INST' && size !== 20)) return false;
    seen.add(tag);
    offset = next;
  }
  return false;
}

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
    const uid = decoder.decode(fields[0].data).toLowerCase();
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
      const declaredSize = payload.readUInt32BE(4) + 8;
      if (declaredSize !== payload.length && !isCompleteLegacyWave(payload, declaredSize)) waveSizeWarnings++;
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
    } else if (type === 'wav') {
      assert.ok(isRiffWave(payload), 'Invalid PPF WAV audio payload');
    } else if (type === 'mp3') {
      assert.ok(isMp3(payload), 'Invalid PPF MP3 audio payload');
    } else if (type === 'txt') {
      assert.ok(isUtf8Text(payload), 'Invalid PPF TXT payload');
    } else {
      throw new Error('Unsupported PPF item type: ' + (originalType || '(missing)'));
    }
  }
  assert.ok(seen.size > 0, 'PPF pack has no items');
  const missing = [...references].filter(reference => !waves.has(reference));
  if (missing.length > 0) throw new Error('PPF contains missing waveform references: ' + missing.slice(0, 5).join(', '));

  return { title, items: seen.size, counts: Object.fromEntries(counts), waveSizeWarnings };
}

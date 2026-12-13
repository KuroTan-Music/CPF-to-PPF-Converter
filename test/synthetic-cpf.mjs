import { align, encodeChunk } from '../src/chunks.mjs';

export const mask = Buffer.from(Array.from({ length: 128 }, (_, index) => (index * 31 + 63) & 255));
const paddingPattern = Buffer.from('e1018946c73598c04f002b70130cc3', 'hex');
export const packId = Buffer.from('{ad012345-0000-0000-0000-000000000000}');
export const voiceId = Buffer.from('{ad012345-0000-0000-0000-000000000001}');
export const waveId = Buffer.from('{ad012345-0000-0000-0000-000000000002}');
export const voiceName = Buffer.from('테스트 음색');
export const waveName = Buffer.from('123');

function protect(bytes) {
  return bytes.map((byte, index) => byte ^ mask[index % mask.length]);
}

function outerField(tag, data) {
  const size = align(data.length + 1, 16);
  const header = Buffer.alloc(16);
  header.write(tag, 0, 'ascii');
  header.writeUInt32BE(size, 4);
  paddingPattern.copy(header, 8, 0, 7);
  header[15] = 8;
  const payload = Buffer.alloc(size);
  data.copy(payload);
  paddingPattern.copy(payload, data.length, 0, size - data.length - 1);
  payload[size - 1] = data.length % 16;
  return Buffer.concat([protect(header), protect(payload)]);
}

function item(id, title, type, contents) {
  const fields = [encodeChunk('EUID', id), encodeChunk('ETIT', title)];
  if (type) fields.push(encodeChunk('EEXT', Buffer.from(type)));
  fields.push(encodeChunk('FBIN', contents));
  const bytes = Buffer.concat(fields);
  return protect(Buffer.concat([bytes, Buffer.alloc(align(bytes.length, 16) - bytes.length)]));
}

export function syntheticCpf(title, waveReference = '123.APCp', { finalTypedWave = false, extraItems = [], legacyXml = false } = {}) {
  const header = Buffer.alloc(104);
  header.write('XPFH');
  header.writeUInt32BE(8, 4);
  header.write('ENCI', 8);
  header.write('CSEC', 16);
  header.writeUInt32BE(80, 20);
  const uvfNamespace = 'xmlns:uvf="http://www.yamaha.com/uvf"';
  const voiceAttributes = legacyXml ? 'version="1.5" ' + uvfNamespace : uvfNamespace + ' version="1"';
  const voice = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<uvf:voiceData xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' + voiceAttributes + '>\n' +
    '<waveFilePath>' + waveReference + '</waveFilePath>\n</uvf:voiceData>',
  );
  const wave = Buffer.alloc(finalTypedWave ? 32 : 20);
  wave.write('FORM');
  wave.writeUInt32BE(wave.length - 8, 4);
  wave.write(finalTypedWave ? 'YTWVCOMM' : 'YTWVAPCp', 8);
  wave.writeUInt32BE(0x1234abcd, 16);

  return {
    bytes: Buffer.concat([
      header, outerField('EUID', packId), outerField('ETIT', Buffer.from(title)),
      item(voiceId, voiceName, 'uvf', voice),
      ...extraItems.flatMap(({ id, title, type, contents }) => [Buffer.alloc(16), item(id, title, type, contents)]),
      Buffer.alloc(16),
      item(waveId, waveName, finalTypedWave ? 'APCp' : undefined, wave),
      Buffer.alloc(finalTypedWave ? 16 : 0),
    ]),
    voice,
    wave,
  };
}

const xmlTemplates = new Map();
for (const separator of ['\n', '\r\n', '', '\n ']) {
  for (const declaration of [
    '<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0"?>',
    '<?xml version="1.0" encoding="utf-8"?>', '', '\uFEFF<?xml version="1.0" encoding="UTF-8"?>',
  ]) {
    for (const uri of ['http://www.yamaha.com/uvf', 'http://www.yamaha.com/uvf/']) {
      for (const reordered of [false, true]) {
        const attributes = ['xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"', 'xmlns:uvf="' + uri + '"'];
        if (reordered) attributes.reverse();

        for (const whitespace of [' ', '\n ', '\r\n ']) {
          const root = declaration + separator + '<uvf:voiceData' + whitespace;
          const headers = [
            attributes.join(whitespace) + ' version=',
            // Older UVF 1.5 files can place the version between the two namespace attributes.
            [attributes[0], 'version="1.5"', attributes[1]].join(whitespace) + '>',
          ];
          for (const header of headers) {
            const template = Buffer.from(root + header);
            if (template.length < 144) continue;
            const signature = template.readUInt32LE(0) ^ template.readUInt32LE(128);
            const matches = xmlTemplates.get(signature) ?? [];
            matches.push(template);
            xmlTemplates.set(signature, matches);
          }
        }
      }
    }
  }
}

const uidHeader = Buffer.from('4555494400000026', 'hex');
const packHeader = Buffer.from('4555494400000030', 'hex');
const titleTag = Buffer.from('ETIT');
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const guid = /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;
const scanWindow = 32 * 1024 * 1024;

function findFirstItem(body, mask) {
  const marker = uidHeader.map((byte, index) => byte ^ mask[index]);
  for (let offset = body.indexOf(marker); offset >= 0; offset = body.indexOf(marker, offset + 8)) {
    if (offset % 16 !== 0) continue;
    if (titleTag.every((byte, index) => byte === (body[offset + 48 + index] ^ mask[48 + index]))) {
      return offset;
    }
  }
}

function matchesPackId(body, mask) {
  const uid = body.subarray(16, 54).map((byte, index) => byte ^ mask[index]);
  return guid.test(uid.toString('latin1'));
}

function findFromVoiceXml(body, headerMask) {
  const words = new Uint32Array(body.buffer, body.byteOffset, body.length / 4);
  for (let offset = 0; offset + 35 < words.length; offset++) {
    const candidates = xmlTemplates.get(words[offset] ^ words[offset + 32]);
    if (!candidates) continue;
    for (const template of candidates) {
      let matched = true;
      for (let index = 1; index < 4; index++) {
        const signature = template.readUInt32LE(index * 4) ^ template.readUInt32LE(128 + index * 4);
        if ((words[offset + index] ^ words[offset + index + 32]) !== signature) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const mask = template.subarray(0, 128).map((byte, index) => byte ^ body[offset * 4 + index]);
      // Reject false matches from repeated wave data before searching the pack for any items.
      for (let phase = 0; phase < 128; phase += 4) {
        if (!headerMask.every((byte, index) => byte === mask[(phase + index) & 127])) continue;
        const normalized = mask.map((_, index) => mask[(index + phase) & 127]);
        if (!matchesPackId(body, normalized)) continue;
        const firstItem = findFirstItem(body, normalized);
        if (firstItem !== undefined) return { mask: normalized, firstItem };
      }
    }
  }
}

function findFromRepeatedBlock(body, headerMask) {
  const tried = new Set();
  let repeatedFrom = -1;
  for (let offset = 0; offset <= body.length - 128; offset++) {
    if (offset < body.length - 128 && body[offset] === body[offset + 128]) {
      if (repeatedFrom < 0) repeatedFrom = offset;
      continue;
    }
    if (repeatedFrom < 0) continue;
    const start = Math.ceil(repeatedFrom / 128) * 128;
    const length = offset - repeatedFrom;
    repeatedFrom = -1;
    if (length < 128) continue;

    const block = body.subarray(start, start + 128);
    const key = block.toString('hex');
    if (tried.has(key)) continue;
    tried.add(key);
    for (let rotation = 0; rotation < 128; rotation += 4) {
      const bias = body[16] ^ block[rotation] ^ 0x7b;
      if (!headerMask.every((byte, index) => byte === (block[(rotation + index) & 127] ^ bias))) continue;
      const mask = block.map((_, index) => block[(rotation + index) & 127] ^ bias);
      if (!matchesPackId(body, mask)) continue;
      const marker = pngSignature.map((byte, index) => byte ^ mask[index]);
      const icon = body.subarray(0, 4096).indexOf(marker);
      if (icon < 0 || icon % 16 !== 0) continue;
      const firstItem = findFirstItem(body.subarray(0, scanWindow), mask);
      if (firstItem > icon) return { mask, firstItem };
    }
  }
}

export function findCpfPattern(body) {
  const headerMask = packHeader.map((byte, index) => byte ^ body[index]);
  return findFromVoiceXml(body, headerMask) ?? findFromRepeatedBlock(body, headerMask);
}

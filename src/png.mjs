import assert from 'node:assert/strict';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let remainder = byte;
  for (let bit = 0; bit < 8; bit++) {
    remainder = (remainder >>> 1) ^ (remainder & 1 ? 0xedb88320 : 0);
  }
  return remainder;
});

export function readPng(bytes) {
  assert.ok(bytes.subarray(0, 8).equals(signature), 'Invalid PNG signature');
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    assert.ok(end + 4 <= bytes.length, 'Truncated PNG chunk');
    let crc = 0xffffffff;
    for (let index = offset + 4; index < end; index++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 255];
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, bytes.readUInt32BE(end), 'PNG CRC mismatch');
    if (bytes.toString('latin1', offset + 4, offset + 8) === 'IEND') {
      assert.equal(length, 0, 'Invalid PNG end chunk');
      return bytes.subarray(0, end + 4);
    }
    offset = end + 4;
  }
  throw new Error('Missing PNG end chunk');
}

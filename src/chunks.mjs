export const align = (length, boundary) => Math.ceil(length / boundary) * boundary;

export function* readChunks(bytes) {
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error('Truncated PPF chunk header');
    const tag = bytes.toString('latin1', offset, offset + 4);
    const length = bytes.readUInt32BE(offset + 4);
    const start = offset + 8;
    offset = start + align(length, 4);
    if (offset > bytes.length) throw new Error('PPF chunk exceeds its container');
    yield { tag, data: bytes.subarray(start, start + length) };
  }
}

export function encodeChunk(tag, bytes) {
  const result = Buffer.alloc(8 + align(bytes.length, 4));
  writeChunk(result, 0, tag, bytes);
  return result;
}

export function writeChunk(buffer, offset, tag, data) {
  buffer.write(tag, offset, 4, 'ascii');
  buffer.writeUInt32BE(data.length, offset + 4);
  const start = offset + 8;
  data.copy(buffer, start);
  const end = start + align(data.length, 4);
  buffer.fill(0, start + data.length, end);
  return end;
}

import { convertPack } from '../src/convert.mjs';

self.onmessage = async ({ data }) => {
  let code = 'read';
  try {
    const { file, name } = data;
    const input = Buffer.from(await file.arrayBuffer());
    code = 'invalidPack';
    const { output, summary, extension } = convertPack(input, name);
    const { buffer, byteOffset, byteLength } = output;
    self.postMessage({ summary, extension, buffer, byteOffset, byteLength }, [buffer]);
  } catch (error) {
    self.postMessage({ code, detail: String(error.message).slice(0, 350) });
  }
};

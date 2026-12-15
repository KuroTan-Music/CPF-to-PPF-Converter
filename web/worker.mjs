import { convertCpf } from '../src/convert.mjs';

self.onmessage = async ({ data: file }) => {
  let code = 'read';
  try {
    const input = Buffer.from(await file.arrayBuffer());
    code = 'invalidPack';
    const { ppf, summary } = convertCpf(input);
    const { buffer, byteOffset, byteLength } = ppf;
    self.postMessage({ summary, buffer, byteOffset, byteLength }, [buffer]);
  } catch (error) {
    self.postMessage({ code, detail: String(error.message).slice(0, 350) });
  }
};

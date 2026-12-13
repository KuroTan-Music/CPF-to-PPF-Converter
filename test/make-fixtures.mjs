import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syntheticCpf } from './synthetic-cpf.mjs';

const [directory] = process.argv.slice(2);
if (directory) {
  const fixtures = [
    ['01-bad.cpf', syntheticCpf('Missing sample', '404.APCp').bytes],
    ['02-good ♫.CPF', syntheticCpf('테스트 Pack12').bytes],
    ['03-existing.cpf', syntheticCpf('Existing output').bytes],
  ];
  for (const [name, bytes] of fixtures) writeFileSync(join(directory, name), bytes, { flag: 'wx' });
}

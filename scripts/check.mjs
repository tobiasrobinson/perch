import { readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
for (const dir of ['app', 'shared', 'plugin', 'scripts', 'test']) {
  for (const name of await readdir(new URL(`${dir}/`, root))) {
    if (/\.(?:cjs|mjs|js)$/.test(name)) execFileSync(process.execPath, ['--check', fileURLToPath(new URL(`${dir}/${name}`, root))], { stdio: 'inherit' });
  }
}
console.log('JavaScript syntax checks passed.');

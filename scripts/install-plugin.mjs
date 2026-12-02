import { mkdir, copyFile, writeFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
const plugins = join(config, 'plugins');
const target = join(plugins, 'opencode-huddle');
await mkdir(target, { recursive: true });
await copyFile(join(root, 'shared/state.mjs'), join(target, 'state.mjs'));
await copyFile(join(root, 'shared/bridge.mjs'), join(target, 'bridge.mjs'));
let entry = await import('node:fs/promises').then((fs) => fs.readFile(join(root, 'plugin/opencode-huddle.js'), 'utf8'));
entry = entry.replace("'../shared/state.mjs'", "'./state.mjs'");
entry = entry.replace("'../shared/bridge.mjs'", "'./bridge.mjs'");
// Explicit ESM scope prevents the server loader from wrapping the default export
// as CommonJS when the user's global config package has no `type: module`.
await writeFile(join(target, 'package.json'), JSON.stringify({
  name: 'opencode-huddle', private: true, type: 'module', exports: './index.js',
}, null, 2));
await writeFile(join(target, 'index.js'), entry);
// Migrate the entrypoint installed by earlier Huddle versions (not other plugins).
await unlink(join(plugins, 'opencode-huddle.js')).catch((error) => { if (error.code !== 'ENOENT') throw error; });
console.log(`Installed Perch plugin to ${target}\nOpenCode reloads plugins automatically; use /reload if needed.\nWindows status folder: \\\\wsl.localhost\\${process.env.WSL_DISTRO_NAME || '<distro>'}${join(homedir(), '.local/state/opencode-huddle').replaceAll('/', '\\')}`);

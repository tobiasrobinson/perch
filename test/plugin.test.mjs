import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import HuddlePlugin from '../plugin/opencode-huddle.js';
import { EventEmitter, on } from 'node:events';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('installer uses an explicit ESM package inside a CommonJS config directory', async () => {
  const config = await mkdtemp(join(tmpdir(), 'huddle-install-'));
  try {
    await writeFile(join(config, 'package.json'), '{}');
    await mkdir(join(config, 'plugins'));
    await writeFile(join(config, 'plugins', 'opencode-huddle.js'), '// old Huddle entry');
    await writeFile(join(config, 'plugins', 'other.js'), '// unrelated plugin');
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/install-plugin.mjs', import.meta.url))], {
      env: { ...process.env, OPENCODE_CONFIG_DIR: config },
    });
    const target = join(config, 'plugins', 'opencode-huddle');
    const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
    assert.equal(manifest.type, 'module');
    assert.equal(manifest.exports, './index.js');
    const { default: definition } = await import(pathToFileURL(join(target, 'index.js')).href);
    assert.equal(definition.id, 'opencode-huddle');
    assert.equal(typeof definition.setup, 'function');
    assert.equal((await readdir(join(config, 'plugins'))).includes('opencode-huddle.js'), false);
    assert.equal(await readFile(join(config, 'plugins', 'other.js'), 'utf8'), '// unrelated plugin');
  } finally {
    await rm(config, { recursive: true, force: true });
  }
});

test('plugin writes an atomic snapshot, enriches metadata, and cleans up on dispose', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huddle-'));
  const old = process.env.OPENCODE_HUDDLE_DIR;
  process.env.OPENCODE_HUDDLE_DIR = root;
  let plugin;
  try {
    const emitter = new EventEmitter();
    plugin = await HuddlePlugin.setup({
      location: { directory: '/home/me/project' },
      server: { info: async () => ({ urls: ['http://127.0.0.1:4096'] }) },
      session: { get: async () => ({ title: 'Real session title', location: { directory: '/home/me/project' } }) },
      event: { async *subscribe({ signal }) {
        for await (const [event] of on(emitter, 'event', { signal })) yield event;
      } },
    });
    emitter.emit('event', { type: 'question.v2.asked', data: { sessionID: 'ses_test', id: 'q1', questions: [{ question: 'Which branch?' }] } });
    let data;
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const file = (await readdir(root)).find((name) => name.endsWith('.json'));
      if (file) { data = JSON.parse(await readFile(join(root, file), 'utf8')); break; }
    }
    assert.ok(data, 'snapshot is written within 1.5 seconds');
    assert.equal(data.version, 1);
    assert.equal(data.sessions[0].status, 'question');
    assert.equal(data.sessions[0].detail, 'Which branch?');
    assert.equal(data.sessions[0].title, 'Real session title');
    await plugin();
    plugin = null;
    assert.deepEqual((await readdir(root)).sort(), ['commands', 'results']);
    assert.deepEqual(await readdir(join(root, 'commands')), []);
    assert.deepEqual(await readdir(join(root, 'results')), []);
  } finally {
    await plugin?.();
    if (old === undefined) delete process.env.OPENCODE_HUDDLE_DIR;
    else process.env.OPENCODE_HUDDLE_DIR = old;
    await rm(root, { recursive: true, force: true });
  }
});

test('V2 definition subscribes to data events, handles forms, and aborts on cleanup', async () => {
  assert.equal(HuddlePlugin.id, 'opencode-huddle');
  assert.equal(typeof HuddlePlugin.setup, 'function');
  const root = await mkdtemp(join(tmpdir(), 'huddle-v2-'));
  const old = process.env.OPENCODE_HUDDLE_DIR;
  process.env.OPENCODE_HUDDLE_DIR = root;
  const emitter = new EventEmitter();
  let cleanup;
  try {
    cleanup = await HuddlePlugin.setup({
      location: { directory: '/home/me/project' },
      server: { info: async () => ({ urls: ['http://127.0.0.1:49374'] }) },
      session: { get: async ({ sessionID }) => {
        assert.equal(sessionID, 'ses_v2');
        return { title: 'V2 session', location: { directory: '/home/me/project' } };
      } },
      event: { async *subscribe({ signal }) {
        for await (const [event] of on(emitter, 'event', { signal })) yield event;
      } },
    });
    emitter.emit('event', { type: 'permission.asked', location: { directory: '/home/me/other-project' }, data: { sessionID: 'ses_foreign', id: 'perm_foreign', action: 'shell', resources: ['echo test'] } });
    emitter.emit('event', { type: 'session.execution.started', data: { sessionID: 'ses_v2' } });
    emitter.emit('event', { type: 'form.created', data: { form: { sessionID: 'ses_v2', id: 'form1', title: 'Choose a branch', fields: [] } } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const file = (await readdir(root)).find((name) => name.endsWith('.json'));
    let data = JSON.parse(await readFile(join(root, file), 'utf8'));
    assert.equal(data.sessions[0].status, 'question');
    assert.equal(data.sessions[0].detail, 'Choose a branch');
    assert.equal(data.sessions[0].title, 'V2 session');
    assert.equal(data.sessions[0].cliVersion, 2);
    assert.equal(data.sessions.length, 1, 'another location cannot route its permissions to this plugin');
    emitter.emit('event', { type: 'form.replied', data: { sessionID: 'ses_v2', id: 'form1' } });
    emitter.emit('event', { type: 'session.execution.succeeded', data: { sessionID: 'ses_v2' } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    data = JSON.parse(await readFile(join(root, file), 'utf8'));
    assert.equal(data.sessions[0].status, 'done');
    await cleanup();
    cleanup = null;
    assert.equal(emitter.listenerCount('event'), 0);
    assert.deepEqual((await readdir(root)).sort(), ['commands', 'results']);
  } finally {
    await cleanup?.();
    if (old === undefined) delete process.env.OPENCODE_HUDDLE_DIR;
    else process.env.OPENCODE_HUDDLE_DIR = old;
    await rm(root, { recursive: true, force: true });
  }
});

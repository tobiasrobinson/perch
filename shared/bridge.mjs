import { mkdir, readdir, readFile, writeFile, rename, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const uuid = /^[a-f0-9-]{36}$/;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function atomic(path, value) {
  await writeFile(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

// Files cross the WSL/Windows boundary without exposing a network listener or credentials.
export async function createInbox(root, handle) {
  const writer = randomUUID(), token = randomUUID();
  const commands = join(root, 'commands'), results = join(root, 'results');
  await mkdir(commands, { recursive: true, mode: 0o700 });
  await mkdir(results, { recursive: true, mode: 0o700 });
  let running = false, disposed = false;
  const pending = new Set();
  const drain = async () => {
    if (running || disposed) return;
    running = true;
    try {
      for (const name of await readdir(commands)) {
        if (!name.startsWith(`${writer}-`) || !name.endsWith('.json')) continue;
        const id = name.slice(writer.length + 1, -5);
        if (!uuid.test(id)) continue;
        const file = join(commands, name), resultFile = join(results, name);
        let result;
        try {
          if ((await stat(file)).size > 65536) throw new Error('Reply is too large');
          const command = JSON.parse(await readFile(file, 'utf8'));
          if (command.token !== token) throw new Error('Invalid companion token');
          if (!Number.isFinite(command.created) || Math.abs(Date.now() - command.created) > 30000) throw new Error('Reply expired; refresh the widget');
          await handle(command);
          result = { ok: true };
        } catch (error) { result = { ok: false, error: error.message || 'OpenCode rejected the reply' }; }
        await atomic(resultFile, result);
        pending.add(resultFile);
        await unlink(file).catch(() => {});
      }
      // Reap acknowledgements even if the Windows app closed before reading them.
      for (const file of pending) {
        const info = await stat(file).catch(() => null);
        if (!info || Date.now() - info.mtimeMs > 60000) {
          await unlink(file).catch(() => {});
          pending.delete(file);
        }
      }
    } finally { running = false; }
  };
  const timer = setInterval(() => { void drain().catch(() => {}); }, 250);
  timer.unref?.();
  return {
    route: { writer, token },
    async dispose() {
      disposed = true;
      clearInterval(timer);
      while (running) await delay(10);
      for (const file of pending) await unlink(file).catch(() => {});
    },
  };
}

export async function sendReply(root, route, payload, { timeout = 15000 } = {}) {
  if (!uuid.test(route?.writer) || !uuid.test(route?.token)) throw new Error('Update the WSL plugin to enable inline replies');
  const name = `${route.writer}-${randomUUID()}.json`;
  const file = join(root, 'commands', name), resultFile = join(root, 'results', name);
  const command = { ...payload, token: route.token, created: Date.now() };
  if (Buffer.byteLength(JSON.stringify(command)) > 65536) throw new Error('Reply is too large');
  await atomic(file, command);
  try {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const result = await readFile(resultFile, 'utf8').catch((error) => { if (error.code !== 'ENOENT') throw error; });
      if (result) {
        const reply = JSON.parse(result);
        if (!reply.ok) throw new Error(reply.error);
        return;
      }
      await delay(100);
    }
    throw new Error('No acknowledgement from WSL. The reply may have reached OpenCode; check the session before retrying.');
  } finally {
    await unlink(file).catch(() => {});
    await unlink(resultFile).catch(() => {});
  }
}

export async function replyToRequest(ctx, sessions, command) {
  const session = sessions.get(command.sessionID);
  const request = session?.pending.find((item) => item.id === command.requestID);
  if (!request) throw new Error('This request is no longer pending');
  if (request.kind === 'permission') {
    if (!['once', 'always', 'reject'].includes(command.decision)) throw new Error('Invalid permission decision');
    if (command.decision === 'always' && !request.save?.length) throw new Error('This request does not offer a saved approval');
    await ctx.permission.reply({ sessionID: session.id, requestID: request.id, decision: command.decision });
  } else if (request.kind === 'question' && request.form) {
    if (!command.answer || typeof command.answer !== 'object' || Array.isArray(command.answer)) throw new Error('Invalid form answer');
    // OpenCode validates field types, choices, requirements, and pending state.
    await ctx.session.form.reply({ sessionID: session.id, formID: request.id, answer: command.answer });
  } else throw new Error('Answer this request in OpenCode');
}

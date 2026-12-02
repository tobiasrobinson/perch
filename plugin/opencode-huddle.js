import { mkdir, writeFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { reduceEvent } from '../shared/state.mjs';
import { createInbox, replyToRequest } from '../shared/bridge.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

// Installed as an explicit ESM package so OpenCode discovers one entrypoint.
async function createMonitor({ directory, serverUrl, client, cliVersion, ctx }) {
  const root = process.env.OPENCODE_HUDDLE_DIR || join(homedir(), '.local', 'state', 'opencode-huddle');
  const filename = join(root, `${process.pid}-${randomUUID()}.json`);
  const context = { directory, serverUrl: String(serverUrl), distro: process.env.WSL_DISTRO_NAME || '', user: userInfo().username };
  const sessions = new Map();
  let disposed = false;
  let dirty = false;
  let writing = false;
  let ready = false;
  let inbox;
  const flush = async () => {
    if (writing || disposed || !ready) return;
    writing = true;
    dirty = false;
    try {
      await writeFile(`${filename}.tmp`, JSON.stringify({
        version: 1, heartbeat: Date.now(), distro: context.distro, user: context.user,
        bridge: inbox?.route, directory: context.directory, sessions: [...sessions.values()],
      }), { mode: 0o600 });
      await rename(`${filename}.tmp`, filename);
    } catch { dirty = true; /* The companion must never interrupt OpenCode. */ }
    finally { writing = false; }
  };
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    // Discard abandoned snapshots from previous crashes, never other active writers.
    for (const name of await readdir(root)) {
      if (!/^\d+-[\da-f-]+\.json(?:\.tmp)?$/.test(name)) continue;
      const path = join(root, name);
      if (Date.now() - (await stat(path)).mtimeMs > 86400000) await unlink(path).catch(() => {});
    }
    ready = true;
    inbox = await createInbox(root, async (command) => {
      await replyToRequest(ctx, sessions, command);
      const session = sessions.get(command.sessionID);
      if (session) {
        sessions.set(session.id, reduceEvent(session, { type: 'permission.replied', properties: {
          sessionID: session.id, requestID: command.requestID,
        } }, context));
        dirty = true;
      }
    });
  } catch { /* Read-only homes are supported: monitoring simply stays off. */ }

  const timer = setInterval(() => { void flush(); }, 10000);
  timer.unref?.();
  const debounce = setInterval(() => { if (dirty) void flush(); }, 300);
  debounce.unref?.();

  return {
    prunePending(ids) {
      for (const [id, session] of sessions) {
        let current = session;
        for (const request of session.pending) if (!ids.has(request.id)) current = reduceEvent(current, {
          type: 'permission.replied', properties: { sessionID: id, requestID: request.id },
        }, context);
        if (current !== session) { sessions.set(id, current); dirty = true; }
      }
    },
    async event({ event }) {
      try {
        if (event.type === 'server.instance.disposed') {
          sessions.clear();
          dirty = true;
          return;
        }
        const p = event.properties ?? {};
        const id = p.sessionID ?? p.info?.sessionID ?? p.info?.id ?? p.part?.sessionID;
        const result = reduceEvent(sessions.get(id), event, context);
        if (!result) return;
        if (result.deleted) sessions.delete(result.id);
        else sessions.set(result.id, { ...result, cliVersion });
        dirty = true;
        // Get titles and parent IDs for sessions that existed before this plugin loaded.
        if (!p.info && !sessions.get(id)?.enriched && result && !result.deleted) {
          sessions.get(id).enriched = true;
          void client.session.get({ path: { id } }).then(({ data }) => {
            const current = sessions.get(id);
            if (!current || !data) return;
            current.title = data.title || current.title;
            current.parentID = data.parentID;
            current.directory = data.directory || current.directory;
            dirty = true;
          }).catch(() => {});
        }
      } catch { /* Unknown events and companion errors cannot break a session. */ }
    },
    async dispose() {
      disposed = true;
      clearInterval(timer);
      clearInterval(debounce);
      await inbox?.dispose();
      // Allow an in-flight atomic write to finish before removing its snapshot.
      while (writing) await new Promise((resolve) => setTimeout(resolve, 10));
      await unlink(filename).catch(() => {});
      await unlink(`${filename}.tmp`).catch(() => {});
    },
  };
}

// V2 loads a default definition, not the legacy V1 server function.
export default {
  id: 'opencode-huddle',
  async setup(ctx) {
    const executable = /opencode(?:\.exe)?$/.test(process.execPath) ? process.execPath : 'opencode';
    const api = async (method, path, body) => {
      const service = JSON.parse((await exec(executable, ['api', 'get', '/api/info'], { timeout: 5000, maxBuffer: 65536 })).stdout);
      if (service.pid !== process.pid) throw new Error('Inline questions require the local shared OpenCode service. Answer this one in the terminal.');
      const { stdout } = await exec(executable, ['api', method, path, ...(body ? ['--data', JSON.stringify(body)] : [])], { timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
      return stdout.trim() ? JSON.parse(stdout) : undefined;
    };
    let serverUrl = '';
    try {
      const info = await ctx.server.info();
      serverUrl = info.urls.find((url) => /^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(url)) || '';
    } catch { /* The CLI can discover its own background service. */ }
    const monitor = await createMonitor({
      directory: ctx.location.directory,
      serverUrl,
      cliVersion: 2,
      ctx: {
        permission: ctx.permission,
        session: { form: { reply: async (input) => {
          // V2.4 exposes forms over HTTP but not yet on the plugin context.
          // The CLI reuses OpenCode's service discovery and authentication.
          if (ctx.session.form?.reply) return ctx.session.form.reply(input);
          await api('post', `/api/session/${encodeURIComponent(input.sessionID)}/form/${encodeURIComponent(input.formID)}/reply`, { answer: input.answer });
        } } },
      },
      client: { session: { get: async ({ path: { id } }) => {
        const info = await ctx.session.get({ sessionID: id });
        return { data: { ...info, directory: info.location?.directory } };
      } } },
    });
    const controller = new AbortController();
    let requestRevision = 0;
    const accept = async (event, recovered = false) => {
      // Public events span all loaded locations; approval services are scoped.
      if (event.location?.directory && event.location.directory !== ctx.location.directory) return;
      if (!recovered && /^(permission\.|form\.|session.deleted)/.test(event.type)) requestRevision++;
      const data = event.data ?? event.properties ?? {};
      let properties = { ...data };
      if (event.type === 'session.created') properties.info = { ...data, id: data.sessionID, directory: data.location?.directory };
      if (event.type === 'form.created') properties = { ...data.form, questions: [{ question: data.form?.title || 'An answer is needed' }] };
      if (event.type === 'form.replied' || event.type === 'form.cancelled') properties.requestID = data.id;
      await monitor.event({ event: { ...event, properties } });
    };
    // A location can load after its first permission event, and a plugin can
    // reload while a request is pending. Reconcile instead of relying on replay.
    let reconciling = false;
    const reconcile = async () => {
      if (reconciling || controller.signal.aborted) return;
      reconciling = true;
      try {
        const revision = requestRevision;
        const query = `?location%5Bdirectory%5D=${encodeURIComponent(ctx.location.directory)}`;
        const requests = {
          permissions: (await api('get', `/api/permission/request${query}`)).data,
          forms: (await api('get', `/api/form${query}`)).data,
        };
        if (controller.signal.aborted || revision !== requestRevision) return;
        for (const permission of requests.permissions) {
          if (revision !== requestRevision) return;
          await accept({ type: 'permission.asked', data: permission }, true);
        }
        for (const form of requests.forms) {
          if (revision !== requestRevision) return;
          await accept({ type: 'form.created', data: { form } }, true);
        }
        if (revision !== requestRevision) return;
        monitor.prunePending(new Set([...requests.permissions, ...requests.forms].map((request) => request.id)));
      } catch { /* Live events still work when the shared CLI is unavailable. */ }
      finally { reconciling = false; }
    };
    // Run after setup returns so CLI requests cannot deadlock plugin activation.
    const initialSync = setTimeout(() => { void reconcile(); }, 0);
    const syncTimer = setInterval(() => { void reconcile(); }, 30000);
    initialSync.unref?.(); syncTimer.unref?.();
    const consume = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          await accept(event);
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error('Perch event stream ended:', error.message);
      }
    })();
    return async () => {
      clearTimeout(initialSync); clearInterval(syncTimer);
      controller.abort();
      await consume;
      await monitor.dispose();
    };
  },
};

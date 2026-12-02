// Opt-in integration test: creates and removes only its own disposable session.
// No model calls, shell commands, or project edits are executed by that session.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sendReply } from '../shared/bridge.mjs';
const exec = promisify(execFile);
async function api(method, path, data) {
  const { stdout } = await exec('opencode', ['api', method, path, ...(data ? ['--data', JSON.stringify(data)] : [])], { timeout: 20000 });
  return stdout.trim() ? JSON.parse(stdout) : undefined;
}
const root = process.env.OPENCODE_HUDDLE_DIR || join(homedir(), '.local/state/opencode-huddle');
const { data: session } = await api('post', '/api/session', {
  title: 'Perch disposable integration test', location: { directory: process.cwd() },
  permissions: [{ action: 'huddle-self-test', resource: '*', effect: 'ask' }],
});
async function pending(id) {
  for (let attempt = 0; attempt < 80; attempt++) {
    for (const name of await readdir(root)) {
      if (!name.endsWith('.json')) continue;
      const snap = await readFile(join(root, name), 'utf8').then(JSON.parse).catch(() => null);
      if (!snap?.bridge || Date.now() - snap.heartbeat > 45000) continue;
      const tracked = snap.sessions.find((item) => item.id === session.id && item.pending.some((request) => request.id === id));
      if (tracked) return { snap, tracked };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Pending request did not reach the Perch plugin');
}
try {
  const { data: form } = await api('post', `/api/session/${session.id}/form`, { title: 'Perch inline form test', fields: [
    { key: 'choice', type: 'string', required: true, options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] },
    { key: 'checks', type: 'multiselect', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { key: 'note', type: 'string' },
  ] });
  const { snap, tracked } = await pending(form.id);
  assert.equal(tracked.pending[0].form.fields.length, 3);
  const answer = { choice: 'yes', checks: ['a', 'b'], note: 'Harmless local test' };
  await sendReply(root, snap.bridge, { sessionID: session.id, requestID: form.id, answer });
  const { data: settled } = await api('get', `/api/session/${session.id}/form/${form.id}`);
  assert.equal(settled.state.status, 'answered');
  assert.deepEqual(settled.state.answer, answer);
  await assert.rejects(sendReply(root, snap.bridge, { sessionID: session.id, requestID: form.id, answer }), /no longer pending/);
  console.log('Live form reply and stale-request rejection passed.');
  for (const decision of ['once', 'reject', 'always']) {
    const requestID = `perm_huddletest${Date.now()}${decision}`;
    const resource = `${session.id}-${decision}`;
    const evaluated = await api('post', `/api/session/${session.id}/permission`, {
      id: requestID, action: 'huddle-self-test', resources: [resource], save: [resource],
    });
    assert.equal(evaluated.data.effect, 'ask');
    const { snap: source } = await pending(requestID);
    const { data: before } = await api('get', `/api/session/${session.id}/permission`);
    assert.ok(before.some((request) => request.id === requestID), 'permission is pending in OpenCode before replying');
    await sendReply(root, source.bridge, { sessionID: session.id, requestID, decision });
    const { data: remaining } = await api('get', `/api/session/${session.id}/permission`);
    assert.equal(remaining.some((request) => request.id === requestID), false);
    if (decision === 'always') {
      const saved = await api('post', `/api/session/${session.id}/permission`, { action: 'huddle-self-test', resources: [resource] });
      assert.equal(saved.data.effect, 'allow');
    }
    console.log(`Live permission reply (${decision}) passed.`);
  }
} finally {
  const { data: saved } = await api('get', `/api/permission/saved?projectID=${encodeURIComponent(session.projectID)}`);
  for (const rule of saved) if (rule.action === 'huddle-self-test' && rule.resource === `${session.id}-always`) {
    await api('delete', `/api/permission/saved/${encodeURIComponent(rule.id)}`);
  }
  await api('delete', `/api/session/${session.id}`);
  console.log('Disposable test session and its saved test approval removed.');
}

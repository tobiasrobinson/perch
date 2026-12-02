import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInbox, sendReply, replyToRequest } from '../shared/bridge.mjs';

test('file bridge acknowledges replies, reports rejection, and isolates writers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huddle-bridge-'));
  const received = [];
  const inbox = await createInbox(root, async (command) => {
    if (command.requestID === 'stale') throw new Error('No longer pending');
    received.push(command);
  });
  const other = await createInbox(root, async () => { throw new Error('Wrong writer'); });
  try {
    await sendReply(root, inbox.route, { sessionID: 'ses_test', requestID: 'perm_test', decision: 'once' });
    assert.equal(received.length, 1);
    assert.equal(received[0].decision, 'once');
    await assert.rejects(sendReply(root, inbox.route, { requestID: 'stale' }), /No longer pending/);
    await assert.rejects(sendReply(root, { ...inbox.route, token: randomUUID() }, {}), /Invalid companion token/);
    assert.equal(received.length, 1);
    assert.deepEqual(await readdir(join(root, 'commands')), []);
    assert.deepEqual(await readdir(join(root, 'results')), []);
  } finally {
    await inbox.dispose(); await other.dispose(); await rm(root, { recursive: true, force: true });
  }
});

test('expired commands and oversized replies cannot execute', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huddle-expiry-'));
  let called = false;
  const inbox = await createInbox(root, async () => { called = true; });
  try {
    const name = `${inbox.route.writer}-${randomUUID()}.json`;
    await writeFile(join(root, 'commands', name), JSON.stringify({ token: inbox.route.token, created: Date.now() - 60000 }));
    let result;
    for (let i = 0; i < 30; i++) {
      result = await readFile(join(root, 'results', name), 'utf8').catch(() => null);
      if (result) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(JSON.parse(result).error, /expired/);
    assert.equal(called, false);
    await assert.rejects(sendReply(root, inbox.route, { answer: 'x'.repeat(70000) }), /too large/);
  } finally { await inbox.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('request dispatcher validates IDs and decisions and forwards typed form answers', async () => {
  const calls = [];
  const ctx = { permission: { reply: async (input) => calls.push(input) }, session: { form: { reply: async (input) => calls.push(input) } } };
  const sessions = new Map([['ses_test', { id: 'ses_test', pending: [
    { id: 'perm_test', kind: 'permission', save: [] }, { id: 'frm_test', kind: 'question', form: { fields: [] } },
  ] }]]);
  const base = { sessionID: 'ses_test', requestID: 'perm_test' };
  await assert.rejects(replyToRequest(ctx, sessions, { ...base, requestID: 'old', decision: 'once' }), /no longer pending/);
  await assert.rejects(replyToRequest(ctx, sessions, { ...base, decision: 'allow-everything' }), /Invalid/);
  await assert.rejects(replyToRequest(ctx, sessions, { ...base, decision: 'always' }), /saved approval/);
  assert.equal(calls.length, 0);
  await replyToRequest(ctx, sessions, { ...base, decision: 'once' });
  await replyToRequest(ctx, sessions, { sessionID: 'ses_test', requestID: 'frm_test', answer: { choices: ['a', 'b'], confirmed: false, count: 2 } });
  assert.deepEqual(calls, [{ ...base, decision: 'once' }, { sessionID: 'ses_test', formID: 'frm_test', answer: { choices: ['a', 'b'], confirmed: false, count: 2 } }]);
});

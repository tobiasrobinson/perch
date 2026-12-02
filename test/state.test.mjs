import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduceEvent, visibleSessions } from '../shared/state.mjs';
import { terminalArgs } from '../shared/launch.cjs';

const ctx = { directory: '/home/me/project', distro: 'Ubuntu', serverUrl: 'http://127.0.0.1:4096' };
const event = (type, properties = {}) => ({ type, properties: { sessionID: 'ses_one', ...properties } });
test('permission and question queues survive busy/idle events and independent replies', () => {
  let s = reduceEvent(null, event('session.status', { status: { type: 'busy' } }), ctx, 1);
  s = reduceEvent(s, event('permission.v2.asked', { id: 'perm_one', action: 'bash', resources: ['npm test'] }), ctx, 2);
  s = reduceEvent(s, event('question.asked', { id: 'q_one', questions: [{ question: 'Deploy now?' }] }), ctx, 3);
  s = reduceEvent(s, event('session.status', { status: { type: 'busy' } }), ctx, 4);
  assert.equal(s.status, 'permission');
  s = reduceEvent(s, event('session.idle'), ctx, 5);
  assert.equal(s.status, 'permission');
  s = reduceEvent(s, event('permission.v2.replied', { requestID: 'perm_one' }), ctx, 6);
  assert.equal(s.status, 'question');
  assert.equal(s.detail, 'Deploy now?');
  s = reduceEvent(s, event('question.rejected', { requestID: 'q_one' }), ctx, 7);
  assert.equal(s.status, 'working');
  s = reduceEvent(s, event('session.idle'), ctx, 8);
  assert.equal(s.status, 'done');
  const revision = s.revision;
  s = reduceEvent(s, event('session.status', { status: { type: 'idle' } }), ctx, 9);
  assert.equal(s.revision, revision, 'duplicate idle does not notify twice');
});
test('fresh idle sessions are not treated as finished and errors survive idle', () => {
  let s = reduceEvent(null, event('session.created', { info: { id: 'ses_one', title: 'Hello' } }), ctx);
  s = reduceEvent(s, event('session.idle'), ctx);
  assert.equal(s.status, 'idle');
  s = reduceEvent(s, event('session.error', { error: { data: { message: 'No quota' } } }), ctx);
  s = reduceEvent(s, event('session.idle'), ctx);
  assert.equal(s.status, 'error');
  assert.equal(s.detail, 'No quota');
});
test('deleted and archived sessions are removed; unrelated events are ignored', () => {
  assert.equal(reduceEvent(null, event('session.deleted'), ctx).deleted, true);
  assert.equal(reduceEvent(null, event('session.updated', { info: { time: { archived: 123 } } }), ctx).deleted, true);
  assert.equal(reduceEvent(null, event('random.event'), ctx), null);
  assert.equal(reduceEvent(null, { type: 'session.error', properties: {} }, ctx), null);
});
test('stale writers vanish; subagents are hidden; freshest session wins across writers', () => {
  const snap = (heartbeat, sessions) => ({ version: 1, heartbeat, distro: 'Ubuntu', sessions });
  const session = (id, status, updatedAt, parentID) => ({ id, status, updatedAt, parentID });
  const snapshots = [
    snap(100000, [session('a', 'working', 1), session('b', 'permission', 3), session('child', 'question', 4, 'a')]),
    snap(100000, [session('a', 'done', 5)]),
    snap(1, [session('stale', 'question', 999)]),
  ];
  assert.deepEqual(visibleSessions(snapshots, { now: 100001 }).map((s) => [s.id, s.status]), [['b', 'permission'], ['a', 'done']]);
  assert.equal(visibleSessions(snapshots, { now: 100001, showSubagents: true }).length, 3);
});
test('terminal attachment quotes shell metacharacters and refuses remote servers', () => {
  const session = { id: 'ses_one', ...ctx, directory: "/home/me/a project/it's $(touch nope)" };
  const args = terminalArgs(session);
  assert.equal(args[0], 'wsl.exe');
  assert.equal(args[4], session.directory);
  assert.ok(args.at(-1).includes("'\\''"));
  assert.ok(args.at(-1).includes("--session 'ses_one'"));
  assert.throws(() => terminalArgs({ ...session, serverUrl: 'https://evil.example' }));
  assert.throws(() => terminalArgs({ ...session, id: 'ses; rm -rf' }));
  const v2 = terminalArgs({ ...session, cliVersion: 2, serverUrl: '' }).at(-1);
  assert.ok(v2.includes("opencode --session 'ses_one'"));
  assert.ok(!v2.includes(' attach '));
});

test('activity retains tool names, commands, edit diffs, and bounded output without disturbing prompts', () => {
  let s = reduceEvent(null, event('session.tool.input.started', { id: 'tool1', name: 'shell' }), ctx);
  s = reduceEvent(s, event('session.tool.called', { id: 'tool1', input: { command: 'npm test && echo "hello"' } }), ctx);
  assert.equal(s.activity[0].name, 'shell');
  assert.equal(s.activity[0].command, 'npm test && echo "hello"');
  s = reduceEvent(s, event('permission.asked', { id: 'perm1', action: 'edit', resources: ['app.js'], save: ['app.js'], metadata: { command: 'npm test' } }), ctx);
  s = reduceEvent(s, event('session.tool.called', { id: 'tool2', name: 'edit', input: { filePath: 'app.js', oldString: 'old', newString: 'new' } }), ctx);
  assert.match(s.activity[1].diff, /-old\n\+new/);
  assert.equal(s.status, 'permission');
  assert.deepEqual(s.pending[0].save, ['app.js']);
  assert.match(s.pending[0].body, /npm test/);
  s = reduceEvent(s, event('session.tool.success', { id: 'tool2', content: [{ type: 'text', text: 'x'.repeat(9000) }] }), ctx);
  assert.equal(s.activity[1].state, 'complete');
  assert.match(s.activity[1].output, /truncated/);
  for (let i = 0; i < 20; i++) s = reduceEvent(s, event('session.tool.input.started', { id: `tool${i}`, name: 'read' }), ctx);
  assert.equal(s.activity.length, 8);
});

test('form fields and typed defaults survive into the reply card', () => {
  const fields = [{ key: 'checks', type: 'multiselect', options: [{ value: 'test', label: 'Run tests' }], default: ['test'] }];
  const s = reduceEvent(null, event('form.created', { id: 'frm_one', fields, title: 'Choose checks' }), ctx);
  assert.deepEqual(s.pending[0].form, { title: 'Choose checks', fields });
});

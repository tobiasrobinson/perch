export const ATTENTION = new Set(['permission', 'question', 'done', 'error']);
const MAX_TEXT = 1600;
const text = (value) => typeof value === 'string' ? value.slice(0, MAX_TEXT) : '';
const payload = (value, limit = 16000) => {
  const string = typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);
  return string.length > limit ? `${string.slice(0, limit)}\n… [truncated]` : string;
};

export function reduceEvent(previous, event, context, now = Date.now()) {
  const p = event.properties ?? {};
  const id = p.sessionID ?? p.info?.sessionID ?? p.info?.id ?? p.part?.sessionID;
  if (!id || !/^[\w-]+$/.test(id)) return null;
  if (event.type === 'session.deleted' || event.type === 'session.archived' || p.info?.time?.archived) return { id, deleted: true };
  const s = structuredClone(previous ?? {
    id, title: context.directory.split('/').filter(Boolean).at(-1) || 'OpenCode',
    directory: context.directory, status: 'idle', detail: 'Ready for a prompt',
    pending: [], revision: 0, updatedAt: now,
  });
  const setStatus = (status, detail) => { s.status = status; s.detail = text(detail); };
  const pendingStatus = () => {
    const first = s.pending[0];
    if (first) setStatus(first.kind, first.detail);
    return !!first;
  };
  const busy = (detail = 'Working on your request') => {
    s.hasWorked = true;
    if (!pendingStatus()) setStatus('working', detail);
  };
  const idle = () => {
    if (!pendingStatus() && s.status !== 'error') {
      setStatus(s.hasWorked ? 'done' : 'idle', s.hasWorked ? 'Finished · ready for you' : 'Ready for a prompt');
    }
  };
  const activity = (entry) => {
    s.activity ??= [];
    const index = s.activity.findIndex((item) => item.id === entry.id);
    if (index >= 0) s.activity[index] = { ...s.activity[index], ...entry };
    else s.activity.push({ at: now, ...entry });
    s.activity = s.activity.slice(-8);
    s.activityRevision = (s.activityRevision ?? 0) + 1;
  };
  switch (event.type) {
    case 'session.created':
    case 'session.updated':
      s.title = text(p.info?.title) || s.title;
      s.directory = text(p.info?.directory) || s.directory;
      s.parentID = p.info?.parentID;
      break;
    case 'session.renamed':
      s.title = text(p.title) || s.title;
      break;
    case 'session.status':
      if (p.status?.type === 'busy') busy();
      else if (p.status?.type === 'retry') busy(`Retrying · ${p.status.message ?? 'please wait'}`);
      else if (p.status?.type === 'idle') idle();
      break;
    case 'session.idle': idle(); break;
    case 'session.execution.succeeded':
    case 'session.execution.interrupted': idle(); break;
    case 'session.execution.started':
    case 'session.inbox.delivered':
    case 'session.step.started':
    case 'session.next.prompted':
    case 'session.next.prompt.admitted':
    case 'session.next.step.started': busy(); break;
    case 'message.updated':
      if (p.info?.role === 'user') busy();
      break;
    case 'permission.asked':
    case 'permission.v2.asked':
    case 'permission.updated': {
      const requestID = p.id;
      if (!requestID) return null;
      const detail = `${p.permission ?? p.action ?? p.type ?? 'Permission'}: ${(p.patterns ?? p.resources ?? [p.title ?? 'Approval requested']).join(', ')}`;
      const tool = s.activity?.find((item) => item.id === (p.source?.id ?? p.tool?.callID));
      s.pending = s.pending.filter((r) => r.id !== requestID);
      s.pending.push({ id: requestID, kind: 'permission', detail: text(detail),
        save: p.save ?? p.always ?? [], body: payload({ action: p.action ?? p.permission, resources: p.resources ?? p.patterns, metadata: p.metadata }),
        command: typeof p.metadata?.command === 'string' ? payload(p.metadata.command) : tool?.command,
        diff: typeof p.metadata?.diff === 'string' ? payload(p.metadata.diff, 24000) : tool?.diff,
      });
      pendingStatus();
      break;
    }
    case 'question.asked':
    case 'question.v2.asked':
    case 'form.created':
      if (!p.id) return null;
      s.pending = s.pending.filter((r) => r.id !== p.id);
      s.pending.push({ id: p.id, kind: 'question', detail: text(p.questions?.map((q) => q.question).join('\n') || 'A question needs your answer'),
        ...(p.fields && JSON.stringify(p.fields).length <= 32000 ? { form: { title: p.title, fields: p.fields } } : {}),
      });
      pendingStatus();
      break;
    case 'permission.replied':
    case 'permission.v2.replied':
    case 'question.replied':
    case 'question.rejected':
    case 'question.v2.replied':
    case 'question.v2.rejected':
    case 'form.replied':
    case 'form.cancelled':
      s.pending = s.pending.filter((r) => r.id !== p.requestID);
      busy();
      break;
    case 'session.error':
    case 'session.next.step.failed':
    case 'session.execution.failed':
    case 'session.step.failed':
      setStatus('error', p.error?.data?.message ?? p.error?.message ?? 'Session encountered an error');
      break;
    case 'session.next.tool.called':
    case 'session.tool.called': {
      const previousTool = s.activity?.find((item) => item.id === p.id);
      const input = p.input ?? {};
      activity({ id: p.id ?? p.callID ?? event.id, name: p.tool ?? p.name ?? previousTool?.name ?? 'Tool',
        state: 'running', input: payload(input),
        command: typeof input.command === 'string' ? payload(input.command) : undefined,
        diff: typeof input.patchText === 'string' ? payload(input.patchText, 24000) :
          typeof input.oldString === 'string' && typeof input.newString === 'string' ? payload(`--- ${input.filePath ?? 'before'}\n+++ ${input.filePath ?? 'after'}\n${input.oldString.split('\n').map((line) => `-${line}`).join('\n')}\n${input.newString.split('\n').map((line) => `+${line}`).join('\n')}`, 24000) : undefined,
      });
      busy(`Using ${p.tool ?? p.name ?? previousTool?.name ?? 'a tool'}`);
      break;
    }
    case 'session.tool.input.started':
      activity({ id: p.id, name: p.name, state: 'preparing' });
      break;
    case 'session.tool.success':
    case 'session.tool.failed':
      activity({ id: p.id, state: event.type.endsWith('failed') ? 'failed' : 'complete',
        output: payload(p.error?.message ?? p.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n') ?? '', 8000),
        ...(typeof p.metadata?.diff === 'string' ? { diff: payload(p.metadata.diff, 24000) } : {}),
      });
      break;
    case 'session.tool.progress':
      if (typeof p.metadata?.diff !== 'string') return null;
      activity({ id: p.id, diff: payload(p.metadata.diff, 24000) });
      break;
    case 'session.shell.started':
      activity({ id: p.shell?.id, name: 'Shell', state: 'running', command: payload(p.shell?.command ?? '') });
      busy('Running a shell command');
      break;
    case 'session.shell.ended':
      activity({ id: p.shell?.id, state: p.shell?.exit ? 'failed' : 'complete', output: payload(p.output?.output ?? '', 8000) });
      break;
    case 'message.part.updated':
      if (p.part?.type !== 'tool' || !['pending', 'running'].includes(p.part.state?.status)) return null;
      busy(`Using ${p.part.tool ?? 'a tool'}`);
      break;
    default: return null;
  }
  s.serverUrl = context.serverUrl;
  s.distro = context.distro;
  if (s.status !== previous?.status || s.detail !== previous?.detail || JSON.stringify(s.pending) !== JSON.stringify(previous?.pending)) {
    s.revision++;
    s.updatedAt = now;
  }
  return s;
}

export function visibleSessions(snapshots, { now = Date.now(), staleAfter = 45000, showSubagents = false } = {}) {
  const byID = new Map();
  for (const snapshot of snapshots) {
    if (snapshot.version !== 1 || !Number.isFinite(snapshot.heartbeat) || now - snapshot.heartbeat > staleAfter) continue;
    for (const session of snapshot.sessions ?? []) {
      if (!session.id || (!showSubagents && session.parentID)) continue;
      const key = `${snapshot.distro ?? session.distro ?? ''}:${snapshot.user ?? ''}:${session.id}`;
      const candidate = { ...session, key, distro: snapshot.distro ?? session.distro, user: snapshot.user,
        _route: snapshot.bridge, _source: snapshot.sourcePath, _seenAt: snapshot.heartbeat,
      };
      const existing = byID.get(key);
      if (!existing || candidate.updatedAt > existing.updatedAt || candidate.updatedAt === existing.updatedAt && candidate._seenAt > existing._seenAt) byID.set(key, candidate);
    }
  }
  const priority = { permission: 0, question: 0, error: 1, done: 2, working: 3, idle: 4 };
  return [...byID.values()].sort((a, b) => (priority[a.status] ?? 5) - (priority[b.status] ?? 5) || b.updatedAt - a.updatedAt);
}

export function attentionKey(session) {
  return `${session.key}:${session.revision}`;
}

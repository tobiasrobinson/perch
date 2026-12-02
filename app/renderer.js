const $ = (selector) => document.querySelector(selector);
const labels = { permission: 'Permission needed', question: 'Has a question', working: 'Working away', done: 'Ready for you', error: 'Needs a hand', idle: 'Standing by' };
let current;
const expanded = new Set();
const replying = new Set();
const el = (tag, className, value) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
};
function relative(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
}

function button(label, className, click) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

async function reply(session, request, payload, panel) {
  if (replying.has(request.id)) return;
  replying.add(request.id);
  const error = panel.querySelector('.reply-error');
  error.textContent = '';
  panel.querySelectorAll('button, input, select').forEach((node) => { node.disabled = true; });
  try {
    const result = await window.perch.action('reply', { key: session.key, requestID: request.id, ...payload });
    if (!result.ok) throw new Error(result.error);
    error.textContent = 'Reply accepted. Waiting for the session to update…';
  } catch (reason) {
    error.textContent = reason.message;
  } finally {
    replying.delete(request.id);
    panel.querySelectorAll('button, input, select').forEach((node) => { node.disabled = false; });
  }
}

function requestPanel(session) {
  const request = session.pending?.[0];
  const panel = el('div', 'request-panel');
  panel.dataset.request = request?.id || '';
  if (session.pending?.length > 1) panel.append(el('div', 'queue-count', `1 of ${session.pending.length} requests · the next appears after replying`));
  panel.append(el('div', 'detail', session.detail));
  const error = el('div', 'reply-error');
  error.setAttribute('role', 'status');
  if (request?.kind === 'permission' && session.canReply) {
    if (request.command || request.body) panel.append(el('pre', 'request-body', request.command || request.body));
    if (request.diff) panel.append(diffView(request.diff));
    const actions = el('div', 'reply-actions');
    actions.append(button('Allow once', 'allow', () => reply(session, request, { decision: 'once' }, panel)),
      button('Deny', 'deny', () => reply(session, request, { decision: 'reject' }, panel)));
    panel.append(actions);
    if (request.save?.length) {
      const saved = el('details', 'saved-approval');
      saved.append(el('summary', '', 'Saved approval options'), el('pre', 'request-body', request.save.join('\n')),
        button('Always allow these patterns…', 'secondary', () => reply(session, request, { decision: 'always' }, panel)));
      panel.append(saved);
    }
  } else if (request?.form && session.canReply && request.form.fields.every((f) => ['string', 'multiselect', 'number', 'integer', 'boolean'].includes(f.type))) {
    const form = el('form', 'question-form');
    const readers = new Map(), rows = new Map();
    for (const field of request.form.fields) {
      const row = el('fieldset', 'question-field');
      row.append(el('legend', '', field.title || field.key));
      if (field.description) row.append(el('p', 'hint', field.description));
      let read;
      if (field.type === 'multiselect') {
        const choices = field.options.map((option) => {
          const label = el('label', 'choice');
          const input = el('input'); input.type = 'checkbox'; input.checked = (field.default || []).includes(option.value);
          label.append(input, el('span', '', option.label));
          if (option.description) label.append(el('small', '', option.description));
          row.append(label);
          return { input, value: option.value };
        });
        const extra = el('input', 'answer-input');
        if (field.custom) { extra.placeholder = 'Other answer (optional)'; extra.setAttribute('aria-label', `${field.title || field.key}: other answer`); row.append(extra); }
        read = () => [...choices.filter((c) => c.input.checked).map((c) => c.value), ...(field.custom && extra.value.trim() ? [extra.value.trim()] : [])];
      } else if (field.type === 'string' && field.options?.length && !field.custom) {
        const select = el('select', 'answer-input');
        select.setAttribute('aria-label', field.title || field.key);
        const placeholder = el('option', '', 'Choose an answer…'); placeholder.value = ''; placeholder.disabled = !!field.required; select.append(placeholder);
        for (const option of field.options) { const choice = el('option', '', option.label); choice.value = option.value; select.append(choice); }
        select.value = field.default ?? ''; row.append(select); read = () => select.value;
      } else {
        const input = el('input', 'answer-input');
        input.setAttribute('aria-label', field.title || field.key);
        input.type = field.type === 'boolean' ? 'checkbox' : ['number', 'integer'].includes(field.type) ? 'number' : 'text';
        if (field.type === 'integer') input.step = '1';
        else if (field.type === 'number') input.step = 'any';
        for (const [from, to] of [['minimum', 'min'], ['maximum', 'max'], ['minLength', 'minLength'], ['maxLength', 'maxLength'], ['pattern', 'pattern']]) if (field[from] !== undefined) input[to] = field[from];
        input.placeholder = field.placeholder || '';
        if (field.type === 'boolean') input.checked = field.default ?? false;
        else input.value = field.default ?? '';
        if (field.options?.length) {
          const list = el('datalist'); list.id = `choices-${request.id}-${readers.size}`;
          for (const option of field.options) { const item = el('option', '', option.label); item.value = option.value; list.append(item); }
          input.setAttribute('list', list.id); row.append(list);
        }
        row.append(input);
        read = () => field.type === 'boolean' ? input.checked : input.type === 'number' && input.value !== '' ? Number(input.value) : input.value;
      }
      readers.set(field.key, read); rows.set(field.key, row); form.append(row);
    }
    const values = () => Object.fromEntries([...readers].map(([key, read]) => [key, read()]));
    const visible = (field, answer) => !field.hidden && (field.when || []).every((condition) => condition.op === 'eq' ? answer[condition.key] === condition.value : answer[condition.key] !== condition.value);
    const update = () => {
      const answer = values();
      for (const field of request.form.fields) {
        const row = rows.get(field.key);
        row.hidden = !visible(field, answer);
        row.disabled = row.hidden;
      }
    };
    form.addEventListener('input', update); form.addEventListener('change', update); update();
    const submit = el('button', 'allow', 'Send answer'); submit.type = 'submit'; form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const answer = values(), result = {};
      for (const field of request.form.fields) {
        const value = answer[field.key];
        if (!visible(field, answer)) { if (field.hidden && field.default !== undefined) result[field.key] = field.default; continue; }
        if (field.required && (value === '' || Array.isArray(value) && !value.length)) { error.textContent = `Please answer: ${field.title || field.key}`; return; }
        if (Array.isArray(value) && (value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? Infinity))) { error.textContent = `Check the number of choices for: ${field.title || field.key}`; return; }
        if (value !== '') result[field.key] = value;
      }
      void reply(session, request, { answer: result }, panel);
    });
    panel.append(form);
  }
  panel.append(error, button('Open in terminal ↗', 'terminal-link', () => window.perch.action('open', session.key)));
  return panel;
}

function activityPanel(session) {
  const details = el('details', 'activity-panel');
  details.open = expanded.has(session.key);
  details.append(el('summary', '', `Live activity · ${session.activity?.length || 0} recent tools`));
  details.addEventListener('toggle', () => { if (details.open) expanded.add(session.key); else expanded.delete(session.key); });
  if (!session.activity?.length) details.append(el('p', 'hint', 'New tool activity will appear here.'));
  for (const item of [...(session.activity || [])].reverse()) {
    const entry = el('section', 'activity-entry');
    entry.append(el('h3', '', `${item.name || 'Tool'} · ${item.state || 'running'}`));
    if (item.command || item.input) entry.append(el('pre', 'request-body', item.command || item.input));
    if (item.diff) {
      entry.append(diffView(item.diff));
    }
    if (item.output) { const output = el('details', 'tool-output'); output.append(el('summary', '', 'Output'), el('pre', 'request-body', item.output)); entry.append(output); }
    details.append(entry);
  }
  return details;
}
function diffView(value) {
  const diff = el('pre', 'diff');
  for (const line of value.split('\n')) diff.append(el('span', line.startsWith('+') ? 'addition' : line.startsWith('-') ? 'deletion' : '', `${line}\n`));
  return diff;
}
function render(state) {
  current = state;
  const { sessions, settings } = state;
  document.body.classList.toggle('collapsed', settings.collapsed);
  $('#expanded').hidden = settings.collapsed;
  $('#collapse').textContent = settings.collapsed ? '⌄' : '⌃';
  $('#collapse').setAttribute('aria-label', settings.collapsed ? 'Expand widget' : 'Collapse widget');
  $('#mute').classList.toggle('active', settings.muted);
  $('#mute').textContent = settings.muted ? '♩' : '♪';
  $('#mute').title = settings.muted ? 'Unmute notifications' : 'Mute notifications';
  $('#mute').setAttribute('aria-label', $('#mute').title);
  $('#mute').setAttribute('aria-pressed', String(settings.muted));
  const attention = sessions.filter((s) => ['permission', 'question', 'error', 'done'].includes(s.status)).length;
  $('#summary').textContent = attention ? `${attention} ${attention === 1 ? 'agent needs' : 'agents need'} a little of your time.` : sessions.length ? 'Heads down. Good things in progress.' : 'Your agents, all together.';
  $('#count').textContent = String(sessions.length).padStart(2, '0');
  $('#connection').textContent = state.demo ? 'DEMO MODE' : state.sources.length || settings.folders.length ? 'WSL CONNECTED' : 'LOOKING FOR WSL';
  $('#footer-text').textContent = state.demo ? 'Demo · a preview of your little team' : 'Everything stays on your machine';
  $('#empty').hidden = sessions.length > 0;
  // Keep the DOM stable between polls, preserving keyboard focus and scroll positions.
  const container = $('#sessions');
  const keys = new Set(sessions.map((s) => s.key));
  for (const card of [...container.children]) if (!keys.has(card.dataset.key)) card.remove();
  sessions.forEach((session, index) => {
      const signature = JSON.stringify([session.revision, session.activityRevision, session.title, session.detail, session.status, session.canReply]);
      const existing = [...container.children].find((card) => card.dataset.key === session.key);
      const requestID = session.pending?.[0]?.id || '';
      const editing = existing?.querySelector('.request-panel')?.dataset.request === requestID && (existing?.contains(document.activeElement) || replying.has(requestID));
      if (existing && (existing.dataset.signature === signature || editing)) {
        if (container.children[index] !== existing) container.insertBefore(existing, container.children[index] || null);
        return;
      }
      const status = Object.hasOwn(labels, session.status) ? session.status : 'idle';
      const card = el('article', `session ${status}`);
      card.dataset.key = session.key; card.dataset.signature = signature;
      const bot = button('', 'bot', () => { const activity = card.querySelector('.activity-panel'); activity.open = !activity.open; });
      bot.setAttribute('aria-label', `Show activity for ${session.title}`);
      for (const part of ['antenna', 'eyes', 'feet']) bot.append(el('i', part));
      const content = el('div', 'session-content');
      const top = el('div', 'session-top');
      const title = el('h2', '', session.title);
      title.title = session.title;
      const open = el('button', 'open-session', '↗');
      open.title = 'Attach in Windows Terminal';
      open.setAttribute('aria-label', `Open ${session.title} in Windows Terminal`);
      open.addEventListener('click', () => window.perch.action('open', session.key));
      top.append(title, open);
      const project = el('div', 'project', `${session.directory?.split('/').filter(Boolean).at(-1) || 'workspace'} / ${session.distro || 'WSL'}`);
      project.title = session.directory;
      const row = el('div', 'status-row');
      const time = el('time', '', relative(session.updatedAt));
      time.dataset.timestamp = session.updatedAt;
      row.append(el('span', 'status-dot'), el('span', '', labels[status]), time);
      content.append(top, project, row);
      card.append(bot, content);
      if (['permission', 'question', 'error'].includes(status)) {
        card.append(requestPanel(session));
      }
      card.append(activityPanel(session));
      if (existing) existing.replaceWith(card);
      else container.insertBefore(card, container.children[index] || null);
      if (container.children[index] !== card) container.insertBefore(card, container.children[index] || null);
  });
  document.querySelectorAll('time[data-timestamp]').forEach((time) => { time.textContent = relative(Number(time.dataset.timestamp)); });
  document.querySelectorAll('[data-setting]').forEach((input) => { input.checked = !!settings[input.dataset.setting]; });
  const folderSignature = JSON.stringify(settings.folders);
  if ($('#folders').dataset.signature !== folderSignature) {
    $('#folders').dataset.signature = folderSignature;
    $('#folders').replaceChildren(...settings.folders.map((folder, index) => {
      const row = el('div', 'folder');
      const remove = el('button', '', '×');
      remove.setAttribute('aria-label', `Remove ${folder.path}`);
      remove.addEventListener('click', () => window.perch.action('remove-folder', index));
      row.append(el('span', '', folder.path), remove);
      return row;
    }));
  }
  $('#errors').hidden = !state.errors.length;
  $('#errors').textContent = state.errors.join('\n');
}
$('#hide').addEventListener('click', () => window.perch.action('hide'));
$('#mute').addEventListener('click', () => window.perch.action('setting', { key: 'muted', value: !current.settings.muted }));
$('#collapse').addEventListener('click', () => window.perch.action('setting', { key: 'collapsed', value: !current.settings.collapsed }));
$('#settings').addEventListener('click', () => { $('#settings-panel').hidden = !$('#settings-panel').hidden; $('#settings').classList.toggle('active', !$('#settings-panel').hidden); });
$('#refresh').addEventListener('click', () => window.perch.action('refresh'));
$('#add-folder').addEventListener('click', () => window.perch.action('folder'));
document.querySelectorAll('[data-setting]').forEach((input) => input.addEventListener('change', () => window.perch.action('setting', { key: input.dataset.setting, value: input.checked })));
window.perch.onUpdate(render);
window.perch.getState().then(render);

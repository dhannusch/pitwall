// The server renders every state. The client keeps the draft, which editors are open and what
// is typed in them, and sends edits one at a time so a poll never answers with an older draft.
export const client = `
const root = document.querySelector('#loadout');
const notice = document.querySelector('#loadout-notice');
let view = root.querySelector('.loadout');
const daemon = view.dataset.daemon;
let draft = view.dataset.draft ? JSON.parse(view.dataset.draft) : null;
const open = new Set(), values = new Map(), messages = new Map();
let queue = Promise.resolve(), stopped = false, pinning = false, leaving = false;
const serial = task => { const run = queue.then(task); queue = run.catch(() => {}); return run; };
const say = text => { notice.textContent = text; };
const fields = key => [...view.querySelectorAll('[data-editor="' + key + '"] :is(input, textarea)')];

function setMessage(kind, key, text) {
  const selector = '[data-' + kind + '="' + key + '"]';
  if (text) messages.set(selector, text); else messages.delete(selector);
  const target = view.querySelector(selector);
  if (target) target.textContent = text;
}

function show(focus) {
  for (const editor of view.querySelectorAll('[data-editor]')) editor.hidden = !open.has(editor.dataset.editor);
  for (const button of view.querySelectorAll('[data-open]')) button.setAttribute('aria-expanded', String(open.has(button.dataset.open)));
  for (const [id, value] of values) { const field = view.querySelector('#' + CSS.escape(id)); if (field) field.value = value; }
  for (const [selector, text] of messages) { const target = view.querySelector(selector); if (target) target.textContent = text; }
  if (!focus) return;
  const found = focus.id ? view.querySelector('#' + CSS.escape(focus.id)) : view.querySelector('[data-focus="' + CSS.escape(focus.key) + '"]');
  // A button that went away with its change hands focus to what its row now offers, such as Undo.
  const target = found && !found.closest('[hidden]') ? found
    : focus.row ? [...view.querySelectorAll('[data-row="' + CSS.escape(focus.row) + '"] .item-actions button')].at(-1) : null;
  if (!target) return;
  target.focus({ preventScroll: true });
  if (focus.start != null && 'setSelectionRange' in target) { target.setSelectionRange(focus.start, focus.end); target.scrollTop = focus.scroll; }
}

function swap(html) {
  for (const key of open) for (const field of fields(key)) values.set(field.id, field.value);
  const active = document.activeElement;
  const focus = active && view.contains(active) && (active.id || active.dataset.focus)
    ? { id: active.matches('input, textarea') ? active.id : null, key: active.dataset.focus, row: active.closest('[data-row]')?.dataset.row,
      start: active.selectionStart, end: active.selectionEnd, scroll: active.scrollTop }
    : null;
  const expanded = [...view.querySelectorAll('details[open][data-preserve]')].map(d => d.dataset.preserve);
  root.innerHTML = html;
  view = root.querySelector('.loadout');
  draft = JSON.parse(view.dataset.draft);
  for (const detail of view.querySelectorAll('details[data-preserve]')) detail.open = expanded.includes(detail.dataset.preserve);
  show(focus);
  showRequests();
}

/** Renders the draft, after an edit when one is given. Returns the edit's error, or null. */
async function render(edit, signal = AbortSignal.timeout(8000)) {
  const response = await fetch('/api/loadout/view', { method: 'POST', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ daemon, draft: draft ?? undefined, edit }) });
  if (response.status === 401) { stopped = true; say('Your sign-in expired. Open a new sign-in link.'); return null; }
  if (response.status === 409) { draft = null; say((await response.json()).error); return render(undefined, signal); }
  if (response.status === 400 || response.status === 422) return (await response.json()).error || 'That change is not valid.';
  if (!response.ok) throw new Error('view');
  const html = await response.text();
  // Keep a native menu intact while the owner is choosing from it, but never longer.
  if (edit || !livePicking()) swap(html);
  return null;
}

const edit = (change, key) => serial(async () => {
  try {
    const error = await render(change);
    if (key) setMessage('error', key, error ?? ''); else if (error) say(error);
    return error === null;
  } catch { say('Could not reach the dashboard. Try again.'); return false; }
});

function close(key, refocus) {
  open.delete(key);
  for (const field of fields(key)) values.delete(field.id);
  setMessage('error', key, ''); setMessage('status', key, '');
  show(null);
  if (refocus) view.querySelector('[data-open="' + key + '"]')?.focus();
}

function toggle(key) {
  if (open.has(key)) return close(key, false);
  open.add(key);
  show(null);
  view.querySelector('[data-editor="' + key + '"] :is(input, textarea, select)')?.focus();
}

async function pinSkill() {
  const url = (view.querySelector('#skill-url')?.value ?? '').trim();
  if (!url) return setMessage('error', 'skill', 'Paste a GitHub folder URL.');
  if (pinning) return;
  pinning = true;
  setMessage('error', 'skill', '');
  setMessage('status', 'skill', 'Asking ' + view.dataset.name + ' to pin this folder…');
  try {
    const started = await fetch('/api/loadout/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ daemon, url }) });
    const body = await started.json();
    if (!started.ok) return setMessage('error', 'skill', body.error || 'Could not ask the computer.');
    for (let i = 0; i < 40; i++) {
      await new Promise(done => setTimeout(done, 750));
      const response = await fetch('/api/loadout/resolution?' + new URLSearchParams({ daemon, request: body.request }), { cache: 'no-store' });
      const state = await response.json();
      if (!response.ok) return setMessage('error', 'skill', state.error);
      if (state.state !== 'done') continue;
      if (!state.result.ok) return setMessage('error', 'skill', state.result.error);
      if (await edit({ op: 'add-skill', request: body.request }, 'skill')) close('skill', true);
      return;
    }
    setMessage('error', 'skill', 'The computer did not answer within 30 seconds. Try again.');
  } catch { setMessage('error', 'skill', 'Could not reach the dashboard. Try again.'); }
  finally { pinning = false; setMessage('status', 'skill', ''); }
}

const submits = {
  instructions: async () => { if (await edit({ op: 'instructions', text: view.querySelector('#instructions-text').value }, 'instructions')) close('instructions', true); },
  skill: pinSkill,
  server: async () => {
    const value = id => view.querySelector(id).value;
    if (await edit({ op: 'add-server', name: value('#server-name'), command: value('#server-command'), args: value('#server-args') }, 'server')) close('server', true);
  },
};

async function save() {
  const button = view.querySelector('#save');
  if (!button || button.disabled || !draft) return;
  button.disabled = true;
  await serial(async () => {
    try {
      const response = await fetch('/api/loadout/save', { method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ daemon, ...draft }) });
      const result = await response.json();
      if (response.ok || response.status === 409) { draft = null; for (const key of [...open]) close(key, false); }
      say(response.ok ? '' : result.error || 'Could not save. Try again.');
    } catch { say('Could not confirm the save. Check the state before saving again.'); }
    await render().catch(() => {});
  });
}

// A tool update request waits for the computer's next report. Until then the page shows it as
// requested, so a refresh in between does not offer the same button again.
const requests = new Map();
function showRequests() {
  const now = Date.now();
  for (const [key, request] of requests) {
    if (now - request.at > 15000) { requests.delete(key); continue; }
    if (key === 'automatic') {
      const toggle = view.querySelector('[data-automatic]');
      if (toggle && toggle.checked !== request.enabled) toggle.checked = request.enabled; else requests.delete(key);
      continue;
    }
    const button = view.querySelector('[data-tool-update][data-focus="update-' + key + '"]');
    if (button) { button.disabled = true; button.textContent = 'Requesting…'; } else requests.delete(key);
  }
}

function toolUpdate(command) {
  const key = command.action === 'update' ? command.tool : 'automatic';
  requests.set(key, { at: Date.now(), enabled: command.enabled });
  showRequests();
  void serial(async () => {
    try {
      const response = await fetch('/api/loadout/tool-update', { method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ daemon, command }) });
      if (!response.ok) {
        requests.delete(key);
        say((await response.json().catch(() => ({}))).error || 'Could not request the change.');
      } else say('');
      await render();
    } catch {
      requests.delete(key);
      say('Could not confirm the change. Check this computer’s status.');
    }
  });
}

async function copy(button) {
  const label = button.querySelector('[data-copy-label]');
  try { await navigator.clipboard.writeText(button.dataset.copy); label.textContent = 'Copied'; }
  catch { label.textContent = 'Select and copy'; }
  setTimeout(() => { if (label.isConnected) label.textContent = 'Copy'; }, 2000);
}

root.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !root.contains(button) || button.disabled) return;
  if (button.dataset.toolUpdate) toolUpdate(JSON.parse(button.dataset.toolUpdate));
  else if (button.dataset.copy) copy(button);
  else if (button.dataset.open) toggle(button.dataset.open);
  else if (button.dataset.close) close(button.dataset.close, true);
  else if (button.dataset.edit) edit(JSON.parse(button.dataset.edit));
  else if (button.dataset.submit) submits[button.dataset.submit]();
  else if (button.id === 'save') save();
});

root.addEventListener('change', event => {
  const target = event.target;
  if (target.id === 'computer') {
    if (view.dataset.changed === 'true' && !confirm('Leave without saving your changes?')) { target.value = daemon; return; }
    leaving = true;
    location.href = '/loadout?daemon=' + encodeURIComponent(target.value);
  } else if (target.matches('[data-automatic]')) {
    toolUpdate({ action: 'automatic', enabled: target.checked });
  } else if (target.matches('[data-default]')) {
    edit({ op: 'default', tool: target.dataset.tool, field: target.dataset.field, value: target.value }, target.dataset.field);
  }
});

// Enter never saves from a field. In a one-line field it does that field's own step, and
// Cmd or Ctrl with Enter finishes the open editor, or saves when focus is outside one.
root.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  const target = event.target;
  const editor = target.closest('[data-editor]')?.dataset.editor;
  if (event.metaKey || event.ctrlKey) { event.preventDefault(); if (editor && submits[editor]) submits[editor](); else if (!editor) save(); return; }
  const next = { 'skill-url': () => submits.skill(), 'server-name': () => view.querySelector('#server-command').focus(), 'server-command': () => view.querySelector('#server-args').focus() }[target.id];
  if (next) { event.preventDefault(); next(); }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && event.target === document.body) { event.preventDefault(); save(); }
});
addEventListener('beforeunload', event => { if (!leaving && view.dataset.changed === 'true') event.preventDefault(); });

show(null);
// The shared live loop refreshes on an interval and at once when the phone wakes, the tab comes
// back or the network returns. The server already waits out a short computer restart.
if (daemon) pitwallLive(signal => serial(async () => {
  if (stopped) return false;
  await render(undefined, signal);
  return !stopped;
}), 2500, lost => {
  if (lost) { notice.dataset.lost = '1'; say('Connection lost. Showing the last known state. Retrying…'); }
  else if (notice.dataset.lost) { delete notice.dataset.lost; say(''); }
});
`;
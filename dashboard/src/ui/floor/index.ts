import { pwaHead } from "../pwa/index.ts";
import { page } from "../material/shell.ts";
import { FloorState } from "./model.ts";
import { renderFloor } from "./render.ts";
import { style } from "./style.ts";
import { promptClient, promptStyle } from "../prompt/index.ts";

// The server escapes all model text. Client state is only the owner's current view.
const client = `
const floor = document.querySelector('#floor');
let computer, filter = 'all', attention = false, selected, showDetail = false;
function applyView() {
  const picker = floor.querySelector('#computer');
  const sections = [...floor.querySelectorAll('[data-computer]')];
  if (!sections.some(s => s.dataset.computer === computer)) computer = picker?.value;
  if (picker) picker.value = computer;
  let section;
  for (const candidate of sections) {
    candidate.hidden = candidate.dataset.computer !== computer;
    if (!candidate.hidden) section = candidate;
  }
  const status = floor.querySelector('#computer-status');
  status?.replaceChildren();
  if (!section || !status) return;
  const online = section.dataset.connected === 'true';
  status.classList.toggle('tone-ok', online);
  status.classList.toggle('tone-warn', !online);
  const dot = document.createElement('span'); dot.className = 'led';
  const text = document.createElement('strong'); text.textContent = section.dataset.revoked === 'true' ? 'Revoked' : online ? 'Connected' : 'Offline';
  status.append(dot, text, document.createTextNode(' · ' + section.dataset.name));
  for (const button of section.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  const waiting = section.querySelector('[data-attention]');
  if (waiting.hidden) attention = false;
  waiting.setAttribute('aria-pressed', String(attention));
  const rows = [...section.querySelectorAll('[data-key]')];
  for (const row of rows) row.hidden = (filter !== 'all' && row.dataset.tool !== filter) || (attention && row.dataset.state !== 'input-required');
  const visible = rows.filter(row => !row.hidden);
  if (!visible.some(row => row.dataset.key === selected)) { selected = visible[0]?.dataset.key; showDetail = false; }
  for (const row of rows) row.setAttribute('aria-pressed', String(row.dataset.key === selected));
  for (const detail of section.querySelectorAll('[data-detail]')) detail.hidden = detail.dataset.detail !== selected;
  section.querySelector('[data-detail-empty]').hidden = selected !== undefined;
  section.querySelector('.workspace').classList.toggle('show-detail', showDetail);
  const activeEmpty = section.querySelector('[data-active-empty]');
  activeEmpty.hidden = visible.some(row => row.closest('[data-active]'));
  activeEmpty.textContent = filter !== 'all' || attention ? 'No active jobs match these filters.' : 'No active jobs. New work appears here as it starts.';
  section.querySelector('[data-recent-empty]').hidden = visible.some(row => row.closest('[data-recent]'));
}
floor.addEventListener('change', event => {
  if (event.target.id !== 'computer') return;
  computer = event.target.value; selected = undefined; showDetail = false; applyView();
});
floor.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-filter')) { filter = button.dataset.filter; showDetail = false; }
  else if (button.hasAttribute('data-attention')) { attention = !attention; showDetail = false; }
  else if (button.hasAttribute('data-key')) { selected = button.dataset.key; showDetail = true; }
  else if (button.hasAttribute('data-back')) showDetail = false;
  else return;
  applyView();
  if (button.hasAttribute('data-key') && matchMedia('(max-width:740px)').matches) {
    floor.querySelector('[data-computer]:not([hidden]) .inspector').focus();
  } else if (button.hasAttribute('data-back')) {
    [...floor.querySelectorAll('[data-key]')].find(row => !row.closest('[hidden]') && row.dataset.key === selected)?.focus();
  }
});
applyView();
const connection = document.querySelector('#connection');
// The shared live loop calls this on an interval, and at once when the phone wakes or the tab
// comes back. A brief outage shows only in the header; the notice waits until it lasts.
pitwallLive(async signal => {
  const res = await fetch('/api/floor', { cache: 'no-store', signal });
  if (res.status === 401) {
    connection.textContent = 'Your sign-in expired. Open a new sign-in link.';
    floor.replaceChildren(); return false;
  }
  if (!res.ok) throw new Error('Refresh failed');
  const html = await res.text();
  // Keep a native computer menu intact while the owner is choosing.
  if (livePicking()) return;
  const focused = document.activeElement;
  const focus = focused?.closest('[data-key], [data-filter], [data-attention], [data-back], .inspector, #computer');
  const focusKey = focus?.dataset.key, focusFilter = focus?.dataset.filter;
  const focusAttention = focus?.hasAttribute('data-attention'), focusBack = focus?.hasAttribute('data-back');
  const focusInspector = focus?.classList.contains('inspector'), focusPicker = focus?.id === 'computer';
  floor.innerHTML = html;
  applyView();
  const section = floor.querySelector('[data-computer]:not([hidden])');
  if (focusKey) [...section.querySelectorAll('[data-key]')].find(row => row.dataset.key === focusKey && !row.hidden)?.focus({preventScroll:true});
  else if (focusFilter) [...section.querySelectorAll('[data-filter]')].find(button => button.dataset.filter === focusFilter)?.focus({preventScroll:true});
  else if (focusAttention) section?.querySelector('[data-attention]:not([hidden])')?.focus({preventScroll:true});
  else if (focusBack) section?.querySelector('[data-detail]:not([hidden]) [data-back]')?.focus({preventScroll:true});
  else if (focusInspector) section?.querySelector('.inspector')?.focus({preventScroll:true});
  else if (focusPicker) floor.querySelector('#computer')?.focus({preventScroll:true});
}, 2000, lost => {
  connection.textContent = lost ? 'Connection lost. Showing last known activity. Retrying…' : '';
});
`;

export function floorResponse(raw: unknown, fragment = false): Response {
  const state = FloorState.parse(raw);
  const content = renderFloor(state);
  if (fragment) return new Response(content, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  return page({ title: "Job monitor", current: "floor", live: true, head: pwaHead, style: style + promptStyle, script: client + promptClient,
    body: `<p id="connection" role="status" aria-live="polite"></p><div id="floor">${content}</div>` });
}

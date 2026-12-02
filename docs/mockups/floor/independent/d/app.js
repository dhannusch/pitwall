const tools = {
  claude: { name: 'Claude Code', icon: 'claude-code.png' },
  codex: { name: 'Codex', icon: 'codex.png' },
};
const jobs = [
  { id: 'PW-241', tool: 'claude', title: 'Review the session token migration', agent: 'Grok Bot', state: 'input', elapsed: '18 min', activity: 'Asked which clients still need v1 tokens.', detail: 'Can I remove the fallback for v1 session tokens, or do the desktop clients still depend on it?' },
  { id: 'PW-240', tool: 'codex', title: 'Fix the stale invoice preview', agent: 'Grok Bot', state: 'working', elapsed: '16 min', activity: 'Running the billing integration tests.' },
  { id: 'PW-239', tool: 'claude', title: 'Trace dropped webhook deliveries', agent: 'Release Bot', state: 'working', elapsed: '12 min', activity: 'Comparing retry logs with the delivery queue.' },
  { id: 'PW-238', tool: 'codex', title: 'Add keyboard shortcuts to search', agent: 'Grok Bot', state: 'working', elapsed: '9 min', activity: 'Wiring Escape to close the search panel.' },
  { id: 'PW-237', tool: 'claude', title: 'Audit the release workflow', agent: 'Release Bot', state: 'working', elapsed: '6 min', activity: 'Reading the deployment approval rules.' },
  { id: 'PW-236', tool: 'codex', title: 'Cover the CSV import edge cases', agent: 'Grok Bot', state: 'working', elapsed: '4 min', activity: 'Building fixtures for quoted fields.' },
  { id: 'PW-235', tool: 'claude', title: 'Reconcile pagination behavior', agent: 'Grok Bot', state: 'completed', elapsed: '11 min', activity: 'Documented and verified cursor behavior across 3 API endpoints.' },
  { id: 'PW-234', tool: 'codex', title: 'Repair the nightly build', agent: 'Release Bot', state: 'completed', elapsed: '24 min', activity: 'Updated the build cache key and verified the nightly build locally.' },
];
const statuses = { submitted: 'Submitted', working: 'Working', input: 'Needs Input', completed: 'Completed', canceled: 'Canceled', failed: 'Failed' };
const terminal = new Set(['completed', 'canceled', 'failed']);
const $ = (selector) => document.querySelector(selector);
const jobsList = $('#jobs');
const recent = $('#results');
const filter = $('#filter');
const machine = $('#machine');
const detail = $('#detail');
const confirmation = $('#confirm');
const formats = {
  time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }),
  day: new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }),
  percent: new Intl.NumberFormat(undefined, { style: 'percent' }),
};
const symbols = {
  arrow: '<path d="m6 4 4 4-4 4"/>',
  moon: '<path d="M20.2 15.5A8.8 8.8 0 0 1 8.5 3.8 8.9 8.9 0 1 0 20.2 15.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const states = new Set(['online', 'offline', 'unpaired']);
const filters = new Set(['all', 'working', 'input']);
let page = readUrl();
let returnFocus = null;

function readUrl() {
  const params = new URLSearchParams(location.search);
  const state = params.get('computer');
  const view = params.get('status');
  const job = params.get('job');
  let stored;
  try { stored = localStorage.getItem('pitwall-prototype-d-theme'); } catch {}
  const theme = params.get('theme') || stored;
  return {
    machine: states.has(state) ? state : 'online',
    filter: filters.has(view) ? view : 'all',
    job: state !== 'unpaired' && jobs.some((entry) => entry.id === job) ? job : null,
    theme: ['light', 'dark'].includes(theme) ? theme : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  };
}

function syncUrl() {
  const url = new URL(location.href);
  const params = { status: page.filter === 'all' ? null : page.filter, computer: page.machine === 'online' ? null : page.machine, job: page.job, theme: page.theme };
  Object.entries(params).forEach(([key, value]) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
  history.replaceState(null, '', url);
}

function symbol(name, size = 20, className = '') {
  const view = name === 'arrow' ? 16 : 24;
  return `<svg class="${className}" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${symbols[name]}</svg>`;
}

function icon(key) {
  return `<span class="tool-icon"><img src="assets/${tools[key].icon}" alt="" width="23" height="23"></span>`;
}

function status(state) {
  return `<span class="status ${state}"><span class="dot" aria-hidden="true"></span>${statuses[state]}</span>`;
}

function row(job) {
  return `<button type="button" class="job ${job.state === 'input' ? 'is-input' : ''}" data-job="${job.id}" aria-haspopup="dialog">
    ${icon(job.tool)}
    <span class="job-copy"><span class="job-name">${job.title}</span>
    <span class="activity"><span class="hiring" translate="no">${tools[job.tool].name} · ${job.agent}</span><span class="activity-divider"> · </span><span class="activity-text">${job.activity}</span></span></span>
    ${status(job.state)}
    <span class="elapsed">${job.elapsed}</span>
    ${symbol('arrow', 15, 'arrow')}
  </button>`;
}

function reset(date, format) {
  return `<p>Resets <time datetime="${date}">${format.format(new Date(date))} CT</time></p>`;
}

function windowUsage(tool, label, reading, date, format) {
  const value = typeof reading === 'number' ? `${formats.percent.format(reading)} used` : reading;
  const tone = reading === 'Available' ? 'good' : reading === 'Near limit' ? 'warning' : '';
  return `<div class="limit">
    <div class="limit-header"><strong>${label}</strong><span class="${tone}">${value}</span></div>
    ${typeof reading === 'number' ? `<progress class="bar" aria-label="${tool} ${label} used" value="${reading * 100}" max="100"></progress>` : ''}
    ${date ? reset(date, format) : '<p>Reset time unknown</p>'}
  </div>`;
}

function usagePanel(key, windows) {
  return `<section class="usage-card"><h3>${icon(key)}<span translate="no">${tools[key].name}</span></h3>${windows.join('')}</section>`;
}

function render() {
  const isEmpty = page.machine === 'unpaired';
  const isOffline = page.machine === 'offline';
  const now = jobs.filter((job) => !terminal.has(job.state));
  const needsInput = now.filter((job) => job.state === 'input').length;
  const working = now.filter((job) => job.state === 'working').length;
  const visible = now.filter((job) => page.filter === 'all' || job.state === page.filter);
  const finished = jobs.filter((job) => terminal.has(job.state));
  machine.value = page.machine;
  $('#connection-dot').dataset.state = page.machine;
  $('#machine-summary').textContent = isEmpty ? 'Connect a computer to see worker jobs.' :
    isOffline ? 'Studio Mac is offline · Last seen at 10:42 AM CT' : 'Studio Mac is connected · Live worker activity';
  $('#workspace').hidden = isEmpty;
  $('#stats').hidden = isEmpty || isOffline;
  $('#stats').innerHTML = `<div class="stat"><strong>${working}</strong><span>Working</span></div>
    <div class="stat attention"><strong>${needsInput}</strong><span>Needs Input</span></div>`;
  const notice = $('#machine-notice');
  notice.hidden = !isEmpty && !isOffline;
  notice.className = 'notice';
  notice.innerHTML = isEmpty ? '<strong>No Paired Computer</strong>Pair your computer from the Pitwall CLI. Jobs and plan usage will appear here after it connects.' :
    '<strong>Showing the Last Update</strong>Check that Studio Mac is awake and the Pitwall worker is running to resume live updates.';
  jobsList.innerHTML = visible.length ? visible.map(row).join('') : '<p class="empty">No jobs match this status.</p>';
  recent.innerHTML = finished.map(row).join('');
  filter.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.filter === page.filter)));
  renderUsage(isOffline);
  const dark = page.theme === 'dark';
  document.documentElement.dataset.theme = page.theme;
  $('meta[name="theme-color"]').content = dark ? '#1c1b18' : '#f8f6f0';
  $('#theme').setAttribute('aria-label', `Switch to ${dark ? 'light' : 'dark'} theme`);
  $('#theme').title = dark ? 'Switch to Light Theme' : 'Switch to Dark Theme';
  $('#theme').innerHTML = symbol(dark ? 'sun' : 'moon', 18);
}

function renderUsage(isOffline) {
  $('.usage-caption').textContent = isOffline ? 'Last reported readings before disconnect.' : 'Shared across jobs on each tool.';
  $('#usage-panels').innerHTML = usagePanel('claude', [
    windowUsage(tools.claude.name, 'Session', 'Available', '2026-12-01T18:00:00Z', formats.time),
    windowUsage(tools.claude.name, 'Weekly', 'Unknown', null, formats.day),
  ]) + usagePanel('codex', [
    windowUsage(tools.codex.name, '5-hour window', .38, '2026-12-01T18:20:00Z', formats.time),
    windowUsage(tools.codex.name, 'Weekly', .62, '2026-12-04T15:00:00Z', formats.day),
  ]);
}

function renderDetail() {
  const job = jobs.find((entry) => entry.id === page.job);
  if (!job) return;
  const finished = terminal.has(job.state);
  const waiting = job.state === 'input';
  const recordedAt = Date.parse('2026-12-01T16:42:00Z');
  const elapsedMinutes = Number.parseInt(job.elapsed, 10);
  const submittedAt = new Date(recordedAt - elapsedMinutes * 60 * 1000);
  const activityAt = new Date(recordedAt - (finished ? 2 : 1) * 60 * 1000);
  const context = waiting ? `<section class="detail-section"><h3>Worker Question</h3><p>${job.detail}</p>
    <p class="note">Waiting for ${job.agent} to reply in its thread.</p></section>` : '';
  $('#detail-inner').innerHTML = `<div class="dialog-top">
    <div class="tool-line">${icon(job.tool)}<span translate="no">${tools[job.tool].name}</span></div>
    <button type="button" class="icon-button" id="close-detail" aria-label="Close job details">${symbol('close')}</button>
    </div>
    <h2 id="detail-title">${job.title}</h2>
    <div class="dialog-meta">${status(job.state)}<span>Hired by <strong translate="no">${job.agent}</strong></span><span>${job.elapsed} elapsed</span><span translate="no">${job.id}</span></div>
    ${context}
    <section class="detail-section"><h3>${finished ? 'Result' : 'Activity'}</h3>
      <ol class="event-list">
        <li><time datetime="${activityAt.toISOString()}">${formats.time.format(activityAt)}</time><span>${job.activity}</span></li>
        <li><time datetime="${submittedAt.toISOString()}">${formats.time.format(submittedAt)}</time><span>${tools[job.tool].name} started the job.</span></li>
      </ol>
      <p class="note">Full transcripts are kept on Studio Mac.</p>
    </section>
    ${!finished && page.machine === 'online' ? '<div class="dialog-actions"><button class="secondary" id="stop-job" type="button">Stop Job</button></div>' : ''}`;
  $('#close-detail').addEventListener('click', () => detail.close());
  $('#stop-job')?.addEventListener('click', () => {
    confirmation.returnValue = '';
    confirmation.showModal();
  });
}

function openJob(id, opener) {
  page.job = id;
  returnFocus = opener;
  syncUrl();
  renderDetail();
  detail.showModal();
  $('#close-detail').focus();
}

function wireJobs(event) {
  const rowButton = event.target.closest('button[data-job]');
  if (rowButton) openJob(rowButton.dataset.job, rowButton);
}

jobsList.addEventListener('click', wireJobs);
recent.addEventListener('click', wireJobs);
filter.addEventListener('click', (event) => {
  const selection = event.target.closest('button[data-filter]');
  if (!selection) return;
  page.filter = selection.dataset.filter;
  syncUrl();
  render();
  $('#announcement').textContent = `${jobsList.querySelectorAll('button').length} jobs shown.`;
});
machine.addEventListener('change', () => {
  page.machine = machine.value;
  syncUrl();
  render();
  $('#announcement').textContent = $('#machine-summary').textContent;
});
$('#theme').addEventListener('click', () => {
  page.theme = page.theme === 'light' ? 'dark' : 'light';
  try { localStorage.setItem('pitwall-prototype-d-theme', page.theme); } catch {}
  syncUrl();
  render();
});
detail.addEventListener('close', () => {
  page.job = null;
  syncUrl();
  if (returnFocus?.isConnected) returnFocus.focus();
  else $('#main').focus();
});
confirmation.addEventListener('close', () => {
  if (confirmation.returnValue !== 'stop') return;
  const job = jobs.find((entry) => entry.id === page.job);
  job.state = 'canceled';
  job.activity = 'Stopped by the owner.';
  returnFocus = null;
  render();
  renderDetail();
  $('#close-detail').focus();
  $('#announcement').textContent = `${job.title} was stopped.`;
});
render();
if (page.job) openJob(page.job, null);

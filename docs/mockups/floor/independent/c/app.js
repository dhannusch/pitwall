const tools = {
  claude: { name: 'Claude Code', icon: 'assets/claude-code.png' },
  codex: { name: 'Codex', icon: 'assets/codex.png' },
};
const states = {
  submitted: 'Submitted', working: 'Working', input: 'Needs input',
  completed: 'Completed', canceled: 'Canceled', failed: 'Failed',
};
const jobs = [
  { id: 'PW-128', tool: 'claude', title: 'Add invoice retry handling', agent: 'Grok Bot', state: 'input', activity: 'Asked which retry policy to use for expired cards.', elapsed: '12m 08s', time: '14:31', previous: 'Mapped failure cases in the billing adapter.', start: '14:19', question: 'Should expired cards retry overnight, or wait for the customer to update their payment method?' },
  { id: 'PW-129', tool: 'codex', title: 'Fix the session refresh race', agent: 'Grok Bot', state: 'working', activity: 'Running concurrent refresh tests against the patch.', elapsed: '09m 42s', time: '14:30', previous: 'Reproduced simultaneous refresh calls in a failing test.', start: '14:21' },
  { id: 'PW-130', tool: 'claude', title: 'Split webhook validation', agent: 'Release Bot', state: 'working', activity: 'Moving signature checks before payload parsing.', elapsed: '08m 16s', time: '14:30', previous: 'Identified shared code in the webhook entry points.', start: '14:23' },
  { id: 'PW-131', tool: 'codex', title: 'Verify export on large datasets', agent: 'Data Bot', state: 'working', activity: 'Profiling memory during a 100,000-row export.', elapsed: '06m 03s', time: '14:29', previous: 'Prepared a generated dataset for the export test.', start: '14:25' },
  { id: 'PW-132', tool: 'claude', title: 'Revise the setup guide', agent: 'Release Bot', state: 'working', activity: 'Checking the new setup steps against a clean install.', elapsed: '04m 55s', time: '14:29', previous: 'Updated the setup steps for the current release.', start: '14:26' },
  { id: 'PW-133', tool: 'codex', title: 'Audit keyboard navigation', agent: 'Grok Bot', state: 'working', activity: 'Checking focus order on the account settings screen.', elapsed: '02m 21s', time: '14:30', previous: 'Listed keyboard paths through account settings.', start: '14:29' },
  { id: 'PW-125', tool: 'codex', title: 'Remove deprecated config flags', agent: 'Release Bot', state: 'completed', activity: 'Removed three legacy flags and updated the config tests.', elapsed: '08m 19s', time: '14:15', previous: 'Updated the upgrade notes and checked older sample configs.', start: '14:07' },
  { id: 'PW-124', tool: 'claude', title: 'Triage flaky login tests', agent: 'Grok Bot', state: 'completed', activity: 'Traced both failures to a shared test fixture.', elapsed: '14m 02s', time: '14:03', previous: 'Reran the login suite with isolated fixtures.', start: '13:49' },
];
const travelJobs = [
  { id: 'PW-117', tool: 'codex', title: 'Review the import error messages', agent: 'Grok Bot', state: 'working', activity: 'Comparing parsing failures across CSV and TSV inputs.', elapsed: '03m 12s', time: '13:42', previous: 'Collected sample files that trigger the errors.', start: '13:39' },
];
const icon = (path) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + path + '</svg>';
const chevron = '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
const toolIcon = (tool) => '<img class="tool-icon" alt="" src="' + tools[tool].icon + '" width="24" height="24">';
const stateLabel = (state) => '<span class="state ' + state + '"><span class="dot"></span>' + states[state] + '</span>';
const find = (id) => document.getElementById(id);
const mobile = matchMedia('(max-width: 820px)');
const machine = find('machine');
const detailDialog = find('detail-dialog');
const stopDialog = find('stop-dialog');
const theme = find('theme');
const systemTheme = matchMedia('(prefers-color-scheme: light)');
let selected = jobs[0].id;
let filter = 'all';
let confirmJob;
let opener;
let themeOverride;

function applyTheme() {
  const light = themeOverride ? themeOverride === 'light' : systemTheme.matches;
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  theme.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
  theme.title = theme.getAttribute('aria-label');
  theme.innerHTML = light
    ? icon('<path d="M20 15A9 9 0 0 1 9 4a8.5 8.5 0 1 0 11 11Z"/>')
    : icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19m0-14-1.4 1.4M6.4 17.6 5 19"/>');
}
theme.addEventListener('click', () => {
  themeOverride = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
});
systemTheme.addEventListener('change', applyTheme);

function capacityRow(name, reading, reset, used) {
  const meter = used === undefined ? '' :
    '<meter class="meter" value="' + used + '" min="0" max="100" aria-label="Codex ' + name + ' usage">' + used + '%</meter>';
  return '<div class="usage-row"><span class="window">' + name + '</span><span class="reading' +
    (reading === 'Available' ? ' available' : '') + '">' + reading + '</span>' + meter +
    '<span class="reset">' + reset + '</span></div>';
}

function renderCapacity() {
  const heading = '<div class="usage-kicker">Shared plan capacity</div>';
  if (machine.value === 'empty') {
    find('capacity').hidden = true;
    return;
  }
  find('capacity').hidden = false;
  const live = machine.value === 'studio';
  function group(tool, content) {
    return '<div class="usage-tool"><h2 class="tool-title">' + toolIcon(tool) + tools[tool].name + '</h2>' + content + '</div>';
  }
  const unknown = capacityRow('5-hour', 'Unknown', 'Reset unknown') + capacityRow('Weekly', 'Unknown', 'Reset unknown');
  find('capacity').innerHTML = heading +
    group('claude', live ? capacityRow('5-hour', 'Available', 'Resets today, 16:00') + capacityRow('Weekly', 'Unknown', 'Reset unknown') : unknown) +
    group('codex', live ? capacityRow('5-hour', '61% used', 'Today, 17:20', 61) + capacityRow('Weekly', '34% used', 'Thu, 09:00', 34) : unknown);
}

function renderRow(job) {
  return '<li><button type="button" data-job="' + job.id + '" class="job-row' + (selected === job.id ? ' selected' : '') +
    '" aria-pressed="' + (selected === job.id) + '"><span class="job-main">' + toolIcon(job.tool) +
    '<span class="job-text"><span class="job-name">' + job.title +
    '</span><span class="job-meta">' + tools[job.tool].name + ' · ' + job.agent +
    '</span><span class="job-activity">' + job.activity + '</span></span></span>' +
    stateLabel(job.state) + '<span class="elapsed">' + job.elapsed + '</span>' + chevron + '</button></li>';
}

function currentJobs() {
  if (machine.value === 'studio') return jobs;
  if (machine.value === 'travel') return travelJobs;
  return [];
}

function renderLists() {
  const current = currentJobs();
  const active = current.filter((job) => ['submitted', 'working', 'input'].includes(job.state));
  const finished = current.filter((job) => ['completed', 'canceled', 'failed'].includes(job.state));
  const shown = filter === 'input' ? active.filter((job) => job.state === 'input') : active;
  const working = active.filter((job) => job.state === 'working').length;
  const waiting = active.filter((job) => job.state === 'input').length;
  const summary = [working + ' working', waiting + ' need' + (waiting === 1 ? 's' : '') + ' input'];
  const submitted = active.length - working - waiting;
  if (submitted) summary.push(submitted + ' submitted');
  find('active-summary').textContent = summary.join(' · ');
  find('active-list').innerHTML = shown.map(renderRow).join('');
  find('recent-list').innerHTML = finished.map(renderRow).join('');
  find('recent-heading').closest('section').hidden = !finished.length;
  find('active-empty').hidden = !!shown.length;
  find('active-empty').textContent = filter === 'input' ? 'No jobs need input.' : 'No active jobs.';
  find('filters').querySelectorAll('button').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.filter === filter);
  });
}

function renderDetail() {
  const job = currentJobs().find((item) => item.id === selected);
  const target = mobile.matches ? find('mobile-detail') : find('desktop-detail');
  (mobile.matches ? find('desktop-detail') : find('mobile-detail')).replaceChildren();
  if (!job) {
    target.innerHTML = '<p class="empty-detail">Select a job to see its activity and details.</p>';
    return;
  }
  const closing = mobile.matches ?
    '<button type="button" class="icon-button" data-close aria-label="Close job details">' + icon('<path d="m6 6 12 12M18 6 6 18"/>') + '</button>' : '';
  const attention = job.state === 'input' ?
    '<div class="attention"><strong>Waiting for ' + job.agent + '</strong><p>' + job.question + '</p></div>' : '';
  const result = ['completed', 'canceled', 'failed'].includes(job.state)
    ? '<div class="result"><h3>Result</h3><p>' + job.activity + '</p></div>' : '';
  const timeline = [
    [job.time, job.activity],
    [job.time === '14:31' && job.id === 'PW-128' ? '14:27' : job.start, job.previous],
    [job.start, job.agent + ' submitted the job.'],
  ];
  const thread = job.question ? '<strong>' + tools[job.tool].name + '</strong><br>' + job.question : 'No messages have been exchanged for this job.';
  const active = ['submitted', 'working', 'input'].includes(job.state);
  const stop = active ? '<div class="detail-actions"><button class="danger" type="button" data-stop' +
    (machine.value === 'travel' ? ' disabled title="Computer offline"' : '') + '>Stop job</button></div>' : '';
  target.innerHTML = '<div class="detail-head"><div class="detail-label"><span class="eyebrow">Job details</span><span class="job-code">' +
    job.id + '</span>' + closing + '</div><div class="detail-heading">' + toolIcon(job.tool) + '<h2>' +
    job.title + '</h2></div><div class="detail-meta">' + stateLabel(job.state) + '<span>' + tools[job.tool].name +
    ' · ' + job.agent + '</span><span class="elapsed">' + job.elapsed + '</span></div></div><div class="detail-body">' +
    attention + result + '<h3>Recent activity</h3><ol class="timeline">' + timeline.map(([time, message]) =>
      '<li><time>' + time + '</time><p>' + message + '</p></li>').join('') +
    '</ol><details class="thread"><summary>Message thread</summary><p>' + thread + '</p></details>' + stop + '</div>';
}

function renderMachine() {
  const scenario = {
    studio: ['Studio Mac', 'Computer connected', '', 'Job activity and shared plan capacity.'],
    travel: ['Travel Mac', 'Computer offline', 'offline', 'Showing the last known activity from 13:42.'],
    empty: ['Computers', 'No computers paired', 'unpaired', 'Jobs appear when a paired computer connects.'],
  }[machine.value];
  find('workspace-heading').textContent = scenario[0];
  find('connection').textContent = scenario[1];
  find('connection').parentElement.className = 'connection ' + scenario[2];
  find('overview-copy').textContent = scenario[3];
  find('workspace').hidden = machine.value === 'empty';
  find('empty-workspace').hidden = machine.value !== 'empty';
  renderCapacity();
  renderLists();
  renderDetail();
}

function changeMachine() {
  filter = 'all';
  selected = currentJobs()[0]?.id;
  renderMachine();
}

machine.addEventListener('change', changeMachine);
find('show-demo').addEventListener('click', () => {
  machine.value = 'studio';
  changeMachine();
  machine.focus();
});
find('filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  filter = button.dataset.filter;
  if (filter === 'input') selected = currentJobs().find((job) => job.state === 'input')?.id;
  renderLists();
  renderDetail();
  find('announcement').textContent = find('active-empty').hidden ?
    find('active-list').children.length + ' active jobs shown.' : find('active-empty').textContent;
});
find('workspace').addEventListener('click', (event) => {
  const button = event.target.closest('[data-job]');
  if (!button) return;
  selected = button.dataset.job;
  opener = selected;
  renderLists();
  renderDetail();
  if (mobile.matches) detailDialog.showModal();
  else document.querySelector('[data-job="' + selected + '"]').focus({ preventScroll: true });
});
detailDialog.addEventListener('close', () => {
  document.querySelector('[data-job="' + opener + '"]')?.focus({ preventScroll: true });
});
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-close]')) detailDialog.close();
  if (!event.target.closest('[data-stop]:not(:disabled)')) return;
  confirmJob = currentJobs().find((job) => job.id === selected);
  find('stop-description').textContent = 'Stop “' + confirmJob.title + '” on ' + find('workspace-heading').textContent + '?';
  stopDialog.returnValue = '';
  stopDialog.showModal();
});
stopDialog.addEventListener('close', () => {
  if (stopDialog.returnValue !== 'stop' || !confirmJob) return;
  confirmJob.state = 'canceled';
  confirmJob.activity = 'Stopped by the owner.';
  confirmJob.time = '14:32';
  renderLists();
  renderDetail();
  find('announcement').textContent = confirmJob.title + ' stopped.';
  if (mobile.matches) find('mobile-detail').querySelector('[data-close]')?.focus();
  else document.querySelector('[data-job="' + selected + '"]')?.focus({ preventScroll: true });
});
mobile.addEventListener('change', () => {
  if (!mobile.matches && detailDialog.open) detailDialog.close();
  renderDetail();
});
applyTheme();
renderMachine();

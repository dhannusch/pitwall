export const appUri = 'ui://pitwall/job.html';

export const app = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
body{font:14px/1.5 system-ui;margin:20px;color:light-dark(#202633,#eee);color-scheme:light dark}
h2{font-size:18px;margin:8px 0}
p,ul{overflow-wrap:anywhere}
p:empty,ul:empty{display:none}
a{color:light-dark(#364fc0,#bbc4ff)}
ul{padding-left:18px}
#state,#notice{font-size:12px;opacity:.7}
</style>
</head>
<body>
<p id="state">Waiting for result</p>
<h2 id="title">Pitwall</h2>
<p id="summary"></p>
<ul id="files"></ul>
<p id="notice" role="status"></p>
<a id="link" target="_blank" rel="noopener noreferrer" hidden>Open job in Pitwall</a>
<script>
const element = id => document.getElementById(id);
const terminal = new Set(['completed', 'failed', 'canceled']);
const unavailable = 'Live updates are not available here. Open the job to follow it.';
const limitReached = 'Still running. Open the job for live updates.';
const send = message => parent.postMessage({jsonrpc: '2.0', ...message}, '*');
const text = value => typeof value === 'string' ? value : '';
const jobOf = data => data?.result?.result;
const pendingId = data => data?.status === 'pending' ? text(data.request_id) : '';

let allowToolPolling;
let live;
let pollTimer;
let deadlineTimer;
let inFlight;
let nextId = 2;

function render(data) {
  const job = jobOf(data);
  const state = text(job?.state);
  const elapsed = live ? Math.floor((Date.now() - live.started) / 1000) : 0;
  const label = state.replaceAll('-', ' ') || text(data?.status) || 'Result';
  element('state').textContent = label[0].toUpperCase() + label.slice(1)
    + (live && !terminal.has(state) ? ' · ' + Math.floor(elapsed / 60) + 'm ' + elapsed % 60 + 's elapsed' : '');
  element('title').textContent = text(job?.task) || 'Pitwall';
  const summary = text(job?.result?.summary);
  const activity = text(job?.activity?.line);
  element('summary').textContent = (terminal.has(state) ? summary || activity : activity || summary)
    || text(data?.result?.error?.message)
    || (Array.isArray(job?.jobs) ? job.jobs.length + ' jobs on this computer'
      : data?.status === 'pending' ? 'The request is still running.' : 'Request finished.');
  const files = element('files');
  files.replaceChildren();
  if (Array.isArray(job?.result?.files)) {
    for (const file of job.result.files) {
      const item = document.createElement('li');
      item.textContent = text(file);
      files.append(item);
    }
  }
  const link = element('link');
  link.hidden = true;
  link.removeAttribute('href');
  try {
    const url = new URL(text(data?.url));
    if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
      link.href = url.href;
      link.hidden = false;
    }
  } catch {}
}

function stop(notice = '') {
  clearTimeout(pollTimer);
  clearTimeout(deadlineTimer);
  live = undefined;
  element('notice').textContent = notice;
}

function schedule() {
  clearTimeout(pollTimer);
  if (!live) return;
  if (Date.now() >= live.deadline) return stop(limitReached);
  if (allowToolPolling === false) return stop(unavailable);
  if (!allowToolPolling || document.hidden || inFlight) return;
  pollTimer = setTimeout(poll, live.delay);
}

function poll() {
  if (!live || document.hidden || inFlight) return;
  if (Date.now() >= live.deadline) return stop(limitReached);
  render(live.snapshot);
  const id = nextId++;
  const params = live.requestId
    ? {name: 'pitwall_request_status', arguments: {request_id: live.requestId}}
    : {name: 'pitwall_status', arguments: {job: live.jobId}};
  const timeout = setTimeout(() => {
    inFlight = undefined;
    if (live) stop(unavailable);
  }, 20000);
  inFlight = {id, timeout, tracking: live};
  send({id, method: 'tools/call', params});
}

function update(message) {
  if (message.error || message.result?.isError) {
    if (message.error?.code === -32603 && !live.retried) {
      live.retried = true;
      schedule();
    } else {
      stop(unavailable);
    }
    return;
  }

  const data = message.result?.structuredContent;
  const job = jobOf(data);
  const requestId = pendingId(data);
  if (requestId) {
    live.requestId = requestId;
  } else {
    const jobId = text(job?.job_id);
    if (data?.status !== 'done' || !jobId || (live.jobId && jobId !== live.jobId) || !text(job?.state)) {
      return stop(unavailable);
    }
    live.jobId = jobId;
    live.requestId = '';
    live.snapshot = data;
  }
  live.retried = false;
  live.delay = Math.min(15000, Math.round(live.delay * 1.4));
  render(live.snapshot);
  if (terminal.has(job?.state)) stop();
  else schedule();
}

const initializeTimeout = setTimeout(() => {
  allowToolPolling = false;
  schedule();
}, 20000);

addEventListener('message', event => {
  if (event.source !== parent) return;
  const message = event.data;
  if (message?.jsonrpc !== '2.0') return;

  if (message.method === 'ui/notifications/tool-result') {
    stop();
    const data = message.params?.structuredContent;
    const job = jobOf(data);
    const jobId = text(job?.job_id);
    const requestId = pendingId(data);
    if (!message.params?.isError && (jobId || requestId) && !terminal.has(job?.state)) {
      const started = Date.now();
      live = {jobId, requestId, started, deadline: started + 3600000, delay: 3000, retried: false, snapshot: data};
      deadlineTimer = setTimeout(() => stop(limitReached), 3600000);
    }
    render(data);
    schedule();
    return;
  }

  if (message.method) return;
  if (message.id === 1) {
    clearTimeout(initializeTimeout);
    const capability = message.result?.hostCapabilities?.serverTools;
    allowToolPolling = !!message.result && capability !== false && capability !== null;
    if (message.result) send({method: 'ui/notifications/initialized'});
    schedule();
    return;
  }

  if (inFlight && message.id === inFlight.id) {
    const call = inFlight;
    clearTimeout(call.timeout);
    inFlight = undefined;
    if (live && call.tracking === live) update(message);
    else schedule();
  }
});

document.addEventListener('visibilitychange', schedule);
send({
  id: 1,
  method: 'ui/initialize',
  params: {appInfo: {name: 'Pitwall', version: '0.0.0'}, appCapabilities: {}, protocolVersion: '2026-01-26'},
});
</script>
</body>
</html>`;

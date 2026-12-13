export const appUri = 'ui://pitwall/job.html';

export const app = (origin: string) => String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
:root{color-scheme:light dark;background-color:light-dark(#fff,#171b24);color:light-dark(#202633,#eee)}
body{font:14px/1.5 system-ui;margin:20px}
h2{font-size:18px;margin:8px 0}
#title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
p,ul{overflow-wrap:anywhere}
p:empty,ul:empty{display:none}
a{color:light-dark(#364fc0,#bbc4ff)}
ul{padding-left:18px}
#summary{overflow-wrap:anywhere}
#summary p,#summary li{white-space:pre-wrap}
#summary pre{white-space:pre;overflow-x:auto;max-width:100%;box-sizing:border-box;padding:8px;border-radius:4px;background:light-dark(#0000000d,#ffffff14)}
#summary code{font-family:monospace}
#summary.collapsed{max-height:18em;overflow:clip}
#summary-toggle{font:inherit;color:inherit;background:light-dark(#eff1f5,#363e4e);border:1px solid light-dark(#737e90,#929eb2);border-radius:4px;margin:4px 0 8px}
#state,#notice{font-size:12px;color:light-dark(#525e70,#b8c2d1)}
</style>
</head>
<body>
<p id="state">Waiting for Pitwall…</p>
<h2 id="title">Pitwall</h2>
<div id="summary"></div>
<button id="summary-toggle" type="button" aria-controls="summary" hidden>Show more</button>
<ul id="files"></ul>
<p id="notice" role="status"></p>
<a id="link" hidden>Open job in Pitwall</a>
<script>
const element = id => document.getElementById(id);
const dashboardOrigin = ${JSON.stringify(new URL(origin).origin)};
const terminal = new Set(['completed', 'failed', 'canceled', 'idle']);
const stateDescriptions = new Map([
  ['submitted', 'Waiting for a worker…'],
  ['working', 'Working…'],
  ['idle', 'No recent session activity.'],
  ['input-required', 'Waiting for an answer…'],
  ['completed', 'No summary.'],
  ['failed', 'Job failed.'],
  ['canceled', 'Job canceled.'],
]);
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
let summaryJob;
let expanded = false;
let linkOpening;
let followNatively;
const linkRequests = new Map();
const linkTimeout = 1500;

const summaryBox = element('summary');
const summaryToggle = element('summary-toggle');

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme;
}

function updateSummaryToggle() {
  summaryBox.className = !summaryToggle.hidden && !expanded ? 'collapsed' : '';
  summaryToggle.textContent = expanded ? 'Show less' : 'Show more';
  summaryToggle.setAttribute('aria-expanded', String(expanded));
}

summaryToggle.addEventListener('click', () => {
  expanded = !expanded;
  updateSummaryToggle();
});

function jobLink(value) {
  try {
    const url = new URL(value);
    const secure = url.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (secure && url.origin === dashboardOrigin && url.pathname === '/job') return url.href;
  } catch {}
  return '';
}

function openFallback(anchor) {
  try {
    const opened = window.open(anchor.href, '_blank');
    if (opened) {
      opened.opener = null;
      return;
    }
  } catch {}
  followNatively = anchor;
  anchor.click();
}

function follow(event, anchor, allowed) {
  if (followNatively === anchor) {
    followNatively = undefined;
    return;
  }
  const url = allowed(anchor.href);
  if (!url) return event.preventDefault();
  if (!linkOpening) return;
  event.preventDefault();
  const id = nextId++;
  const timer = setTimeout(() => {
    if (linkRequests.delete(id)) openFallback(anchor);
  }, linkTimeout);
  linkRequests.set(id, {anchor, timer});
  send({id, method: 'ui/open-link', params: {url}});
}

function httpsLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
  } catch {}
  return '';
}

function makeLink(anchor, allowed) {
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.addEventListener('click', event => follow(event, anchor, allowed));
}

makeLink(element('link'), jobLink);

function appendText(container, tag, value) {
  const child = document.createElement(tag);
  child.textContent = value;
  container.append(child);
  return child;
}

function appendLink(container, label, destination) {
  const url = httpsLink(destination);
  if (!url) return container.append(label);
  const link = appendText(container, 'a', label);
  link.href = url;
  makeLink(link, httpsLink);
}

function appendInline(container, line) {
  const tokens = /(?<!\x60)\x60(?<code>[^\x60]+)\x60(?!\x60)|\[(?<label>[^\[\]]+)\]\((?<url>(?:[^\s()]|\([^\s()]*\))*)\)|(?<bold>\*\*|__)(?<strong>.+?)\k<bold>|<[^>]*>|(?<bare>\b[a-z][a-z\d+.-]*:\/\/[^\s<>"\x60]+)/gi;
  let end = 0;
  for (const match of line.matchAll(tokens)) {
    const {code, label, url, strong, bare} = match.groups;
    container.append(line.slice(end, match.index));
    if (code !== undefined) appendText(container, 'code', code);
    else if (label !== undefined) appendLink(container, label, url);
    else if (strong !== undefined) appendText(container, 'strong', strong);
    else if (bare !== undefined) appendLink(container, bare, bare);
    else container.append(match[0]);
    end = match.index + match[0].length;
  }
  container.append(line.slice(end));
}

function renderSummary(value, jobId) {
  if (jobId !== summaryJob) {
    summaryJob = jobId;
    expanded = false;
  }
  const lines = value.split(/\r\n?|\n/);
  summaryToggle.hidden = value.length <= 600 && lines.length <= 12;
  updateSummaryToggle();
  summaryBox.replaceChildren();

  let paragraph;
  let list;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^\s*(\x60{3,}|~{3,})[ \t]*[^\s\x60~]*\s*$/.exec(line)?.[1];
    const item = /^\s*([-*+]|\d+\.)[ \t]+(.*)$/.exec(line);
    if (fence || item || !line.trim()) paragraph = undefined;
    const listTag = item && (item[1].endsWith('.') ? 'ol' : 'ul');
    if (list?.localName !== listTag) list = undefined;

    if (fence) {
      const closing = new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$');
      const code = [];
      while (++index < lines.length && !closing.test(lines[index])) code.push(lines[index]);
      appendText(appendText(summaryBox, 'pre', ''), 'code', code.join('\n'));
    } else if (item) {
      list ??= appendText(summaryBox, listTag, '');
      appendInline(appendText(list, 'li', ''), item[2]);
    } else if (line.trim()) {
      if (paragraph) paragraph.append('\n');
      else paragraph = appendText(summaryBox, 'p', '');
      appendInline(paragraph, line);
    }
  }
}

// Newer daemons send a short title. For older ones, the task's lines stand in, clamped by CSS.
function renderTitle(given, task) {
  const title = element('title');
  title.replaceChildren();
  const lines = (given.trim() ? given : task).split(/\r\n?|\n/)
    .map(line => line.replace(/[ \t]*(?:\x60{3,}|~{3,})[\w.+#-]*[ \t]*/g, ' ').trim())
    .filter(Boolean);
  if (!lines.length) title.append('Pitwall');
  for (const [index, line] of lines.entries()) {
    if (index) title.append(' ');
    appendInline(title, line);
  }
  title.setAttribute('title', title.textContent);
}

function render(data, response) {
  const job = jobOf(data);
  const state = text(job?.state);
  const elapsed = live ? Math.floor((Date.now() - live.started) / 1000) : 0;
  const failed = response?.isError || data?.result?.ok === false;
  const errorContent = failed && Array.isArray(response?.content)
    ? response.content.find(item => item?.type === 'text') : undefined;
  const error = text(data?.result?.error?.message) || text(errorContent?.text);
  const jobs = Array.isArray(job?.jobs) ? job.jobs.length : undefined;
  const pending = data?.status === 'pending';
  const label = state.replaceAll('-', ' ') || (failed ? 'Request failed' : pending ? 'Pending'
    : jobs !== undefined ? 'Jobs' : 'Pitwall');
  element('state').textContent = label[0].toUpperCase() + label.slice(1)
    + (live && !terminal.has(state) ? ' · ' + Math.floor(elapsed / 60) + 'm ' + elapsed % 60 + 's elapsed' : '');
  renderTitle(text(job?.title), text(job?.task));
  const summary = text(job?.result?.summary);
  const activity = text(job?.activity?.line);
  const description = terminal.has(state) ? summary || activity || stateDescriptions.get(state)
    : state ? (state === 'submitted' ? '' : activity) || stateDescriptions.get(state) || 'Waiting for a job update…'
    : failed ? error || 'The Pitwall request failed.'
    : jobs !== undefined ? (jobs === 0 ? 'No jobs on this computer.' : jobs + (jobs === 1 ? ' job' : ' jobs') + ' on this computer.')
    : pending ? 'Waiting for the computer to respond…' : 'No job details available.';
  renderSummary(description, text(job?.job_id) || pendingId(data));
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
  const url = jobLink(text(data?.url));
  if (url) {
    link.href = url;
    link.hidden = false;
  }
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
    ? {name: 'pitwall_request_status', arguments: {request_id: live.requestId, agent: live.agent}}
    : {name: 'pitwall_status', arguments: {job: live.jobId, agent: live.agent}};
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
    live.agent = data.agent ?? job.requested_by;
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
  linkOpening = false;
  schedule();
}, 20000);

addEventListener('message', event => {
  if (event.source !== parent) return;
  const message = event.data;
  if (message?.jsonrpc !== '2.0') return;

  if (message.method === 'ui/notifications/host-context-changed') {
    applyTheme(message.params?.theme);
    return;
  }

  if (message.method === 'ui/notifications/tool-result') {
    stop();
    const data = message.params?.structuredContent;
    const job = jobOf(data);
    const jobId = text(job?.job_id);
    const requestId = pendingId(data);
    if (!message.params?.isError && (jobId || requestId) && !terminal.has(job?.state)) {
      const started = Date.now();
      live = {jobId, requestId, agent: data.agent ?? job?.requested_by, started, deadline: started + 3600000, delay: 3000, retried: false, snapshot: data};
      deadlineTimer = setTimeout(() => stop(limitReached), 3600000);
    }
    render(data, message.params);
    schedule();
    return;
  }

  if (message.method) return;
  if (message.id === 1) {
    clearTimeout(initializeTimeout);
    applyTheme(message.result?.hostContext?.theme);
    const capability = message.result?.hostCapabilities?.serverTools;
    allowToolPolling = !!message.result && capability !== false && capability !== null;
    const openLinks = message.result?.hostCapabilities?.openLinks;
    linkOpening = !!message.result && openLinks !== false && openLinks !== null;
    if (message.result) send({method: 'ui/notifications/initialized'});
    schedule();
    return;
  }

  const request = linkRequests.get(message.id);
  if (request) {
    linkRequests.delete(message.id);
    clearTimeout(request.timer);
    if (message.error || !message.result || message.result.isError) openFallback(request.anchor);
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

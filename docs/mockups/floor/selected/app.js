const tools = {
  claude: { name: "Claude Code", file: "claude-code" },
  codex: { name: "Codex", file: "codex" },
};

const jobs = [
  { id: "PW-184", tool: "claude", title: "Migrate CI to Node 22", agent: "Grok Bot", state: "input", elapsed: "18m 24s", activity: "Asked whether to update the Docker base image.", question: "Should I update the Docker base image in this change, or leave it for a separate rollout?", time: "10:41", history: [["10:38", "Confirmed tests pass on Node 22."], ["10:29", "Updated the CI runner matrix."], ["10:24", "Started by checking workflows and Dockerfiles."]] },
  { id: "PW-185", tool: "codex", title: "Fix webhook retry deduplication", agent: "Grok Bot", state: "working", elapsed: "14m 08s", activity: "Running the duplicate delivery regression test.", time: "10:40", history: [["10:35", "Added a replay fixture for duplicate deliveries."], ["10:28", "Traced the retry path to the delivery handler."]] },
  { id: "PW-186", tool: "claude", title: "Audit expired-session redirects", agent: "Release Bot", state: "working", elapsed: "11m 56s", activity: "Tracing the redirect after an expired session.", time: "10:40", history: [["10:34", "Mapped the sign-in routes."], ["10:30", "Started with the session middleware."]] },
  { id: "PW-187", tool: "codex", title: "Add missing import validation", agent: "Grok Bot", state: "working", elapsed: "9m 13s", activity: "Added coverage for missing CSV headers.", time: "10:39", history: [["10:34", "Reproduced the missing-header failure."]] },
  { id: "PW-188", tool: "claude", title: "Document local database setup", agent: "Release Bot", state: "working", elapsed: "6m 37s", activity: "Verifying setup steps against a fresh database.", time: "10:40", history: [["10:35", "Reviewed the migration and seed commands."]] },
  { id: "PW-189", tool: "codex", title: "Reduce test fixture duplication", agent: "Grok Bot", state: "working", elapsed: "3m 42s", activity: "Comparing fixtures across the invoice tests.", time: "10:41", history: [["10:38", "Located the repeated billing fixtures."]] },
  { id: "PW-182", tool: "codex", title: "Repair flaky queue timeout test", agent: "Release Bot", state: "completed", elapsed: "8m 31s", activity: "Replaced wall-clock timing with a fake clock. Tests pass.", time: "10:16", history: [["10:09", "Isolated the timer race."]] },
  { id: "PW-181", tool: "claude", title: "Review staging environment variables", agent: "Grok Bot", state: "completed", elapsed: "12m 08s", activity: "Documented two obsolete settings for removal.", time: "09:58", history: [["09:52", "Compared the staging setup with the deployment manifest."]] },
];

const stateLabels = {
  submitted: "Submitted",
  working: "Working",
  input: "Needs input",
  completed: "Completed",
  canceled: "Canceled",
  failed: "Failed",
};

const icons = {
  next: '<path d="m9 5 7 7-7 7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/>',
  moon: '<path d="M20.5 15.8A9 9 0 0 1 8.2 3.5 9 9 0 1 0 20.5 15.8Z"/>',
};

const activeStates = new Set(["submitted", "working", "input"]);
const byId = id => document.getElementById(id);
const phone = window.matchMedia("(max-width: 740px)");
let filter = "all";
let needsInput = false;
let selected = jobs[0].id;
let onPhoneDetail = false;
let computer = "online";
let theme = "light";

function icon(symbol, className = "") {
  return '<svg class="icon ' + className + '" viewBox="0 0 24 24" aria-hidden="true">' + icons[symbol] + "</svg>";
}

function badge(state) {
  return '<span class="badge ' + state + '"><span class="dot"></span>' + stateLabels[state] + "</span>";
}

function windowMarkup(label, reading, reset, percentage = null) {
  const meter = percentage === null ? "" : '<div class="meter" aria-hidden="true"><span style="width:' + percentage + '%"></span></div>';
  const availability = reading === "Available" ? ' class="available"' : "";
  return '<div class="window"><div class="window-line"><span>' + label + "</span><strong" + availability + ">" + reading + "</strong></div>" + meter + '<p class="reset">' + reset + "</p></div>";
}

function renderCapacity() {
  const available = computer === "online";
  const unknown = (label) => windowMarkup(label, "Unknown", "Reset unknown");
  byId("claude-windows").innerHTML = available
    ? windowMarkup("5-hour", "Available", "Resets today, 1:00 PM") + unknown("Weekly")
    : unknown("5-hour") + unknown("Weekly");
  byId("codex-windows").innerHTML = available
    ? windowMarkup("5-hour", "38% used", "Resets today, 12:30 PM", 38) + windowMarkup("Weekly", "64% used", "Resets Fri, 9:00 AM", 64)
    : unknown("5-hour") + unknown("Weekly");
}

function row(job) {
  const tool = tools[job.tool];
  return `<button type="button" class="job" data-job="${job.id}" aria-pressed="${job.id === selected}" aria-controls="inspector">
    <img class="job-icon" src="assets/${tool.file}.png" alt="${tool.name}">
    <span class="job-text"><span class="job-title">${job.title}</span><span class="meta">${job.agent} · ${job.activity}</span></span>
    <span class="job-state">${badge(job.state)}<span class="time">${job.elapsed}</span></span>
    ${icon("next", "chevron")}
  </button>`;
}

function timelineEvent(time, message) {
  return `<li><span class="dot"></span><span>${message}</span><time>${time}</time></li>`;
}

function renderInspector(job) {
  const inspector = byId("inspector");
  if (!job) {
    inspector.innerHTML = '<div class="inspector-head"><h2>Job details</h2></div><p class="empty-state">Select a job to see its activity and messages.</p>';
    return;
  }

  const question = job.state === "input" ? `<div class="question"><strong>Question for ${job.agent}</strong><p>${job.question}</p><small>Waiting for the hiring agent to reply.</small></div>` : "";
  const result = !activeStates.has(job.state) ? `<p class="latest"><strong>Result</strong><br>${job.activity}</p>` : "";
  const stop = activeStates.has(job.state) && computer === "online" ? '<button type="button" class="danger" id="stop-job">Stop job</button>' : "";
  const thread = job.question ? `<p><strong>${tools[job.tool].name} to ${job.agent}</strong><br>${job.question}</p>` : '<p>No worker messages yet.</p>';

  inspector.innerHTML = `
    <div class="inspector-head">
      <button type="button" class="back" id="back">${icon("next")} Jobs</button>
      <h2>Job details</h2>
      <span class="job-id">${job.id}</span>
    </div>
    <div class="detail-body">
      ${badge(job.state)}
      <h3>${job.title}</h3>
      <p class="detail-meta"><span>${tools[job.tool].name}</span><span>Hired by ${job.agent}</span><span>${job.elapsed} elapsed</span></p>
      ${question}${result}
      <div class="timeline-heading"><h4>Activity</h4><span>Local time</span></div>
      <ol class="timeline">${timelineEvent(job.time, job.activity)}${job.history.map(([time, message]) => timelineEvent(time, message)).join("")}</ol>
      <details class="thread"><summary>Worker messages</summary>${thread}</details>
    </div>
    <div class="detail-footer"><small>Full transcript stays on ${computer === "offline" ? "Travel laptop" : "Studio Mac"}.</small>${stop}</div>`;
}

function render() {
  const available = computer === "online";
  const offline = computer === "offline";
  const connection = byId("connection");
  connection.classList.toggle("offline", !available);
  connection.innerHTML = available ? '<span class="dot"></span><strong>Connected</strong><span>·</span><span>Studio Mac</span>'
    : offline ? '<span class="dot"></span><strong>Offline</strong><span>·</span><span>Last seen 09:14</span>'
    : '<span class="dot"></span><strong>No computer paired</strong>';

  const notice = byId("notice");
  notice.hidden = available;
  notice.textContent = offline ? "Travel laptop is offline. Live jobs and plan readings will return when it reconnects."
    : "Pair a computer running the Pitwall daemon to start monitoring jobs.";

  renderCapacity();
  const active = available ? jobs.filter(job => activeStates.has(job.state)) : [];
  const matchingTool = job => filter === "all" || job.tool === filter;
  const visible = active.filter(job => matchingTool(job) && (!needsInput || job.state === "input"));
  const recent = available ? jobs.filter(job => !activeStates.has(job.state) && matchingTool(job)) : [];
  const attentionCount = active.filter(job => matchingTool(job) && job.state === "input").length;
  if (![...visible, ...recent].some(job => job.id === selected)) selected = visible[0]?.id ?? recent[0]?.id ?? null;

  byId("active-count").textContent = visible.length;
  const attention = byId("attention");
  attention.textContent = attentionCount + " need" + (attentionCount === 1 ? "s" : "") + " input";
  attention.hidden = !available;
  attention.setAttribute("aria-pressed", needsInput);
  byId("filters").hidden = !available;
  for (const button of byId("filters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.filter === filter);
  }

  const empty = message => '<p class="empty-state">' + message + "</p>";
  const noActive = available ? "No active jobs match these filters." : offline ? "Live jobs unavailable." : "Jobs appear here after you pair a computer.";
  byId("active").innerHTML = visible.map(row).join("") || empty(noActive);
  byId("recent").innerHTML = recent.map(row).join("") || empty("No results available for this view.");
  byId("workspace").classList.toggle("show-detail", onPhoneDetail && Boolean(selected));
  renderInspector(jobs.find(job => job.id === selected));
}

function setTheme(next) {
  theme = next;
  document.documentElement.dataset.theme = theme;
  const button = byId("theme");
  const dark = theme === "dark";
  button.innerHTML = icon(dark ? "sun" : "moon");
  button.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
}

byId("theme").addEventListener("click", () => {
  setTheme(theme === "dark" ? "light" : "dark");
  try { localStorage.setItem("pitwall-e-theme", theme); } catch {}
});
byId("computer").addEventListener("change", event => {
  computer = event.target.value;
  filter = "all";
  needsInput = false;
  onPhoneDetail = false;
  selected = null;
  render();
});
byId("filters").addEventListener("click", event => {
  const button = event.target.closest("[data-filter]");
  if (!button) return;
  filter = button.dataset.filter;
  render();
});
byId("attention").addEventListener("click", () => {
  needsInput = !needsInput;
  render();
});

byId("workspace").addEventListener("click", event => {
  const rowButton = event.target.closest("[data-job]");
  if (rowButton) {
    selected = rowButton.dataset.job;
    onPhoneDetail = phone.matches;
    render();
    if (phone.matches) {
      byId("inspector").focus();
    } else {
      byId("workspace").querySelector('[data-job="' + selected + '"]').focus({ preventScroll: true });
    }
  }
  if (event.target.closest("#back")) {
    onPhoneDetail = false;
    byId("workspace").classList.remove("show-detail");
    byId("workspace").querySelector('[data-job="' + selected + '"]')?.focus();
  }
  if (event.target.closest("#stop-job")) {
    const job = jobs.find(entry => entry.id === selected);
    byId("stop-message").textContent = "Stop “" + job.title + "” on Studio Mac?";
    byId("stop-dialog").returnValue = "";
    byId("stop-dialog").showModal();
  }
});

byId("stop-dialog").addEventListener("close", event => {
  if (event.target.returnValue !== "stop") return;
  const job = jobs.find(entry => entry.id === selected);
  job.history.unshift([job.time, job.activity]);
  job.state = "canceled";
  job.activity = "Stopped by the owner from the dashboard.";
  job.time = "10:42";
  render();
  byId("inspector").focus();
  byId("announcement").textContent = job.title + " stopped.";
});

try {
  const savedTheme = localStorage.getItem("pitwall-e-theme");
  if (savedTheme === "dark") theme = savedTheme;
} catch {}
setTheme(theme);
render();

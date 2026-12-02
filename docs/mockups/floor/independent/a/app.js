const toolNames = { "claude-code": "Claude Code", codex: "Codex" };
const states = {
  submitted: "Submitted",
  working: "Working",
  "input-required": "Input required",
  completed: "Completed",
  canceled: "Canceled",
  failed: "Failed",
};
const machines = {
  online: { title: "Studio Mac", connection: "Connected" },
  offline: { title: "Travel MacBook", connection: "Disconnected", note: "Last seen at 10:12 AM. New activity will appear when this computer reconnects." },
  empty: { title: "No paired computers", connection: "Pairing needed", note: "Pair a computer with Pitwall to see its jobs and plan capacity here." },
};

const jobs = [
  {
    id: "PW-106", tool: "claude-code", requester: "Grok Bot", title: "Fix duplicate invoice emails",
    state: "input-required", elapsed: "18m 42s", activity: "Asked which retry policy to preserve", start: "10:23", update: "10:42",
    summary: "Found a second send when a webhook retries after the email provider accepts the first request.",
    question: "Should retries be deduplicated by invoice ID or delivery attempt?",
  },
  {
    id: "PW-105", tool: "codex", requester: "Grok Bot", title: "Add export pagination",
    state: "working", elapsed: "13m 08s", activity: "Testing cursor boundaries on large exports", start: "10:29", update: "10:41",
    summary: "Added cursor handling to the export endpoint and seeded a multi-page fixture.",
  },
  {
    id: "PW-104", tool: "claude-code", requester: "Release Agent", title: "Trace intermittent CI failures",
    state: "working", elapsed: "11m 26s", activity: "Comparing logs from the last three runs", start: "10:31", update: "10:40",
    summary: "The failures share a cache key across two test runners. Comparing the restore paths.",
  },
  {
    id: "PW-103", tool: "codex", requester: "Grok Bot", title: "Update the settings route tests",
    state: "working", elapsed: "8m 09s", activity: "Running the settings test suite", start: "10:34", update: "10:41",
    summary: "Added coverage for session expiry and preserved the existing permission checks.",
  },
  {
    id: "PW-102", tool: "claude-code", requester: "Grok Bot", title: "Review the cache invalidation change",
    state: "working", elapsed: "6m 14s", activity: "Checking how writes clear cached reads", start: "10:36", update: "10:41",
    summary: "Mapped three write paths that can change the cached customer summary.",
  },
  {
    id: "PW-101", tool: "codex", requester: "Release Agent", title: "Generate the release notes",
    state: "working", elapsed: "3m 57s", activity: "Grouping merged changes by area", start: "10:38", update: "10:42",
    summary: "Collected changes since the previous tag and identified two fixes worth highlighting.",
  },
  {
    id: "PW-100", tool: "codex", requester: "Release Agent", title: "Audit staging configuration",
    state: "completed", elapsed: "9m 31s", activity: "Flagged two obsolete feature flags", start: "10:16", update: "10:26",
    summary: "Compared staging configuration against the current schema. Flagged two obsolete feature flags for removal and left the configuration intact.",
  },
  {
    id: "PW-099", tool: "claude-code", requester: "Grok Bot", title: "Document API authentication",
    state: "completed", elapsed: "12m 04s", activity: "Added token setup and expiry examples", start: "10:05", update: "10:17",
    summary: "Updated the authentication guide with token setup, expiry and renewal examples. Verified the snippets against the local API.",
  },
];

const byId = (id) => document.getElementById(id);
const icon = (name, extra = "") => `<svg class="icon ${extra}" aria-hidden="true"><use href="#${name}"/></svg>`;
const toolIcon = (tool, label = "") => `<img class="tool-icon" src="assets/${tool}.png" alt="${label}">`;
const stateLabel = (state) => `<span class="state" data-state="${state}">${states[state]}</span>`;
const empty = (title, body) => `<div class="empty"><strong>${title}</strong><p>${body}</p></div>`;
const isActive = (job) => ["submitted", "working", "input-required"].includes(job.state);
const compact = matchMedia("(max-width: 790px)");
const machineSelect = byId("machine");
const detailDialog = byId("mobile-detail");
const confirmDialog = byId("confirm");
const appearance = byId("theme");
let filter = "all";
let selected = jobs[0].id;
let stopTarget = null;
let theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
try { theme = localStorage.getItem("pitwall-design-a-theme") || theme; } catch {}

function updateTheme() {
  document.documentElement.dataset.theme = theme;
  appearance.setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
  appearance.title = appearance.getAttribute("aria-label");
  appearance.innerHTML = icon(theme === "dark" ? "sun" : "moon");
}

function row(job) {
  return `<button type="button" class="job ${job.state === "input-required" ? "blocked" : ""}" data-job="${job.id}" aria-current="${selected === job.id}">
      ${toolIcon(job.tool, toolNames[job.tool])}
      <span>
        <span class="job-title">${job.title}</span>
        <span class="job-sub"><span class="job-requester">${job.requester}</span> · ${job.activity}</span>
      </span>
      <span class="job-meta">${stateLabel(job.state)}<span class="job-time" aria-label="Elapsed ${job.elapsed}">${job.elapsed} elapsed</span></span>
      ${icon("chevron", "job-chevron")}
    </button>`;
}

function detail(job, mobile) {
  if (!job) return empty("No job selected", "Select an available job to inspect its activity.");
  const question = job.state === "input-required" ? `<div class="callout">
    <strong>${icon("question")} Waiting for ${job.requester}</strong><p>${job.question}</p>
  </div>` : "";
  const result = job.state === "completed" ? `<div class="callout result">
    <strong>${icon("check")} Result</strong><p>${job.summary}</p>
  </div>` : "";
  const close = mobile ? `<button type="button" class="icon-button" data-close aria-label="Close job details" autofocus>${icon("close")}</button>` : "";
  const stop = isActive(job) ? `<button type="button" class="button stop" data-stop="${job.id}">${icon("stop")} Stop job</button>` : "";
  const entryLabel = job.state === "canceled" ? "Pitwall" : toolNames[job.tool];
  return `<div class="inspector-inner">
    <div class="inspector-label">
      <span class="detail-tool">${toolIcon(job.tool)} ${toolNames[job.tool]} <span aria-hidden="true">·</span> ${job.id}</span>
      ${close}
    </div>
    <h2 class="detail-title">${job.title}</h2>
    <div class="detail-meta">${stateLabel(job.state)} <span>Hired by <b>${job.requester}</b></span><span>${job.elapsed} elapsed</span></div>
    ${question}${result}
    <h3 class="thread-title">Job thread</h3>
    <ol class="thread">
      <li><time>${job.update}</time><div><b>${entryLabel}</b><p>${job.state === "working" ? job.summary : job.activity}</p></div></li>
      <li><time>${job.start}</time><div><b>${job.requester}</b><p>Requested this job.</p></div></li>
    </ol>
  </div>
  <div class="detail-actions">
    <details class="transcript">
      <summary>Inspect transcript</summary>
      <p>Transcript streamed from Studio Mac in this demo.</p>
      <pre>[${job.start}] Task accepted
[${job.update}] ${job.summary}${job.question ? "\n" + job.question : ""}</pre>
    </details>
    ${stop}
  </div>`;
}

function windowReading(period, status, reset, percentage = null) {
  const measurement = percentage === null ? "" : `<meter min="0" max="100" value="${percentage}" aria-label="${period} utilization">${percentage}%</meter>`;
  const resetTime = reset ? `<dt>Resets</dt><dd class="reset">${reset}</dd>` : "";
  return `<div class="window"><dt>${period}</dt><dd class="${status === "Available" ? "available" : ""}">${status}</dd>${measurement}${resetTime}</div>`;
}

function renderCapacity(machine) {
  const isOnline = machine === "online";
  const readings = {
    "claude-code": [
      windowReading("5-hour window", isOnline ? "Available" : "Unknown", isOnline ? "Today, 12:20 PM" : ""),
      windowReading("Weekly window", isOnline ? "Available" : "Unknown", isOnline ? "Mon, 8:00 AM" : ""),
    ],
    codex: [
      windowReading("5-hour window", isOnline ? "62% used" : "Unknown", isOnline ? "Today, 1:15 PM" : "", isOnline ? 62 : null),
      windowReading("Weekly window", isOnline ? "38% used" : "Unknown", isOnline ? "Sun, 9:00 AM" : "", isOnline ? 38 : null),
    ],
  };
  byId("capacity").innerHTML = Object.entries(readings).map(([tool, windows]) => `<article class="plan">
    <h3>${toolIcon(tool)}${toolNames[tool]}</h3>
    <dl class="windows">${windows.join("")}</dl>
  </article>`).join("");
}

function renderDetails(job) {
  byId("inspector").innerHTML = detail(job, false);
  byId("mobile-inspector").innerHTML = detail(job, true);
}

function render() {
  const machineKey = machineSelect.value;
  const machine = machines[machineKey];
  const online = machineKey === "online";
  const machineJobs = online ? jobs : [];
  const active = machineJobs.filter(isActive);
  const working = active.filter((job) => job.state === "working").length;
  const waiting = active.filter((job) => job.state === "input-required").length;
  byId("machine-title").textContent = machine.title;
  byId("connection").textContent = machine.connection;
  byId("connection").dataset.state = machineKey;
  byId("stats").innerHTML = online ? `
    <div class="metric"><strong>${active.length}</strong><span>Active jobs</span></div>
    <div class="metric"><strong>${working}</strong><span>Working</span></div>
    <div class="metric attention"><strong>${waiting}</strong><span>Input required</span></div>
  ` : `<p class="metrics-note">${machine.note}</p>`;
  const visible = machineJobs.filter((job) => filter === "all" || filter === job.tool);
  if (!visible.some((job) => job.id === selected)) selected = visible[0]?.id ?? null;
  const activeRows = visible.filter(isActive).map(row).join("");
  const historyRows = visible.filter((job) => !isActive(job)).map(row).join("");
  const activeEmpty = {
    online: empty("No active jobs", "New matching jobs will appear here."),
    offline: empty("This computer is offline", "Job activity will resume when Travel MacBook reconnects."),
    empty: empty("Waiting for a computer", "Use the Pitwall daemon to pair a computer with this dashboard."),
  };
  byId("filters").hidden = !online;
  for (const button of byId("filters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  }
  byId("jobs").innerHTML = activeRows || activeEmpty[machineKey];
  byId("history-section").hidden = !historyRows;
  byId("history").innerHTML = historyRows;
  byId("inspector").hidden = !online;
  renderDetails(visible.find((job) => job.id === selected));
  renderCapacity(machineKey);
}

function focusSelected() {
  if (selected) document.querySelector(`[data-job="${selected}"]`)?.focus({ preventScroll: true });
}

machineSelect.addEventListener("change", () => {
  filter = "all";
  render();
});

appearance.addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  try { localStorage.setItem("pitwall-design-a-theme", theme); } catch {}
  updateTheme();
});

compact.addEventListener("change", () => {
  if (!compact.matches && detailDialog.open) detailDialog.close();
});

document.addEventListener("click", (event) => {
  const action = event.target.closest("button[data-filter], button[data-job], button[data-stop], button[data-close]");
  if (!action) return;
  if (action.dataset.filter) {
    filter = action.dataset.filter;
    render();
  }
  if (action.dataset.job) {
    selected = action.dataset.job;
    render();
    if (compact.matches) detailDialog.showModal();
    else focusSelected();
    byId("announcement").textContent = `Selected job: ${jobs.find((job) => job.id === selected).title}.`;
  }
  if (action.hasAttribute("data-close")) detailDialog.close();
  if (action.dataset.stop) {
    stopTarget = jobs.find((job) => job.id === action.dataset.stop);
    confirmDialog.returnValue = "";
    byId("confirm-copy").textContent = `“${stopTarget.title}” will move to Recently finished as canceled.`;
    confirmDialog.showModal();
  }
});

detailDialog.addEventListener("close", focusSelected);
detailDialog.addEventListener("click", (event) => {
  if (event.target === detailDialog) detailDialog.close();
});

confirmDialog.addEventListener("close", () => {
  if (confirmDialog.returnValue !== "stop" || !stopTarget) return;
  stopTarget.state = "canceled";
  stopTarget.activity = "Stopped by the dashboard owner";
  stopTarget.update = "10:42";
  const jobTitle = stopTarget.title;
  stopTarget = null;
  render();
  if (detailDialog.open) byId("mobile-inspector").querySelector("[data-close]").focus();
  else focusSelected();
  byId("announcement").textContent = `Canceled ${jobTitle}.`;
});

updateTheme();
render();

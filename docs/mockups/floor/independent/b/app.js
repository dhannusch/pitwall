const tools = {
  claude: {name: "Claude Code", icon: "claude-code.png"},
  codex: {name: "Codex", icon: "codex.png"},
};

const states = {
  submitted: "Submitted",
  working: "Working",
  "input-required": "Needs input",
  completed: "Completed",
  canceled: "Canceled",
  failed: "Failed",
};

const jobs = [
  {
    id: "pw-248", tool: "claude", agent: "Grok Bot", state: "input-required", elapsed: "12m",
    title: "Backfill invoice metadata",
    activity: "Asked whether voided invoices should be included.",
    request: "Prepare a backfill for invoices missing a source identifier.",
    question: "Should I include voided invoices in the backfill, or leave them as they are?",
  },
  {
    id: "pw-247", tool: "codex", agent: "Release Bot", state: "working", elapsed: "18m",
    title: "Fix duplicate webhook delivery",
    activity: "Running the retry and idempotency tests.",
    request: "Find why a retried webhook can be delivered twice and fix it.",
  },
  {
    id: "pw-246", tool: "claude", agent: "Grok Bot", state: "working", elapsed: "24m",
    title: "Audit session expiry paths",
    activity: "Tracing refresh tokens through the sign-in flow.",
    request: "Review how expired sessions are handled on web and mobile.",
  },
  {
    id: "pw-245", tool: "codex", agent: "Grok Bot", state: "working", elapsed: "31m",
    title: "Rebuild search fixtures",
    activity: "Regenerating fixtures for accented names.",
    request: "Update the search fixtures to cover names with diacritics.",
  },
  {
    id: "pw-244", tool: "claude", agent: "Docs Bot", state: "working", elapsed: "36m",
    title: "Update the local setup guide",
    activity: "Checking the setup steps from a clean checkout.",
    request: "Revise the setup guide for new contributors and verify the commands.",
  },
  {
    id: "pw-243", tool: "codex", agent: "Release Bot", state: "working", elapsed: "42m",
    title: "Validate the release build",
    activity: "Checking generated artifacts against the manifest.",
    request: "Verify that every artifact in the release manifest is present in the build.",
  },
  {
    id: "pw-242", tool: "codex", agent: "Grok Bot", state: "completed", elapsed: "9m",
    title: "Repair the alert dismiss button",
    activity: "Fixed keyboard dismissal and verified focus return.",
    request: "Make the alert dismissible by keyboard and preserve the previous focus target.",
  },
  {
    id: "pw-241", tool: "claude", agent: "Docs Bot", state: "completed", elapsed: "16m",
    title: "Review the API migration notes",
    activity: "Flagged two outdated examples and revised both.",
    request: "Check the migration guide against the new request format.",
  },
];

const glyphs = {
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

const get = (id) => document.getElementById(id);
const machine = get("computer");
const picker = get("tool");
const dialog = get("inspection");
let stateFilter = "all";
let openerId;
let theme = localStorage.getItem("pitwall-b-theme") === "dark" ? "dark" : "light";
const isActive = (job) => ["submitted", "working", "input-required"].includes(job.state);
const glyph = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const vendor = (key) => `<img class="vendor-icon" alt="" src="assets/${tools[key].icon}">${tools[key].name}`;
const status = (state) => `<span class="status ${state}"><span class="dot" aria-hidden="true"></span>${states[state]}</span>`;

function setTheme() {
  document.documentElement.dataset.theme = theme;
  const button = get("theme");
  button.innerHTML = glyph(theme === "light" ? "moon" : "sun");
  button.setAttribute("aria-label", `Switch to ${theme === "light" ? "dark" : "light"} theme`);
}

function jobRow(job) {
  return `<button class="job-row" type="button" data-job="${job.id}" data-state="${job.state}" aria-haspopup="dialog">
    <span class="row-task"><span class="row-title">${job.title}</span><span class="row-activity">${job.activity}</span></span>
    <span class="row-provider"><span class="row-tool">${vendor(job.tool)}</span><span class="row-agent"><span class="visually-hidden">Hired by </span>${job.agent}</span></span>
    <span class="row-state">${status(job.state)}</span><span class="elapsed"><span class="visually-hidden">Elapsed </span>${job.elapsed}</span>
  </button>`;
}

function renderSummary(active) {
  const options = [
    ["all", active.length, "Active jobs"],
    ["working", active.filter((job) => job.state === "working").length, "Working"],
    ["input-required", active.filter((job) => job.state === "input-required").length, "Needs input"],
  ];
  get("summary").innerHTML = options.map(([value, count, label]) => `
    <button class="metric ${value === "input-required" && count ? "metric-attention" : ""}" type="button"
      data-filter="${value}" aria-pressed="${value === stateFilter}" aria-controls="queue">
      <span class="metric-number">${count}</span><span class="metric-label">${label}</span>
    </button>`).join("");
}

function render() {
  const computer = machine.value;
  const online = computer === "online";
  const summary = {
    online: "Studio Mac connected",
    offline: "Lab Mac disconnected",
    empty: "No computers paired",
  };
  get("connection").dataset.connection = computer;
  get("connection").innerHTML = `<span class="dot" aria-hidden="true"></span>${summary[computer]}`;
  get("desk").hidden = !online;
  get("summary").hidden = !online;
  get("unavailable").hidden = online;
  if (!online) {
    get("unavailable-title").textContent = computer === "offline" ? "Lab Mac is offline" : "No paired computers";
    get("unavailable-body").textContent = computer === "offline"
      ? "Job updates and plan readings will resume when Lab Mac reconnects."
      : "Pair a computer running Pitwall to see its jobs and plan readings here.";
    return;
  }

  const selected = jobs.filter((job) => picker.value === "all" || job.tool === picker.value);
  const active = selected.filter(isActive);
  const visible = active.filter((job) => stateFilter === "all" || stateFilter === job.state);
  const history = selected.filter((job) => !isActive(job));
  renderSummary(active);
  get("queue").innerHTML = visible.map(jobRow).join("") || '<p class="zero">No active jobs match these filters.</p>';
  get("history").innerHTML = history.map(jobRow).join("") || '<p class="zero">No finished jobs for this tool.</p>';
  get("filter-status").textContent = `${visible.length} ${visible.length === 1 ? "job" : "jobs"} in the queue.`;
}

function usageWindow(label, value, reset, percent, available = false) {
  const meter = percent === undefined ? "" : `<div class="meter" aria-hidden="true"><span style="--used:${percent}%"></span></div>`;
  return `<div class="window">
    <div class="window-top"><span>${label}</span><span class="${available ? "window-ok" : ""}">${value}</span></div>
    ${meter}<p class="reset">${reset}</p>
  </div>`;
}

get("usage").innerHTML = `
  <section class="plan"><h3>${vendor("claude")}</h3>
    ${usageWindow("5-hour window", "Available", "Resets today at 4:10 PM", undefined, true)}
    ${usageWindow("Weekly window", "Unknown", "Reset time unavailable")}
  </section>
  <section class="plan"><h3>${vendor("codex")}</h3>
    ${usageWindow("5-hour window", "64% used", "Resets today at 4:30 PM", 64)}
    ${usageWindow("Weekly window", "27% used", "Resets Fri at 9:00 AM", 27)}
  </section>`;

function inspect(job) {
  get("inspection-body").innerHTML = `
    ${status(job.state)}
    <h2 id="inspection-title">${job.title}</h2>
    <dl class="detail-facts">
      <div><dt>Tool</dt><dd>${vendor(job.tool)}</dd></div>
      <div><dt>Hired by</dt><dd>${job.agent}</dd></div>
      <div><dt>Elapsed</dt><dd>${job.elapsed}</dd></div>
      <div><dt>Job ID</dt><dd>${job.id}</dd></div>
    </dl>
    <section class="detail-thread">
      <h3>Job thread</h3>
      <div class="thread-entry"><b>${job.agent} · Request</b><p>${job.request}</p></div>
      <div class="thread-entry ${job.question ? "question" : ""}"><b>${tools[job.tool].name} · ${job.question ? "Question" : job.state === "completed" ? "Result" : "Latest activity"}</b><p>${job.question || job.activity}</p></div>
    </section>
    <p class="detail-note">${job.state === "input-required" ? `Waiting for ${job.agent} to answer. ` : ""}The full transcript stays on Studio Mac.</p>
    ${isActive(job) ? `<button id="stop" class="control stop" type="button" aria-expanded="false" aria-controls="stop-confirmation">Stop job</button>
      <div id="stop-confirmation" class="stop-confirmation" hidden>
        <p>Stop this job on Studio Mac? This changes the sample data for this visit.</p>
        <button id="confirm-stop" class="control stop" type="button">Confirm stop</button>
        <button id="keep-running" class="control" type="button">Keep running</button>
      </div>` : ""}`;

  if (isActive(job)) {
    get("stop").addEventListener("click", () => {
      get("stop").setAttribute("aria-expanded", "true");
      get("stop-confirmation").hidden = false;
      get("confirm-stop").focus();
    });
    get("keep-running").addEventListener("click", () => {
      get("stop-confirmation").hidden = true;
      get("stop").setAttribute("aria-expanded", "false");
      get("stop").focus();
    });
    get("confirm-stop").addEventListener("click", () => {
      job.state = "canceled";
      job.activity = "Stopped from the dashboard.";
      delete job.question;
      render();
      inspect(job);
      get("close").focus();
    });
  }
}

get("theme").addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  localStorage.setItem("pitwall-b-theme", theme);
  setTheme();
});
machine.addEventListener("change", () => {
  stateFilter = "all";
  picker.value = "all";
  render();
});
get("return").addEventListener("click", () => {
  machine.value = "online";
  machine.dispatchEvent(new Event("change"));
  machine.focus();
});
picker.addEventListener("change", render);
get("summary").addEventListener("click", (event) => {
  const next = event.target.closest("[data-filter]");
  if (!next) return;
  stateFilter = next.dataset.filter;
  render();
  get("summary").querySelector(`[data-filter="${stateFilter}"]`).focus();
});
get("desk").addEventListener("click", (event) => {
  const row = event.target.closest("[data-job]");
  if (!row) return;
  openerId = row.dataset.job;
  inspect(jobs.find((job) => job.id === openerId));
  dialog.showModal();
  get("close").focus();
});
get("close").innerHTML = glyph("close");
get("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) dialog.close();
});
dialog.addEventListener("close", () => {
  const row = document.querySelector(`[data-job="${openerId}"]`);
  (row || picker).focus();
});
setTheme();
render();

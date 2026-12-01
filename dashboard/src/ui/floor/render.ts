import { meters, workerName } from "../meters/index.ts";
import { esc, short } from "./html.ts";
import { logos } from "./logos.ts";
import { active, states, type FloorState } from "./model.ts";

type Job = FloorState["jobs"][number];
type Worker = FloorState["workers"][number];
const signal = (state: FloorState, job: Job) => state.activity.find(a => a.daemon === job.daemon && a.job === job.id);
const name = (state: FloorState, id: string) => state.daemons.find(d => d.id === id)?.name ?? "Computer";

function elapsed(start: Date, end: number): string {
  const seconds = Math.max(0, Math.floor((end - start.getTime()) / 1000));
  return seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}

function jobBody(state: FloorState, job: Job, now: number, connected: boolean): string {
  const activity = signal(state, job);
  const current = states[job.state];
  const line = !active(job) ? job.result?.summary || current.line : activity?.line || current.line;
  const end = active(job) && connected ? now : activity?.lastAt.getTime() ?? now;
  return `<section class="job" data-job="${esc(job.id)}" data-state="${job.state}">
    <div class="job-top"><span class="status ${active(job) ? "working" : ""}"><i></i>${current.label}</span>
      ${job.untracked ? '<span class="secondary">Outside Pitwall</span>' : ""}</div>
    <h3 class="task">${esc(short(job.task, 180))}</h3>
    <p class="worker-meta">Asked by ${esc(job.requestedBy)} <span>·</span> <span title="${esc(job.dir)}">${esc(short(job.dir.split("/").filter(Boolean).at(-1) || job.dir, 48))}</span></p>
    <div class="current-step"><p class="step-label">${active(job) ? "LATEST ACTIVITY" : "RESULT"}</p><p>${esc(short(line, 280))}</p></div>
    <div class="worker-foot"><span class="clock-label">${active(job) ? connected ? "Since first activity" : "Last observed span" : "Activity span"}</span>
      <b class="elapsed">${activity ? elapsed(activity.firstAt, end) : "No activity yet"}</b></div></section>`;
}

function workerCard(state: FloorState, worker: Worker, now: number): string {
  const daemon = state.daemons.find(d => d.id === worker.daemon);
  const jobs = state.jobs.filter(j => j.daemon === worker.daemon && j.worker === worker.id);
  const running = jobs.filter(active);
  const latest = [...jobs].sort((a, b) => (signal(state, b)?.lastAt.getTime() ?? 0) - (signal(state, a)?.lastAt.getTime() ?? 0))[0];
  const shown = running.length ? running : latest ? [latest] : [];
  return `<article class="worker" aria-label="${workerName(worker)} on ${esc(daemon?.name ?? "Computer")}">
    <header class="worker-head"><img class="worker-symbol" src="${logos[worker.tool]}" width="38" height="38" alt="" aria-hidden="true">
      <div class="worker-name"><h2>${workerName(worker)}</h2><span>${worker.plan === "unknown" ? "" : `${esc(worker.plan)} · `}${esc(daemon?.name ?? "Computer")}</span><span class="job-count">${running.length} active ${running.length === 1 ? "job" : "jobs"}</span></div></header>
    ${!daemon?.connected ? '<p class="warning">Computer offline. Showing last known activity.</p>' : ""}
    ${worker.login === "ok" ? "" : `<p class="warning">${worker.login === "missing" ? "Sign-in needed" : "Login expired"}. Sign in on the worker’s computer.</p>`}
    ${shown.map(j => jobBody(state, j, now, daemon?.connected ?? false)).join("") || '<div class="idle"><h3>Ready for work</h3><p>No jobs yet.</p></div>'}
    </article>`;
}

/** All model text is escaped before it reaches either the initial page or a live refresh. */
export function renderFloor(state: FloorState, now = Date.now()): string {
  const running = state.jobs.filter(active);
  const waiting = running.filter(j => j.state === "input-required");
  const connected = state.daemons.filter(d => d.connected).length;
  const latest = [...state.jobs].sort((a, b) => (signal(state, b)?.lastAt.getTime() ?? 0) - (signal(state, a)?.lastAt.getTime() ?? 0));
  const recent = latest.filter(j => !active(j)).slice(0, 6);
  const activity = [...state.activity].filter(a => state.jobs.some(j => j.daemon === a.daemon && j.id === a.job))
    .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime()).slice(0, 6);
  return `<div class="intro"><div><p class="eyebrow">YOUR WORKERS</p><h1>The floor<span class="title-point">.</span></h1>
    <p class="intro-caption">${state.daemons.length ? `${connected} of ${state.daemons.length} computers connected` : "Pair a computer to see your workers."}</p></div>
    <div class="floor-summary"><span><strong>${running.length}</strong> active</span><span class="${waiting.length ? "attention" : ""}"><strong>${waiting.length}</strong> need input</span></div></div>
    ${state.daemons.length === 0 ? '<section class="empty"><h2>Your floor is ready</h2><p>Pair the computer where Claude Code and Codex run.</p><a class="primary" href="/pair">Pair a computer</a></section>' : `
    <div class="control-layout"><div class="worker-grid">${state.workers.map(w => workerCard(state, w, now)).join("") || '<section class="empty"><h2>Waiting for workers</h2><p>Your paired computer will send its workers when it connects.</p></section>'}</div>
    <aside class="plan-panel"><div class="section-heading"><h2>Plan usage</h2><span class="secondary">Last reported</span></div>
      ${state.workers.map(w => `${state.daemons.length > 1 ? `<p class="secondary">${esc(name(state, w.daemon))}</p>` : ""}${meters(w, now)}`).join("") || '<p class="secondary">No readings yet.</p>'}</aside>
    <section class="activity-panel"><div class="section-heading"><h2>Latest activity</h2><span class="secondary">Per job</span></div>
      <ul class="activity-list">${activity.map(a => {
        const job = state.jobs.find(j => j.daemon === a.daemon && j.id === a.job)!;
        const worker = state.workers.find(w => w.daemon === a.daemon && w.id === job.worker);
        return `<li><time datetime="${a.lastAt.toISOString()}" title="${esc(a.lastAt.toUTCString())}">${a.lastAt.toISOString().slice(11, 16)} UTC</time><span class="event-worker">${worker ? workerName(worker) : esc(job.worker)}</span><span>${esc(short(a.line, 180))}</span></li>`;
      }).join("") || '<li class="secondary">Activity will appear here as jobs run.</li>'}</ul></section>
    <section class="recent-panel"><div class="section-heading"><h2>Recent jobs</h2></div>
      ${recent.map(j => `<div class="recent-job"><div><strong>${esc(short(j.task, 100))}</strong><small>${esc(j.requestedBy)} · ${states[j.state].label}${j.untracked ? " · Outside Pitwall" : ""}</small></div></div>`).join("") || '<p class="secondary">Finished jobs will appear here.</p>'}</section></div>`}
    <footer class="app-footer"><span>Full transcripts stay on your computer.</span><span>Usage is the last reading reported by each worker.</span></footer>`;
}

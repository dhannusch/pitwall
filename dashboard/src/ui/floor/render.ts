import { noComputers } from '../material/empty.ts';
import { meters, workerName } from "../meters/index.ts";
import { jobTitle } from "@pitwall/protocol";
import { esc, inlineCode, short } from "./html.ts";
import { renderDetails, renderPrompt } from "../prompt/index.ts";
import { prLink } from "../job/pr.ts";
import { logos } from "./logos.ts";
import { active, states, type FloorState } from "./model.ts";
import { ago, elapsed, RECENT_ACTIVITY_MS } from "../material/live.ts";

type Job = FloorState["jobs"][number];
const signal = (state: FloorState, job: Job) => state.activity.find(a => a.daemon === job.daemon && a.job === job.id);
// Job ids belong to computers. The tuple also avoids delimiter collisions.
const key = (job: Job) => esc(JSON.stringify([job.daemon, job.id]));
const chevron = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="m7 4 6 6-6 6"/></svg>';
export const badge = (job: Pick<Job, "state">) => `<span class="badge tone-${states[job.state].tone}"><span class="led"></span>${states[job.state].label}</span>`;

type Clock = { label: string; value: string; since: number | null };

/** The job's elapsed time. It ticks in the browser, from `since`, while the job is active on a connected computer. */
function timing(state: FloorState, job: Job, now: number): Clock {
  const activity = signal(state, job);
  const connected = state.daemons.find(d => d.id === job.daemon)?.connected;
  const label = !active(job) ? "Activity span" : connected ? "Since first activity" : "Last observed span";
  if (!activity) return { label, value: "No activity yet", since: null };
  const ticking = active(job) && connected === true;
  const end = ticking ? now : activity.lastAt.getTime();
  return { label, value: elapsed((end - activity.firstAt.getTime()) / 1000), since: ticking ? activity.firstAt.getTime() : null };
}

/** A clock the page keeps current. Server text first, so it reads right before the script runs. */
export const clockHtml = (clock: Clock, now: number, attrs = "") =>
  `<span class="time"${attrs} title="${clock.label}"${clock.since === null ? "" : ` data-since="${clock.since}" data-now="${now}"`}>${clock.value}</span>`;

type ActivityJob = Pick<Job, "state" | "silentSinceMs">;

// Transcript timestamps include incoming steers and miss partial output. Prefer the daemon's watch.
export function activityHtml(job: ActivityJob, lastAt: Date | undefined, now: number): string {
  if (!active(job)) return "";
  const since = job.silentSinceMs;
  if (job.state === "working" && since !== undefined) {
    return `<span class="activity tone-warn">Silent for <span data-since="${since}" data-now="${now}">${elapsed((now - since) / 1000)}</span></span>`;
  }
  return lastAt ? `<span class="activity" data-last="${lastAt.getTime()}" data-now="${now}">active ${ago((now - lastAt.getTime()) / 1000)}</span>` : "";
}

/** Recent activity makes a Working light pulse. The page toggles `recent` as the activity ages. */
export const recentClass = (job: ActivityJob, lastAt: Date | undefined, now: number) =>
  job.silentSinceMs === undefined && active(job) && lastAt && now - lastAt.getTime() < RECENT_ACTIVITY_MS ? " recent" : "";

function row(state: FloorState, job: Job, now: number): string {
  const worker = state.workers.find(w => w.daemon === job.daemon && w.id === job.worker);
  const line = !active(job) ? job.result?.summary || states[job.state].line : signal(state, job)?.line || states[job.state].line;
  const clock = timing(state, job, now);
  const lastAt = signal(state, job)?.lastAt;
  const seen = activityHtml(job, lastAt, now);
  return `<button type="button" class="job${recentClass(job, lastAt, now)}" data-recent-host data-job="${esc(job.id)}" data-state="${job.state}" data-key="${key(job)}" data-tool="${worker?.tool ?? "unknown"}" aria-pressed="false">
    ${worker ? `<img class="job-icon" src="${logos[worker.tool]}" alt="${workerName(worker)}" width="28" height="28">` : '<span class="job-icon" aria-hidden="true">?</span>'}
    <span class="job-text"><span class="job-title">${inlineCode(jobTitle(job))}</span><span class="meta">${esc(job.requestedBy)} · ${job.untracked ? "Outside Pitwall · " : ""}${seen ? `${seen} · ` : ""}${inlineCode(line, 160)}</span></span>
    <span class="job-state">${badge(job)}${clockHtml(clock, now)}</span><span class="chevron">${chevron}</span></button>`;
}

function detail(state: FloorState, job: Job, now: number): string {
  const worker = state.workers.find(w => w.daemon === job.daemon && w.id === job.worker);
  const activity = signal(state, job);
  const seen = activityHtml(job, activity?.lastAt, now);
  const clock = timing(state, job, now);
  return `<div data-detail="${key(job)}" data-recent-host class="${recentClass(job, activity?.lastAt, now).trim()}" hidden><div class="inspector-head"><button type="button" class="back" data-back>‹ All jobs</button><h2>Job details</h2><span class="job-id">${esc(short(job.id, 24))}</span></div>
    <div class="detail-body"><h3 class="detail-title">${inlineCode(jobTitle(job))}</h3>
    <p class="status-row">${badge(job)}<span>${worker ? workerName(worker) : esc(job.worker)}</span>${clockHtml(clock, now)}<span>Hired by ${esc(job.requestedBy)}</span>${job.untracked ? "<span>Outside Pitwall</span>" : ""}</p>
    ${job.state === "input-required" ? '<div class="question"><strong>Waiting for the hiring agent</strong><p>The worker needs an answer before continuing.</p></div>' : ""}
    <h4>${active(job) ? "Latest activity" : "Result"}</h4><p class="latest">${inlineCode(!active(job) ? job.result?.summary || states[job.state].line : activity?.line || states[job.state].line)}</p>
    ${activity ? `<p class="detail-meta">Last activity <time datetime="${activity.lastAt.toISOString()}" data-local>${esc(activity.lastAt.toUTCString())}</time>${seen ? ` · ${seen}` : ""}</p>` : seen}
    ${prLink(job)}
    ${renderPrompt(job.task, `floor:${job.daemon}:${job.id}`, "h4")}
    ${renderDetails([["Job", job.id], ["Folder", job.dir], ["Branch", job.result?.branch], ["Session", job.sessionId], ["Handed off from", job.parent]], `floor:${job.daemon}:${job.id}`)}</div>
    <div class="detail-footer"><span>Full transcripts stay on your computer.</span><a class="button small" href="/job?daemon=${encodeURIComponent(job.daemon)}&amp;job=${encodeURIComponent(job.id)}">Open full job →</a></div></div>`;
}

/** Model text is escaped before it reaches the initial page or a live refresh. */
export function renderFloor(state: FloorState, now = Date.now()): string {
  if (!state.daemons.length) return noComputers("Job monitor", "See worker activity and job results.");
  const initial = state.daemons.find(d => d.connected)?.id ?? state.daemons[0]?.id;
  return `<section class="overview" aria-labelledby="page-title"><div><h1 id="page-title">Job monitor</h1><p class="connection" id="computer-status"></p></div>
    ${state.daemons.length ? `<label class="computer"><span>Computer</span><span class="select"><select id="computer">${state.daemons.map(d => `<option value="${esc(d.id)}"${d.id === initial ? " selected" : ""}>${esc(d.name)}${d.revoked ? " · Revoked" : d.connected ? "" : " · Offline"}</option>`).join("")}</select><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span></label>` : ""}</section>
    ${state.daemons.map(daemon => {
      const workers = state.workers.filter(w => w.daemon === daemon.id);
      const jobs = state.jobs.filter(j => j.daemon === daemon.id);
      const sorted = [...jobs].sort((a, b) => (signal(state, b)?.lastAt.getTime() ?? 0) - (signal(state, a)?.lastAt.getTime() ?? 0));
      const running = sorted.filter(active).sort((a, b) => Number(b.state === "input-required") - Number(a.state === "input-required"));
      const recent = sorted.filter(j => !active(j)).slice(0, 6);
      const waiting = running.filter(j => j.state === "input-required").length;
      return `<section class="computer-floor" data-computer="${esc(daemon.id)}" data-name="${esc(daemon.name)}" data-connected="${daemon.connected}" data-revoked="${!!daemon.revoked}"${daemon.id === initial ? "" : " hidden"}>
      ${daemon.connected ? "" : `<p class="notice">${daemon.revoked ? "Computer key revoked." : "Computer offline."} Showing last known activity.</p>`}
      <section class="capacity" aria-label="Plan capacity"><div class="capacity-label"><h2>Plan capacity</h2><p>Shared across jobs</p></div><div class="capacity-tools">${workers.map(w => `<section class="capacity-tool"><h3><img src="${logos[w.tool]}" alt="" width="19" height="19">${workerName(w)}${w.plan === "unknown" ? "" : ` <span>${esc(w.plan)}</span>`}</h3>${w.login === "ok" ? "" : `<p class="plan-note login-note"><span class="led tone-warn"></span>${w.login === "expired" ? "Login expired" : "Sign-in needed"}. <a href="/logins?daemon=${encodeURIComponent(daemon.id)}">Sign in</a></p>`}${meters(w, now)}</section>`).join("") || '<p class="empty-state">Waiting for this computer to report its workers.</p>'}</div></section>
      <div class="workspace"><div class="queue"><section aria-label="Active jobs"><div class="section-heading"><h2>Active jobs <span class="section-count">${running.length}</span></h2><button type="button" class="attention-filter" data-attention aria-pressed="false"${waiting ? "" : " hidden"}>${waiting} ${waiting === 1 ? "needs" : "need"} input</button></div>
      <div class="job-list"><div class="filters" role="group" aria-label="Filter jobs by tool"><button type="button" data-filter="all" aria-pressed="true">All tools</button><button type="button" data-filter="claude" aria-pressed="false">Claude Code</button><button type="button" data-filter="codex" aria-pressed="false">Codex</button></div><div data-active>${running.map(j => row(state, j, now)).join("")}</div><p class="empty-state" data-active-empty${running.length ? " hidden" : ""}>No active jobs. New work appears here as it starts.</p></div></section>
      <section class="recent" aria-label="Recent results"><div class="section-heading"><h2>Recent results</h2></div><div class="job-list" data-recent>${recent.map(j => row(state, j, now)).join("")}<p class="empty-state" data-recent-empty${recent.length ? " hidden" : ""}>Finished jobs will appear here.</p></div></section></div>
      <aside class="inspector" tabindex="-1" aria-label="Job details"><div data-detail-empty class="inspector-empty">Select a job to see its latest activity and result.</div>${[...running, ...recent].map(j => detail(state, j, now)).join("")}</aside></div></section>`;
    }).join("")}`;
}

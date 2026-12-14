import { esc, inlineCode } from "../floor/html.ts";
import { active, states } from "../floor/model.ts";
import { activityHtml, badge, clockHtml, recentClass } from "../floor/render.ts";
import { elapsed } from "../material/live.ts";
import { workerName } from "../meters/index.ts";
import { jobTitle } from "@pitwall/protocol";
import { markdown, renderDetails, renderPrompt } from "../prompt/index.ts";
import { prLink } from "./pr.ts";
import type { JobView } from "./model.ts";

const sender = (from: JobView["messages"][number]["from"]) => "agent" in from ? from.agent : "worker" in from ? "Worker" : "You";

// The daemon refuses to publish while a turn may still be committing.
const busy = (state: JobView["job"]["state"]) => state === "submitted" || state === "working";

/** The pull request link, or the "Open PR" button and its state. */
export function renderPublish({ job, daemon, publish }: Pick<JobView, "job" | "daemon" | "publish">): string {
  if (job.pr) return prLink(job);
  if (daemon.revoked || job.untracked || !job.result?.branch || busy(job.state)) return "";
  if (!publish.supported) return '<p class="detail-meta publish">Update Pitwall on this computer to open pull requests here.</p>';
  if (publish.state === "pending") {
    return '<div class="publish"><button type="button" class="primary" data-publish disabled aria-busy="true">Opening pull request…</button><p class="detail-meta" role="status">Pushing the branch and opening the pull request on your computer.</p></div>';
  }
  const failure = publish.state === "failed" ? `<p class="notice" role="alert" data-publish-error="${esc(publish.error?.code ?? "unknown")}">${esc(publish.error?.message ?? "Pitwall could not open the pull request. Try again.")}</p>` : "";
  const offline = daemon.connected ? "" : '<p class="detail-meta">Reconnect this computer before opening a pull request.</p>';
  return `<div class="publish"><button type="button" class="primary" data-publish${daemon.connected ? "" : " disabled"}>Open PR</button>${offline}${failure}</div>`;
}

export function renderJob(view: JobView, now = Date.now()): string {
  const { job, daemon, worker, events, messages } = view;
  const timeline = events.filter(e => e.kind !== "usage").map(e => ({ id: e.id, at: e.at, kind: e.kind, text: e.line })).sort((a, b) => a.at.getTime() - b.at.getTime());
  const latest = timeline.at(-1);
  const running = active(job);
  const times = [...timeline, ...messages].map(e => e.at.getTime());
  const recent = recentClass(job, times.length ? new Date(Math.max(...times)) : undefined, now);
  const lastAt = latest?.at;
  let clock = "";
  if (times.length) {
    const first = Math.min(...times), last = Math.max(...times);
    const ticking = running && daemon.connected;
    const label = !running ? "Activity span" : ticking ? "Since first activity" : "Last observed span";
    clock = clockHtml({ label, value: elapsed(((ticking ? now : last) - first) / 1000), since: ticking ? first : null }, now);
  }
  const outcome = (running ? `<h2>Latest activity</h2><p class="latest">${inlineCode(latest?.text || states[job.state].line)}</p>` : "")
    + (running && !job.result ? "" : `<div class="result"><h2>Result</h2><div class="md result-summary">${job.result ? markdown(job.result.summary) || `<p>${states[job.state].line}</p>` : `<p>${states[job.state].line}</p>`}</div>
      ${job.result ? `<h3>Changed files <span class="section-count">${job.result.files.length}</span></h3>${job.result.files.length ? `<ul class="files">${job.result.files.map(file => `<li><code>${esc(file)}</code></li>`).join("")}</ul>` : '<p class="muted">No changed files reported.</p>'}
      ${job.result.diff ? `<details data-preserve="diff"><summary>View diff</summary><pre class="diff">${esc(job.result.diff)}</pre></details>` : ""}` : ""}</div>`);
  return `<section class="job-overview${recent}" data-recent-host data-state="${job.state}">
    <h1 class="job-title">${inlineCode(jobTitle(job))}</h1>
    <p class="status-row">${badge(job)}<span>${worker ? workerName(worker) : esc(job.worker)}</span>${clock}<span>Hired by ${esc(job.requestedBy)}</span>${active(job) && lastAt ? `<span>${activityHtml(lastAt, now)}</span>` : ""}</p>
    <p class="connection tone-${daemon.connected ? "ok" : "warn"}"><span class="led"></span><strong>${daemon.revoked ? "Revoked" : daemon.connected ? "Connected" : "Offline"}</strong> · ${esc(daemon.name)}</p></section>
    <section class="job-card">
    ${job.untracked ? `<p class="notice">Started outside Pitwall. ${job.dismissed ? "Dismissed from job lists." : "Dismiss hides this session from job lists."}</p>
    ${job.dismissed || daemon.revoked ? "" : `<button type="button" class="button" data-dismiss${daemon.connected ? "" : " disabled"}>Dismiss</button>`}` : ""}
    ${job.state === "input-required" ? '<div class="question"><strong>Waiting for the hiring agent</strong><p>The worker needs an answer before continuing.</p></div>' : ""}
    ${outcome}
    ${renderPublish(view)}
    ${running && !job.untracked && !daemon.revoked ? `<button type="button" class="danger stop" data-stop${daemon.connected ? "" : " disabled"}>Stop job</button>${daemon.connected ? "" : '<p class="detail-meta">Reconnect this computer before stopping the job.</p>'}` : ""}</section>
    <section class="job-card">${renderPrompt(job.task, `job:${job.id}`)}
    ${renderDetails([["Job", job.id], ["Computer", daemon.name], ["Folder", job.dir], ["Branch", job.result?.branch], ["Session", job.sessionId], ["Handed off from", job.parent]], `job:${job.id}`)}</section>
    <div class="replay-grid"><section class="job-card"><h2>Activity replay</h2><p class="muted">Recorded actions, oldest first.</p><ol class="replay">${timeline.map(e => `<li><div class="event-meta"><span class="key">${esc(e.kind)}</span><time datetime="${e.at.toISOString()}" data-local>${esc(e.at.toUTCString())}</time></div><p>${inlineCode(e.text)}</p></li>`).join("") || '<li class="muted">No activity recorded yet.</li>'}</ol></section>
    <section class="job-card"><h2>Thread</h2><p class="muted">Questions, answers, notes and results.</p><ol class="thread-list">${messages.sort((a, b) => a.at.getTime() - b.at.getTime()).map(m => `<li><div class="event-meta"><strong>${esc(sender(m.from))}</strong><span class="key">${esc(m.kind)}</span><time datetime="${m.at.toISOString()}" data-local>${esc(m.at.toUTCString())}</time></div><p>${inlineCode(m.body)}</p></li>`).join("") || '<li class="muted">No messages recorded yet.</li>'}</ol></section></div>`;
}

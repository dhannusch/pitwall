import { esc, inlineCode } from "../floor/html.ts";
import { active } from "../floor/model.ts";
import { activityHtml, badge, clockHtml, recentClass } from "../floor/render.ts";
import { elapsed } from "../material/live.ts";
import { workerName } from "../meters/index.ts";
import { GithubPr } from "@pitwall/protocol";
import type { JobView } from "./model.ts";

const sender = (from: JobView["messages"][number]["from"]) => "agent" in from ? from.agent : "worker" in from ? "Worker" : "You";

// The daemon refuses to publish while a turn may still be committing.
const busy = (state: JobView["job"]["state"]) => state === "submitted" || state === "working";

/** The pull request link, or the "Open PR" button and its state. Only https://github.com pull request URLs become links. */
export function renderPublish({ job, daemon, publish }: Pick<JobView, "job" | "daemon" | "publish">): string {
  if (job.pr) {
    const pr = GithubPr.safeParse(job.pr);
    if (!pr.success) return '<p class="detail-meta">A pull request was opened. Its link is not a GitHub pull request URL, so it is not shown.</p>';
    const label = pr.data.number === undefined ? "Pull request" : `Pull request #${pr.data.number}`;
    return `<p class="publish"><a class="button" href="${esc(pr.data.url)}" target="_blank" rel="noopener noreferrer" data-pr>${label} ↗</a></p>`;
  }
  if (job.untracked || !job.result?.branch || busy(job.state)) return "";
  if (!publish.supported) return '<p class="detail-meta publish">Update Pitwall on this computer to open pull requests here.</p>';
  if (publish.state === "pending") {
    return '<div class="publish"><button type="button" class="primary" data-publish disabled aria-busy="true">Opening pull request…</button><p class="detail-meta" role="status">Pushing the branch and opening the pull request on your computer.</p></div>';
  }
  const failure = publish.state === "failed" ? `<p class="notice" role="alert" data-publish-error="${esc(publish.error?.code ?? "unknown")}">${esc(publish.error?.message ?? "Pitwall could not open the pull request. Try again.")}</p>` : "";
  const offline = daemon.connected ? "" : '<p class="detail-meta">Reconnect this computer before opening a pull request.</p>';
  return `<div class="publish"><button type="button" class="primary" data-publish${daemon.connected ? "" : " disabled"}>Open PR</button>${offline}${failure}</div>`;
}

/** How long the job has run and when it last did something, the same way the Jobs list says it. */
function pace(view: JobView, times: number[], now: number): { recent: string; html: string } {
  const { job, daemon } = view;
  if (!times.length) return { recent: "", html: "" };
  const first = Math.min(...times), last = new Date(Math.max(...times));
  const ticking = active(job) && daemon.connected;
  const label = !active(job) ? "Activity span" : ticking ? "Since first activity" : "Last observed span";
  const clock = { label, value: elapsed(((ticking ? now : last.getTime()) - first) / 1000), since: ticking ? first : null };
  return { recent: recentClass(job, last, now), html: `<p class="detail-meta pace">${clockHtml(clock, now)} · ${label.toLowerCase()}${active(job) ? ` · ${activityHtml(last, now)}` : ""}</p>` };
}

export function renderJob(view: JobView, now = Date.now()): string {
  const { job, daemon, worker, events, messages } = view;
  const timeline = events.filter(e => e.kind !== "usage").map(e => ({ id: e.id, at: e.at, kind: e.kind, text: e.line })).sort((a, b) => a.at.getTime() - b.at.getTime());
  const { recent, html: paceHtml } = pace(view, [...timeline, ...messages].map(e => e.at.getTime()), now);
  return `<section class="job-overview${recent}" data-recent-host data-state="${job.state}"><div><h1>Job details</h1><p class="connection tone-${daemon.connected ? "ok" : "warn"}"><span class="led"></span><strong>${daemon.connected ? "Connected" : "Offline"}</strong> · ${esc(daemon.name)}</p>${paceHtml}</div>${badge(job)}</section>
    <section class="job-card"><h2 class="task-heading">${inlineCode(job.task)}</h2><p class="detail-meta">${worker ? workerName(worker) : esc(job.worker)} · Hired by ${esc(job.requestedBy)} · ${esc(job.id)}</p><p class="detail-path">${esc(job.dir)}</p>
    ${job.untracked ? `<p class="notice">Started outside Pitwall. ${job.dismissed ? "Dismissed from job lists." : "Dismiss hides this session from job lists."}</p>
    ${job.dismissed ? "" : `<button type="button" class="button" data-dismiss${daemon.connected ? "" : " disabled"}>Dismiss</button>`}` : ""}
    ${active(job) && !job.untracked ? `<button type="button" class="danger stop" data-stop${daemon.connected ? "" : " disabled"}>Stop job</button>${daemon.connected ? "" : '<p class="detail-meta">Reconnect this computer before stopping the job.</p>'}` : ""}
    ${job.result ? `<div class="result"><h3>Result</h3><p>${inlineCode(job.result.summary)}</p>${job.result.branch ? `<p class="detail-path">Branch: ${esc(job.result.branch)}</p>` : ""}
      <h3>Changed files <span class="section-count">${job.result.files.length}</span></h3>${job.result.files.length ? `<ul>${job.result.files.map(file => `<li><code>${esc(file)}</code></li>`).join("")}</ul>` : '<p class="muted">No changed files reported.</p>'}
      ${job.result.diff ? `<details data-preserve="diff"><summary>View diff</summary><pre class="diff">${esc(job.result.diff)}</pre></details>` : ""}</div>` : ""}
    ${renderPublish(view)}</section>
    <div class="replay-grid"><section class="job-card"><h2>Activity replay</h2><p class="muted">Recorded actions, oldest first.</p><ol class="replay">${timeline.map(e => `<li><div class="event-meta"><span class="key">${esc(e.kind)}</span><time datetime="${e.at.toISOString()}" data-local>${esc(e.at.toUTCString())}</time></div><p>${inlineCode(e.text)}</p></li>`).join("") || '<li class="muted">No activity recorded yet.</li>'}</ol></section>
    <section class="job-card"><h2>Thread</h2><p class="muted">Questions, answers, notes and results.</p><ol class="thread-list">${messages.sort((a, b) => a.at.getTime() - b.at.getTime()).map(m => `<li><div class="event-meta"><strong>${esc(sender(m.from))}</strong><span class="key">${esc(m.kind)}</span><time datetime="${m.at.toISOString()}" data-local>${esc(m.at.toUTCString())}</time></div><p>${inlineCode(m.body)}</p></li>`).join("") || '<li class="muted">No messages recorded yet.</li>'}</ol></section></div>`;
}

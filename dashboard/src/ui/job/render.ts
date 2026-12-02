import { esc, inlineCode } from "../floor/html.ts";
import { states, active } from "../floor/model.ts";
import { workerName } from "../meters/index.ts";
import type { JobView } from "./model.ts";

const sender = (from: JobView["messages"][number]["from"]) => "agent" in from ? from.agent : "worker" in from ? "Worker" : "You";

export function renderJob(view: JobView): string {
  const { job, daemon, worker, events, messages } = view;
  const timeline = events.filter(e => e.kind !== "usage").map(e => ({ id: e.id, at: e.at, kind: e.kind, text: e.line })).sort((a, b) => a.at.getTime() - b.at.getTime());
  return `<section class="job-overview" data-state="${job.state}"><div><h1>Job details</h1><p class="connection${daemon.connected ? "" : " offline"}"><span class="dot"></span><strong>${daemon.connected ? "Connected" : "Offline"}</strong> · ${esc(daemon.name)}</p></div><span class="badge ${job.state === "failed" ? "failed" : job.state === "completed" ? "completed" : job.state === "input-required" ? "input" : "working"}">${states[job.state].label}</span></section>
    <section class="job-card"><h2 class="task-heading">${inlineCode(job.task)}</h2><p class="detail-meta">${worker ? workerName(worker) : esc(job.worker)} · Hired by ${esc(job.requestedBy)} · ${esc(job.id)}</p><p class="detail-path">${esc(job.dir)}</p>
    ${job.untracked ? '<p class="notice">Started outside Pitwall. Stop is available only for jobs Pitwall started.</p>' : ""}
    ${active(job) && !job.untracked ? `<button type="button" class="danger stop" data-stop${daemon.connected ? "" : " disabled"}>Stop job</button>${daemon.connected ? "" : '<p class="detail-meta">Reconnect this computer before stopping the job.</p>'}` : ""}
    ${job.result ? `<div class="result"><h3>Result</h3><p>${inlineCode(job.result.summary)}</p>${job.result.branch ? `<p class="detail-path">Branch: ${esc(job.result.branch)}</p>` : ""}
      <h3>Changed files <span class="section-count">${job.result.files.length}</span></h3>${job.result.files.length ? `<ul>${job.result.files.map(file => `<li><code>${esc(file)}</code></li>`).join("")}</ul>` : '<p class="muted">No changed files reported.</p>'}
      ${job.result.diff ? `<details data-preserve="diff"><summary>View diff</summary><pre class="diff">${esc(job.result.diff)}</pre></details>` : ""}</div>` : ""}</section>
    <div class="replay-grid"><section class="job-card"><h2>Activity replay</h2><p class="muted">Recorded actions, oldest first.</p><ol class="replay">${timeline.map(e => `<li><div class="event-meta"><span>${esc(e.kind)}</span><time datetime="${e.at.toISOString()}">${esc(e.at.toUTCString())}</time></div><p>${inlineCode(e.text)}</p></li>`).join("") || '<li class="muted">No activity recorded yet.</li>'}</ol></section>
    <section class="job-card"><h2>Thread</h2><p class="muted">Questions, answers, notes and results.</p><ol class="thread-list">${messages.sort((a, b) => a.at.getTime() - b.at.getTime()).map(m => `<li><div class="event-meta"><strong>${esc(sender(m.from))}</strong><span>${esc(m.kind)}</span><time datetime="${m.at.toISOString()}">${esc(m.at.toUTCString())}</time></div><p>${inlineCode(m.body)}</p></li>`).join("") || '<li class="muted">No messages recorded yet.</li>'}</ol></section></div>`;
}

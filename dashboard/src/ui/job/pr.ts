import { GithubPr, type Job } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";

/** A link to the job's pull request. Only https://github.com pull request URLs become links. */
export function prLink(job: Pick<Job, "pr">): string {
  if (!job.pr) return "";
  const pr = GithubPr.safeParse(job.pr);
  if (!pr.success) return '<p class="detail-meta">A pull request was opened. Its link is not a GitHub pull request URL, so it is not shown.</p>';
  const label = pr.data.number === undefined ? "Pull request" : `Pull request #${pr.data.number}`;
  return `<p class="publish"><a class="button" href="${esc(pr.data.url)}" target="_blank" rel="noopener noreferrer" data-pr>${label} ↗</a></p>`;
}

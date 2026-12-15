import type { Jobs } from "../jobs.ts";
import { jobTitle, type Event, type GithubLogin, type Job, type Worker, type WorkerId } from "@pitwall/protocol";

// The JSON the CLI prints. Agents learn these shapes, so they stay snake_case and stable while
// the store's types change underneath. Keys whose value is undefined are left out.

export type JobView = ReturnType<typeof jobView>;

export function jobView(job: Job, { branch, activity, diff }: { branch?: string; activity?: Event; diff: boolean }) {
  return {
    job_id: job.id,
    state: job.state,
    silent_seconds: job.silentSinceMs === undefined ? undefined : Math.max(0, Math.floor((Date.now() - job.silentSinceMs) / 1000)),
    worker: job.worker,
    // Always present: the hiring agent's title, or one derived from the task for jobs without one.
    title: jobTitle(job),
    task: job.task,
    dir: job.dir,
    branch,
    session_id: job.sessionId,
    requested_by: job.requestedBy,
    parent: job.parent,
    untracked: job.untracked,
    dismissed: job.dismissed,
    pr: job.pr && { url: job.pr.url, number: job.pr.number },
    activity: activity && { at: activity.at.toISOString(), kind: activity.kind, line: activity.line },
    result: job.result && {
      summary: job.result.summary,
      files: job.result.files,
      diff: diff ? job.result.diff : undefined,
    },
  };
}

export function usageView(workers: readonly Worker[], auto: WorkerId | undefined, githubLogin?: GithubLogin) {
  return {
    workers: workers.map((worker) => ({
      worker: worker.id,
      tool: worker.tool,
      plan: worker.plan,
      login: worker.login,
      limits: worker.limits.map((limit) => ({
        window: limit.window,
        used_percent: limit.usedPercent,
        resets_at: limit.resetsAt.toISOString(),
      })),
    })),
    auto: auto ?? null,
    ...(githubLogin === undefined ? {} : { integrations: { github: { login: githubLogin } } }),
  };
}

export function pruneView({ dryRun, removed, skipped }: Awaited<ReturnType<Jobs["prune"]>>) {
  return {
    dry_run: dryRun,
    removed: removed.map(({ jobId, branch, deletedBranch }) => ({ job_id: jobId, branch, deleted_branch: deletedBranch })),
    skipped: skipped.map(({ jobId, reason }) => ({ job_id: jobId, reason })),
  };
}

import { z } from "zod";
import { WorkerId, WorkerLimit, type Worker } from "./model.ts";

/** A worker whose known 5-hour used percent is at or above this counts as full. */
const FULL_PERCENT = 80;

// Codex wins ties because each Codex run reports its used percent, which refreshes the reading this rule depends on.
const tieOrder: readonly Worker["tool"][] = ["codex", "claude"];

// Tier 0 has known room, tier 1 is unknown (Claude reports no used percent), tier 2 is full.
type Room = { tier: 0 | 1 | 2; used: number };

function usedPercent(worker: Worker, window: WorkerLimit["window"], now: Date): number | undefined {
  const limit = worker.limits.find((l) => l.window === window);
  if (limit?.usedPercent === undefined) return undefined;
  return limit.resetsAt > now ? limit.usedPercent : 0;
}

function roomOf(worker: Worker, now: Date): Room {
  if ((usedPercent(worker, "week", now) ?? 0) >= 100) return { tier: 2, used: 100 };
  const used = usedPercent(worker, "5h", now);
  if (used === undefined) return { tier: 1, used: 0 };
  return { tier: used < FULL_PERCENT ? 0 : 2, used };
}

/**
 * The worker `--worker auto` hires. Workers without a working login are skipped. The rest rank by
 * their 5-hour window: known room under FULL_PERCENT first, least used first, then workers with no
 * used percent, then full ones. A reading whose reset time has passed counts as 0% used, and a
 * weekly window at 100% counts as full.
 */
export function rankedWorkers(workers: readonly Worker[], now: Date): Worker[] {
  return workers
    .filter((worker) => worker.login === "ok")
    .map((worker) => ({ worker, room: roomOf(worker, now), tie: tieOrder.indexOf(worker.tool) }))
    .sort((a, b) => a.room.tier - b.room.tier || a.room.used - b.room.used || a.tie - b.tie)
    .map(({ worker }) => worker);
}

export const UsageWarning = z.object({
  windows: z.array(z.object({
    worker: WorkerId,
    window: WorkerLimit.shape.window,
    used_percent: z.number(),
    threshold: z.literal([80, 90, 100]),
    resets_at: z.iso.datetime(),
  })),
  auto: WorkerId,
  message: z.string(),
});

export function usageWarning(workers: readonly Worker[], now: Date, requested?: string): z.infer<typeof UsageWarning> | undefined {
  const ranked = rankedWorkers(workers, now);
  const [auto] = ranked;
  if (!auto) return;

  const windows: z.infer<typeof UsageWarning>["windows"] = [];
  for (const worker of ranked) {
    for (const { window, usedPercent: used, resetsAt } of worker.limits) {
      if (used === undefined || used < FULL_PERCENT || resetsAt <= now) continue;
      windows.push({
        worker: worker.id, window, used_percent: used, resets_at: resetsAt.toISOString(),
        threshold: used >= 100 ? 100 : used >= 90 ? 90 : 80,
      });
    }
  }
  if (!windows.length) return;

  const urgent = windows.some(w => w.worker === requested && w.threshold >= 90);
  const describe = (worker: Worker) => worker.limits.some(l => l.usedPercent !== undefined && l.resetsAt > now)
    ? worker.id : worker.id + " (usage unknown)";
  const details = windows.map(w =>
    `${w.worker} ${w.window} ${w.used_percent}%${w.threshold === 100 ? " exhausted" : ""} (resets ${w.resets_at})`
  );
  let message = `Usage warning. ${details.join(", ")}. Auto picks ${describe(auto)}.`;
  if (urgent) {
    const alternative = ranked.find(worker => worker.id !== requested &&
      !windows.some(w => w.worker === worker.id && w.threshold >= 90));
    const advice = alternative ? `Prefer ${describe(alternative)} for new jobs.` : "Wait for a reset before starting new jobs.";
    message = `High usage on requested worker ${requested}. ${advice} ${message}`;
  }
  return { windows, auto: auto.id, message };
}

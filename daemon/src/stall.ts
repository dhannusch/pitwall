import type { DriverProgress } from "./drivers/driver.ts";

export const DEFAULT_STALL_SECONDS = 600;
const SILENT_MS = 120_000;
const PROBE_MS = 90_000;
const stamp = () => ({ wall: Date.now(), mono: performance.now() });

/** A single process's silence, measured from receipt rather than timestamps supplied by the worker. */
export class StallWatch {
  #parent = stamp();
  #awaitedChild: ReturnType<typeof stamp> | undefined;
  #probe: number | undefined;
  #wake: number | undefined;
  readonly #tools = new Set<string>();
  readonly #waits = new Map<string, readonly string[]>();

  progress = (update?: DriverProgress): void => {
    if (update && "child" in update) {
      if (![...this.#waits.values()].some((ids) => ids.includes(update.child))) return;
      this.#awaitedChild = stamp();
    } else {
      this.#parent = stamp();
      this.#awaitedChild = undefined;
      if (update?.running) {
        if (update.waitFor) this.#waits.set(update.id, update.waitFor);
        else this.#tools.add(update.id);
      } else if (update) {
        this.#waits.delete(update.id);
        this.#tools.delete(update.id);
      }
    }
    this.#probe = undefined;
    this.#wake = undefined;
  };

  get silentSinceMs(): number | undefined {
    // A command or foreground child can keep the parent from acting on a queued steer.
    if (this.#tools.size || this.#waits.size) return;
    return performance.now() - this.#parent.mono >= SILENT_MS ? this.#parent.wall : undefined;
  }

  // Arm before sending so progress during the write counts. More steers cannot defer recovery.
  probe(): void {
    if (this.silentSinceMs !== undefined) this.#probe ??= performance.now();
  }

  endTurn(): void {
    this.#tools.clear();
    this.#waits.clear();
    this.progress();
  }

  reason(idleMs: number): string | undefined {
    const now = performance.now();
    const last = this.#awaitedChild ?? this.#parent;
    const elapsed = now - last.mono;
    const wall = Date.now() - last.wall;
    // Some platforms pause the monotonic clock during sleep. Give queued output time to arrive.
    if (wall >= idleMs && wall - elapsed >= 60_000) {
      this.#wake ??= now;
      if (now - this.#wake < 30_000) return;
      return `no activity for ${Math.floor(wall / 1000)}s across a clock jump`;
    }
    // A missing tool result must not exempt a hung process forever. Count only awake time here.
    if (this.#tools.size) {
      if (elapsed < Math.max(3_600_000, idleMs)) return;
      return `no tool activity for ${Math.floor(elapsed / 1000)}s`;
    }
    // Respect a longer owner-selected timeout even if it changed after the steer.
    if (idleMs <= DEFAULT_STALL_SECONDS * 1000 && this.#probe !== undefined && now - this.#probe >= PROBE_MS) {
      return `no activity for ${Math.floor((now - this.#probe) / 1000)}s after a steer`;
    }
    if (elapsed >= idleMs) return `no activity for ${Math.floor(elapsed / 1000)}s`;
  }
}

/** A single process's silence, measured from receipt rather than timestamps supplied by the worker. */
export class StallWatch {
  #wall = Date.now();
  #mono = performance.now();
  #wake: number | undefined;
  readonly #tools = new Set<string>();

  progress = (tool?: { id: string; running: boolean }): void => {
    this.#wall = Date.now();
    this.#mono = performance.now();
    this.#wake = undefined;
    if (tool?.running) this.#tools.add(tool.id);
    else if (tool) this.#tools.delete(tool.id);
  };

  endTurn(): void {
    this.#tools.clear();
    this.progress();
  }

  reason(idleMs: number): string | undefined {
    const now = performance.now();
    const elapsed = now - this.#mono;
    const wall = Date.now() - this.#wall;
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
    if (elapsed >= idleMs) return `no activity for ${Math.floor(elapsed / 1000)}s`;
  }
}

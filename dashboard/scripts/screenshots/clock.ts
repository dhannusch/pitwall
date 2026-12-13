// Shared by Node and the Worker, so it imports nothing.
/**
 * The frozen time for README screenshots, shared by the local Worker, the sample data and the browser.
 * It sits far in the future on purpose: the Owner object's alarms then land after the run ends,
 * instead of firing over and over against a clock that never moves.
 */
export const SCREENSHOT_NOW = Date.UTC(2040, 5, 5, 15, 42, 0);

/** Replaces the global `Date` so `Date.now()` and `new Date()` always return `now`. */
export function freezeDate(now: number): void {
  const Real = Date;
  class FrozenDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(now);
      else super(...(args as [string | number | Date]));
    }
    static override now(): number {
      return now;
    }
  }
  globalThis.Date = FrozenDate as DateConstructor;
}

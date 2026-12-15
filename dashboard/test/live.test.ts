import { renderJob } from "../src/ui/job/render.ts";
import { JobView } from "../src/ui/job/model.ts";
import { describe, expect, it } from "vitest";
import { ago, createLive, elapsed, freshness, liveScript, LOST_AFTER_MS, type LiveHost, type LiveState, type Refresh } from "../src/ui/material/live.ts";
import { renderFloor } from "../src/ui/floor/render.ts";
import { FloorState } from "../src/ui/floor/model.ts";

/** A fake browser: a clock, timers that run when the test advances time, and wake events. */
function fakeHost() {
  let now = 0, hidden = false;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1, wake = () => {};
  const states: LiveState[] = [];
  const host: LiveHost = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => { timers.delete(id as number); },
    hidden: () => hidden,
    onWake: (fn) => { wake = fn; },
    changed: (state) => { states.push(state); },
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    host, states,
    last: () => states.at(-1)!,
    setHidden: (value: boolean) => { hidden = value; },
    wake: async () => { wake(); await flush(); },
    /** A frozen page loses every pending timer. */
    dropTimers: () => timers.clear(),
    tick: async (ms: number) => { now += ms; await flush(); },
    /** Moves the clock forward, running each due timer and letting its refresh settle. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
        await flush();
      }
      now = end;
    },
  };
}

const timing = { interval: 2000, timeout: 8000, lostAfter: LOST_AFTER_MS };

describe("the shared live loop", () => {
  it("refreshes at once, then on its interval", async () => {
    const f = fakeHost();
    let calls = 0;
    createLive(f.host, async () => { calls++; }, timing);
    await f.advance(0);
    expect(calls).toBe(1);
    expect(f.last()).toMatchObject({ lastOk: 0, failing: false, lost: false });
    await f.advance(6000);
    expect(calls).toBe(4);
  });

  it("recovers on its own when the dashboard answers again, and says lost only after the debounce", async () => {
    const f = fakeHost();
    let up = true;
    createLive(f.host, async () => { if (!up) throw new Error("down"); }, timing);
    await f.advance(0);
    up = false;
    await f.advance(2000);
    expect(f.last()).toMatchObject({ failing: true, lost: false });
    // A short outage never reaches "lost", so a page never flashes its notice.
    // First failure at 2 s. Retries at 4 s, 6 s, … stay below LOST_AFTER_MS until 17 s.
    await f.advance(LOST_AFTER_MS);
    expect(f.last()).toMatchObject({ failing: true, lost: false });
    await f.advance(1000);
    expect(f.last()).toMatchObject({ failing: true, lost: true });
    up = true;
    await f.advance(2000);
    expect(f.last()).toMatchObject({ failing: false, lost: false });
    expect(f.last().lastOk).toBe(f.host.now());
  });

  it("refreshes at once when the phone wakes, and a request left hanging by sleep cannot block it", async () => {
    const f = fakeHost();
    const signals: AbortSignal[] = [];
    let hang = false;
    const refresh: Refresh = (signal) => { signals.push(signal); return hang ? new Promise(() => {}) : Promise.resolve(); };
    createLive(f.host, refresh, timing);
    await f.advance(0);
    hang = true;
    await f.advance(2000);
    expect(signals).toHaveLength(2);
    hang = false;
    await f.wake();
    expect(signals[1]!.aborted).toBe(true);
    expect(signals).toHaveLength(3);
    expect(f.last()).toMatchObject({ lastOk: 2000, failing: false });
  });

  it("aborts a refresh that takes too long, then retries", async () => {
    const f = fakeHost();
    let first = true;
    createLive(f.host, (signal) => first ? new Promise((_, reject) => signal.addEventListener("abort", () => { first = false; reject(new Error("timeout")); })) : Promise.resolve(), timing);
    await f.advance(8000);
    expect(f.last()).toMatchObject({ failing: true });
    await f.advance(2000);
    expect(f.last()).toMatchObject({ failing: false, lastOk: 10_000 });
  });

  it("restarts a refresh whose timer a frozen page dropped, or whose request never settled", async () => {
    const f = fakeHost();
    const signals: AbortSignal[] = [];
    let hang = false;
    const live = createLive(f.host, (signal) => { signals.push(signal); return hang ? new Promise(() => {}) : Promise.resolve(); }, timing);
    await f.advance(0);
    f.dropTimers();
    await f.tick(2500);
    live.check();
    await f.tick(0);
    expect(signals).toHaveLength(1);
    await f.tick(1000);
    live.check();
    await f.tick(0);
    expect(signals).toHaveLength(2);
    expect(f.last().lastOk).toBe(3500);

    hang = true;
    f.dropTimers();
    await f.tick(3100);
    live.check();
    await f.tick(0);
    expect(signals).toHaveLength(3);
    f.dropTimers();
    hang = false;
    await f.tick(9500);
    live.check();
    await f.tick(0);
    expect(signals[2]!.aborted).toBe(true);
    expect(f.last()).toMatchObject({ failing: false, lastOk: 16_100 });
  });

  it("waits while the page is hidden and stops when the page says so", async () => {
    const f = fakeHost();
    let calls = 0;
    f.setHidden(true);
    createLive(f.host, async () => { calls++; return calls < 2; }, timing);
    await f.advance(10_000);
    expect(calls).toBe(0);
    f.setHidden(false);
    await f.wake();
    expect(calls).toBe(1);
    await f.advance(2000);
    expect(f.last()).toMatchObject({ stopped: true });
    await f.advance(20_000);
    expect(calls).toBe(2);
  });
});

describe("the freshness indicator", () => {
  it("says Live while fresh, ages in real time, and says Reconnecting when refreshes fail", () => {
    expect(freshness({ lastOk: null, failing: false }, 0, 15_000, ago)).toEqual({ tone: "idle", label: "Connecting…", detail: "" });
    expect(freshness({ lastOk: 1000, failing: false }, 2000, 15_000, ago)).toEqual({ tone: "ok", label: "Live", detail: "Updated just now" });
    expect(freshness({ lastOk: 1000, failing: false }, 13_000, 15_000, ago)).toEqual({ tone: "ok", label: "Live", detail: "Updated 12s ago" });
    expect(freshness({ lastOk: 1000, failing: true }, 43_000, 15_000, ago)).toEqual({ tone: "warn", label: "Reconnecting…", detail: "Updated 42s ago" });
    expect(freshness({ lastOk: null, failing: true }, 43_000, 15_000, ago)).toMatchObject({ tone: "warn", label: "Reconnecting…" });
    expect(freshness({ lastOk: 0, failing: false }, 180_000, 15_000, ago)).toEqual({ tone: "idle", label: "Updating…", detail: "Updated 3m ago" });
  });

  it("formats ages and elapsed times", () => {
    expect([ago(0), ago(4.9), ago(5), ago(59), ago(60), ago(7200)]).toEqual(["just now", "just now", "5s ago", "59s ago", "1m ago", "2h ago"]);
    expect([elapsed(0), elapsed(312), elapsed(3599), elapsed(3780)]).toEqual(["0m 0s", "5m 12s", "59m 59s", "1h 3m"]);
  });

  it("is valid browser script", () => {
    expect(() => new Function(liveScript)).not.toThrow();
  });
});

describe("job clocks", () => {
  const now = Date.parse("2026-12-13T17:00:00Z");
  const state = (connected: boolean, minutesAgo: number) => FloorState.parse({
    daemons: [{ id: "mac", name: "Studio Mac", connected, lastSeenAt: null }],
    workers: [{ daemon: "mac", id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [] }],
    jobs: [{ daemon: "mac", id: "job-1", requestedBy: "grok", worker: "claude", task: "Fix it", dir: "/tmp", state: "working" }],
    activity: [{ daemon: "mac", job: "job-1", firstAt: new Date(now - 312_000).toISOString(), lastAt: new Date(now - minutesAgo * 60_000).toISOString(), line: "Run tests", kind: "tool" }],
  });

  it("render a start time so the browser can tick them, and say when the job last did something", () => {
    const html = renderFloor(state(true, 10 / 60), now);
    expect(html).toContain(`data-since="${now - 312_000}" data-now="${now}">5m 12s</span>`);
    expect(html).toContain(`<span class="activity" data-last="${now - 10_000}" data-now="${now}">active 10s ago</span>`);
    expect(html).toMatch(/<button type="button" class="job recent" data-recent-host/);
  });

  it("shows worker silence despite a recent steer or an empty transcript", () => {
    const floor = state(true, 0);
    const job = floor.jobs[0]!;
    job.silentSinceMs = now - 125_000;
    const expected = `Silent for <span data-since="${job.silentSinceMs}" data-now="${now}">2m 5s</span>`;
    const html = renderFloor(floor, now);
    expect(html.split(expected)).toHaveLength(3); // row and inspector
    expect(html).not.toContain("job recent");
    expect(html).not.toContain("active just now");
    const view = JobView.parse({ job, daemon: floor.daemons[0], worker: null, events: [], messages: [] });
    expect(renderJob(view, now)).toContain(expected);
    job.state = "input-required";
    expect(renderFloor(floor, now)).not.toContain("Silent for");
  });

  it("only pulse a Working job with recent activity, and stop ticking when the computer is offline", () => {
    const quiet = renderFloor(state(true, 5), now);
    expect(quiet).toMatch(/<button type="button" class="job" data-recent-host/);
    expect(quiet).toContain("active 5m ago");
    const offline = renderFloor(state(false, 5), now);
    expect(offline).not.toContain("data-since=");
    expect(offline).toContain('title="Last observed span">0m 12s</span>');
  });
});

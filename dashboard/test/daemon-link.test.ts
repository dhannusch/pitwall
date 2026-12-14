import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AgentId, EventId, JobId, WorkerId, type Worker } from "@pitwall/protocol";
import { pair, startLink, type Outgoing } from "../../daemon/src/link/index.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { approve, signIn, startDashboard, type Dashboard } from "./harness.ts";

let dashboard: Dashboard;
let home: string;

beforeAll(async () => {
  dashboard = await startDashboard();
  home = mkdtempSync(join(tmpdir(), "pitwall-daemon-"));
});

afterAll(async () => {
  await dashboard?.server.close();
  rmSync(home, { recursive: true, force: true });
});

const worker: Worker = { id: WorkerId.parse("claude-max"), tool: "claude", plan: "max", login: "ok", limits: [] };
const job = JobId.parse("job-1");
const secret = `ghp_${"a1B2c3D4e5".repeat(4)}`;

const event = (n: number): Outgoing => ({
  type: "event.append",
  event: {
    id: EventId.parse(`evt-${n}`),
    job,
    at: new Date(),
    kind: "tool",
    line: n === 7 ? `Bash git push https://${secret}@github.com/acme/app` : `Bash step ${n}`,
  },
});

it("pairs, streams a job, and replays what the dashboard missed after its socket drops", async () => {
  const { origin } = dashboard;
  const cookie = await signIn(origin);
  const daemonId = await pair({
    home,
    dashboardUrl: origin,
    name: "build-box",
    pollMs: 50,
    showCode: (code) => void approve(origin, cookie, code),
  });

  const store = Store.open(join(home, "store.db"));
  store.upsertWorker(worker);
  const link = startLink({ store, home, dashboardUrl: origin });
  try {
    link.enqueue({
      type: "job.upsert",
      job: { id: job, requestedBy: AgentId.parse("grok"), worker: worker.id, task: "ship it", dir: "/repo", state: "working" },
    });
    for (let n = 1; n <= 20; n++) link.enqueue(event(n));
    await link.acked(link.enqueue(event(21)));

    await dashboard.server.getWorker().evictDurableObject("OWNER", { name: "owner", webSockets: "close" });
    for (let n = 22; n <= 40; n++) link.enqueue(event(n));
    await link.acked(link.enqueue(event(41)));
  } finally {
    link.close();
    store.close();
  }

  const events = (await (await fetch(`${origin}/api/events?daemon=${daemonId}&job=${job}`, { headers: { cookie } })).json()) as {
    id: string;
    line: string;
  }[];
  expect(events.map((e) => e.id)).toEqual(Array.from({ length: 41 }, (_, i) => `evt-${i + 1}`));
  expect(events[6]?.line).toBe("Bash git push https://[masked GitHub token]@github.com/acme/app");

  const state = (await (await fetch(`${origin}/api/state`, { headers: { cookie } })).json()) as {
    daemons: { id: string; name: string; version: string }[];
    workers: { daemon: string; id: string }[];
  };
  expect(state.daemons.find((d) => d.id === daemonId)).toMatchObject({ name: "build-box", version: "0.0.0" });
  expect(state.workers).toEqual([expect.objectContaining({ daemon: daemonId, id: "claude-max" })]);
  const floor = await fetch(`${origin}/api/floor`, { headers: { cookie } });
  expect(floor.status).toBe(200);
  const html = await floor.text();
  expect(html).toContain("ship it");
  expect(html).toContain("Bash step 41");
  expect(html).not.toContain(secret);
});

it("follows committed store writes and resumes its cursor after a link restart", async () => {
  const secondHome = mkdtempSync(join(tmpdir(), "pw-feed-"));
  const store = Store.open(join(secondHome, "store.db"));
  const cookie = await signIn(dashboard.origin);
  const daemonId = await pair({ home: secondHome, dashboardUrl: dashboard.origin, pollMs: 20,
    showCode: (code) => void approve(dashboard.origin, cookie, code) });
  let link = startLink({ store, home: secondHome, dashboardUrl: dashboard.origin, followStore: true });
  const read = async () => (await (await fetch(`${dashboard.origin}/api/events?daemon=${daemonId}&job=daemon`, { headers: { cookie } })).json()) as { id: string }[];
  const wait = async (count: number) => {
    for (let i = 0; i < 200; i++) {
      if ((await read()).length === count) return;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error("store change did not reach dashboard");
  };
  const append = (id: string) => store.appendEvent({ id: EventId.parse(id), job: JobId.parse("daemon"), at: new Date(), kind: "message", line: "root changed" });
  try {
    append("root-1");
    await wait(1);
    link.close();
    append("root-2");
    append("root-2");
    link = startLink({ store, home: secondHome, dashboardUrl: dashboard.origin, followStore: true });
    await wait(2);
    expect((await read()).map((e) => e.id)).toEqual(["root-1", "root-2"]);
  } finally {
    link.close();
    store.close();
    rmSync(secondHome, { recursive: true, force: true });
  }
});

it("reports re-pair instructions on revocation and on startup with the old key", async () => {
  const { origin } = dashboard;
  const cookie = await signIn(origin);
  const options = { home, dashboardUrl: origin, pollMs: 50, showCode: (code: string) => void approve(origin, cookie, code) };
  const daemon = await pair(options);
  const store = Store.open(join(home, "store.db"));
  const errors: unknown[] = [];
  const start = () => startLink({ home, dashboardUrl: origin, store, onError: error => errors.push(error) });
  let link = start();
  try {
    await link.acked(link.enqueue(event(1)));
    const closed = link.acked(Number.MAX_SAFE_INTEGER);
    const rejected = expect(closed).rejects.toThrow(`pitwall pair ${origin}`);
    await fetch(origin + "/pair/revoke", { method: "POST", headers: { origin, cookie }, body: new URLSearchParams({ daemon, confirm: "revoke" }) });
    await rejected;
    link.close();
    link = start();
    await expect(link.acked(link.enqueue(event(2)))).rejects.toThrow("Re-pair");
    expect(errors).toHaveLength(2);
    link.close();
    await pair(options);
    link = start();
    await link.acked(link.enqueue(event(3)));
  } finally {
    link.close();
    store.close();
  }
});

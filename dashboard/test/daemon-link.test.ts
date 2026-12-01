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
});

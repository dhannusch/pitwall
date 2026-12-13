import { DISMISS_UNTRACKED_FEATURE } from "@pitwall/protocol";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openLink, ownerStorage, pairDaemon, signIn, startDashboard, type Dashboard, type LinkSocket } from "./harness.ts";

let dashboard: Dashboard, origin: string, cookie: string;
beforeAll(async () => { dashboard = await startDashboard(); origin = dashboard.origin; cookie = await signIn(origin); });
afterAll(() => dashboard?.server.close());
const query = (daemon: string, job = "same") => new URLSearchParams({ daemon, job });
const request = (path: string, daemon: string, method = "GET", headers: Record<string, string> = {}) => fetch(`${origin}${path}?${query(daemon)}`, { method, headers: { cookie, ...headers } });
async function seeded(): Promise<{ daemonId: string; key: string; link: LinkSocket }> {
  const pair = await pairDaemon(origin, cookie);
  const link = await openLink(origin, pair.key); await link.next();
  link.send({ type: "job.upsert", seq: 1, job: { id: "same", requestedBy: "test", worker: "claude", task: "Run `printf hello` <script>bad</script>", dir: "/repo", state: "working" } });
  await link.next();
  return { ...pair, link };
}
function viewer(daemon: string): { ws: WebSocket; opened: Promise<void>; next: () => Promise<unknown>; closed: Promise<void> } {
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/api/job/transcript?${query(daemon)}`, { headers: { cookie, origin } });
  const frames: unknown[] = [], waiting: ((frame: unknown) => void)[] = [];
  ws.onmessage = ({ data }) => { const frame: unknown = JSON.parse(String(data)); const take = waiting.shift(); if (take) take(frame); else frames.push(frame); };
  return { ws, opened: new Promise((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("viewer failed")); }), next: () => frames.length ? Promise.resolve(frames.shift()) : new Promise(resolve => waiting.push(resolve)), closed: new Promise(resolve => { ws.onclose = () => resolve(); }) };
}

it("requires an owner session and same-origin stop, and keeps jobs scoped by computer", async () => {
  const { daemonId, link } = await seeded();
  try {
    expect((await fetch(`${origin}/job?${query(daemonId)}`)).status).toBe(401);
    expect((await request("/job", "wrong-computer")).status).toBe(404);
    const page = await request("/job", daemonId);
    const html = await page.text();
    expect(html).toContain("Activity replay"); expect(html).toContain("<code>printf hello</code>");
    expect(html).not.toContain("<script>bad</script>");
    expect((await request("/api/job/stop", daemonId, "POST")).status).toBe(403);
    expect((await request("/api/job/stop", daemonId, "POST", { origin: "https://elsewhere.test" })).status).toBe(403);
  } finally { await link.close(); }
});

it("retries the same pending stop after reconnect and acknowledges only that command", async () => {
  const { daemonId, key, link } = await seeded();
  expect((await request("/api/job/stop", daemonId, "POST", { origin })).status).toBe(202);
  const command = await link.next() as { type: string; seq: number; job: string };
  expect(command.type).toBe("job.stop");
  expect((await request("/api/job/stop", daemonId, "POST", { origin })).status).toBe(202);
  expect(await link.next()).toEqual(command);
  await link.close();
  const reconnected = await openLink(origin, key); await reconnected.next();
  expect(await reconnected.next()).toEqual(command);
  reconnected.send({ type: "ack", upTo: command.seq }); await reconnected.next();
  const storage = await ownerStorage(dashboard);
  expect(await storage.exec("SELECT * FROM job_commands WHERE daemon = ?", daemonId)).toEqual([]);
  await reconnected.close();
  expect((await request("/api/job/stop", daemonId, "POST", { origin })).status).toBe(503);
});

it("dismisses an idle external session from the floor after the daemon updates it", async () => {
  const { daemonId, link } = await seeded();
  const job = { id: "same", requestedBy: "codex_exec", worker: "codex", task: "External session",
    dir: "/repo", state: "idle", untracked: true };
  try {
    link.send({ type: "hello", seq: 2, daemonId, version: "test", workers: [], features: [DISMISS_UNTRACKED_FEATURE] });
    await link.next();
    link.send({ type: "job.upsert", seq: 3, job });
    await link.next();
    expect(await (await request("/api/job/view", daemonId)).text()).toContain("data-dismiss");
    expect(await (await fetch(origin + "/api/floor", { headers: { cookie } })).text()).toContain("External session");

    expect((await request("/api/job/stop", daemonId, "POST", { origin })).status).toBe(202);
    expect(await link.next()).toMatchObject({ type: "job.stop", job: "same" });
    link.send({ type: "job.upsert", seq: 4, job: { ...job, dismissed: true } });
    await link.next();
    expect(await (await fetch(origin + "/api/floor", { headers: { cookie } })).text()).not.toContain("External session");
    expect(await (await request("/api/job/view", daemonId)).text()).toContain("Dismissed from job lists.");
    expect((await request("/api/job/stop", daemonId, "POST", { origin })).status).toBe(200);
  } finally { await link.close(); }
});

it("forwards transcript only to its matching live viewer without putting text in storage", async () => {
  const { daemonId, link } = await seeded();
  const view = viewer(daemonId); await view.opened;
  const command = await link.next() as { stream: string };
  const marker = "TRANSCRIPT_ONLY_" + randomUUID();
  link.send({ type: "transcript.data", stream: randomUUID(), job: "same", text: "wrong viewer", done: false });
  link.send({ type: "transcript.data", stream: command.stream, job: "same", text: marker, done: false });
  expect(await view.next()).toMatchObject({ text: marker });
  const storage = await ownerStorage(dashboard);
  for (const table of ["jobs", "events", "messages", "job_commands", "daemons"]) expect(JSON.stringify(await storage.exec(`SELECT * FROM ${table}`))).not.toContain(marker);
  view.ws.close(); await view.closed;
  expect(await link.next()).toMatchObject({ type: "transcript.close", stream: command.stream });
  await link.close();
});

it("replays the thread and result diff with worker-controlled text escaped", async () => {
  const { daemonId, link } = await seeded();
  const at = "2026-12-01T12:00:00.000Z";
  link.send({ type: "event.append", seq: 2, event: { id: "action", job: "same", at, kind: "tool", line: "Run `npm test` <script>bad</script>" } }); await link.next();
  link.send({ type: "message.append", seq: 3, message: { id: "question", job: "same", at, from: { worker: "same" }, kind: "question", body: "Use `<img src=x onerror=bad>`?" } }); await link.next();
  link.send({ type: "job.upsert", seq: 4, job: { id: "same", requestedBy: "test", worker: "claude", task: "Completed task", dir: "/repo", state: "completed", result: { summary: "Changed `file.ts`", files: ["<svg>.ts"], diff: "+<script>diff</script>" } } }); await link.next();
  const html = await (await request("/api/job/view", daemonId)).text();
  expect(html).toContain("<code>npm test</code>");
  expect(html).toContain("&lt;img src=x onerror=bad&gt;");
  expect(html).toContain("+&lt;script&gt;diff&lt;/script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("data-stop");
  await link.close();
});

it("keeps two viewers isolated and stops forwarding after sign-out", async () => {
  const one = await seeded(), two = await seeded();
  const a = viewer(one.daemonId), b = viewer(two.daemonId);
  await Promise.all([a.opened, b.opened]);
  const ac = await one.link.next() as { stream: string };
  const bc = await two.link.next() as { stream: string };
  one.link.send({ type: "transcript.data", stream: bc.stream, job: "same", text: "other computer", done: false });
  one.link.send({ type: "transcript.data", stream: ac.stream, job: "same", text: "first", done: false });
  two.link.send({ type: "transcript.data", stream: bc.stream, job: "same", text: "second", done: false });
  expect(await a.next()).toMatchObject({ text: "first" });
  expect(await b.next()).toMatchObject({ text: "second" });
  const storage = await ownerStorage(dashboard);
  await storage.exec("DELETE FROM sessions");
  one.link.send({ type: "transcript.data", stream: ac.stream, job: "same", text: "after sign out", done: false });
  await a.closed;
  expect(await one.link.next()).toMatchObject({ type: "transcript.close", stream: ac.stream });
  b.ws.close(); await b.closed;
  await Promise.all([one.link.close(), two.link.close()]);
});

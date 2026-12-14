import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_KEY,
  approve,
  claim,
  openLink,
  ownerStorage,
  pairDaemon,
  signIn,
  startDashboard,
  startPairing,
  upgradeStatus,
  type Dashboard,
} from "./harness.ts";

let dashboard: Dashboard;
let origin: string;
let cookie: string;

beforeAll(async () => {
  dashboard = await startDashboard();
  origin = dashboard.origin;
  cookie = await signIn(origin);
});

afterAll(() => dashboard?.server.close());

const get = (path: string, headers: Record<string, string> = {}) => fetch(`${origin}${path}`, { headers });

describe("sign-in", () => {
  it("serves the floor and its refresh only to the owner", async () => {
    expect((await get("/api/floor")).status).toBe(401);
    const page = await get("/", { cookie });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(page.headers.get("referrer-policy")).toBe("strict-origin");
    expect(await page.text()).toContain("Job monitor");
    const fragment = await get("/api/floor", { cookie });
    expect(fragment.headers.get("cache-control")).toBe("no-store");
    expect(await fragment.text()).toContain("Pair a computer");
  });
  it("makes links only for the admin key", async () => {
    const asked = (key: string) => fetch(`${origin}/api/sign-in-link`, { method: "POST", headers: { authorization: `Bearer ${key}` } });
    expect((await asked("not-the-admin-key-at-all-0000")).status).toBe(401);
    expect((await fetch(`${origin}/api/sign-in-link`, { method: "POST" })).status).toBe(401);
    expect((await asked(ADMIN_KEY)).status).toBe(403);
  });

  it("spends a link once, only on a press from Pitwall's own page", async () => {
    const made = await fetch(`${origin}/api/access/link`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({request:crypto.randomUUID()}) });
    const { url } = (await made.json()) as { url: string };
    const press = (headers: Record<string, string>) => fetch(url, { method: "POST", headers, redirect: "manual" });

    expect((await get(new URL(url).pathname)).status).toBe(200);
    expect((await get(new URL(url).pathname)).status).toBe(200);
    expect((await press({})).status).toBe(403);
    expect((await press({ origin: "https://evil.example" })).status).toBe(403);

    const signedIn = await press({ origin });
    expect(signedIn.status).toBe(303);
    const session = signedIn.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    expect((await get("/api/state", { cookie: session })).status).toBe(200);

    expect((await press({ origin })).status).toBe(410);
    expect((await get(new URL(url).pathname)).status).toBe(410);
  });

  it("keeps owner pages and data behind a session", async () => {
    expect((await get("/api/state")).status).toBe(401);
    expect((await get("/pair")).status).toBe(401);
    expect((await approve(origin, "", "ABCD-EFGH")).status).toBe(401);
  });
});

describe("pairing", () => {
  it("gives the daemon a key once the owner types its code, and only once", async () => {
    const pairing = await startPairing(origin);
    expect(pairing.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await claim(origin, pairing.claim)).status).toBe(202);

    const approved = await approve(origin, cookie, pairing.code.toLowerCase().replace("-", " "));
    expect(approved.status).toBe(200);
    expect(await approved.text()).toContain("Paired build-box");

    const first = await claim(origin, pairing.claim);
    expect(first.status).toBe(200);
    const { key } = (await first.json()) as { key: string };
    expect(await upgradeStatus(origin, { authorization: `Bearer ${key}` })).toBe(101);

    expect((await claim(origin, pairing.claim)).status).toBe(410);
    const again = await approve(origin, cookie, pairing.code);
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("already used");
  });

  it("refuses a code after it expires", async () => {
    const pairing = await startPairing(origin);
    const storage = await ownerStorage(dashboard);
    await storage.exec("UPDATE pairings SET expires_at = ? WHERE expires_at > ?", Date.now() - 1, Date.now());

    const late = await approve(origin, cookie, pairing.code);
    expect(late.status).toBe(400);
    expect(await late.text()).toContain("expired");
    expect((await claim(origin, pairing.claim)).status).toBe(410);
  });

  it("refuses a code no daemon asked for", async () => {
    const res = await approve(origin, cookie, "ZZZZ-ZZZZ");
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("No worker computer is waiting");
  });
});

describe("daemon link", () => {
  it("refuses a WebSocket without a valid key", async () => {
    const { key } = await pairDaemon(origin, cookie);
    expect(await upgradeStatus(origin, {})).toBe(401);
    expect(await upgradeStatus(origin, { authorization: "Bearer not-a-daemon-key" })).toBe(401);
    expect(await upgradeStatus(origin, { authorization: `Bearer ${key}x` })).toBe(401);
    expect(await upgradeStatus(origin, { authorization: `Bearer ${key}` })).toBe(101);
  });

  const job = { id: "job-1", requestedBy: "grok", worker: "claude-max", task: "add a test", dir: "/repo", state: "working" };
  const event = (seq: number, id: string) => ({
    type: "event.append",
    seq,
    event: { id, job: "job-1", at: "2026-11-30T19:00:00.000Z", kind: "tool", line: `Bash npm test (${id})` },
  });
  const eventIds = async (daemonId: string) => {
    const res = await get(`/api/events?daemon=${daemonId}&job=job-1`, { cookie });
    return ((await res.json()) as { id: string }[]).map((e) => e.id);
  };

  it("migrates paired and revoked computers without changing which keys work", async () => {
    const active = await pairDaemon(origin, cookie);
    const revoked = await pairDaemon(origin, cookie);
    const sql = await ownerStorage(dashboard);
    await sql.exec("DROP VIEW paired_daemons");
    await sql.exec("ALTER TABLE daemons DROP COLUMN revoked_at");
    await sql.exec("UPDATE daemons SET key_hash = 'revoked:' || id WHERE id = ?", revoked.daemonId);
    await sql.exec("CREATE VIEW paired_daemons AS SELECT * FROM daemons WHERE key_hash NOT LIKE 'revoked:%'");
    await dashboard.server.getWorker().evictDurableObject("OWNER", { name: "owner", webSockets: "close" });
    expect(await upgradeStatus(origin, { authorization: `Bearer ${active.key}` })).toBe(101);
    expect(await upgradeStatus(origin, { authorization: `Bearer ${revoked.key}` })).toBe(401);
    expect(await (await get("/api/state", { cookie })).json()).toMatchObject({
      daemons: expect.arrayContaining([
        expect.objectContaining({ id: active.daemonId, revoked: false }),
        expect.objectContaining({ id: revoked.daemonId, revoked: true }),
      ]),
    });
    expect(await (await get("/pair", { cookie })).text()).not.toContain(revoked.daemonId);
  });

  it("revokes a hibernating link, clears stops and accepts only a new pairing", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const page = await (await get("/pair", { cookie })).text();
    expect(page).toContain(`name="daemon" value="${daemonId}"`);
    expect(page).toContain("Confirm revocation");
    const revoke = (headers: Record<string, string>, confirm = "revoke") =>
      fetch(origin + "/pair/revoke", { method: "POST", headers, body: new URLSearchParams({ daemon: daemonId, confirm }) });
    expect((await revoke({ origin })).status).toBe(401);
    expect((await revoke({ cookie })).status).toBe(403);
    expect((await revoke({ cookie, origin: "https://other.example" })).status).toBe(403);
    expect((await revoke({ cookie, origin }, "")).status).toBe(400);

    const link = await openLink(origin, key);
    await link.next();
    link.send({ type: "job.upsert", seq: 1, job });
    await link.next();
    const stop = () => fetch(`${origin}/api/job/stop?daemon=${daemonId}&job=${job.id}`, { method: "POST", headers: { cookie, origin } });
    expect((await stop()).status).toBe(202);
    expect(await link.next()).toMatchObject({ type: "job.stop" });
    await dashboard.server.getWorker().evictDurableObject("OWNER", { name: "owner", webSockets: "hibernate" });
    expect(await (await revoke({ cookie, origin })).text()).toContain("pitwall pair");
    expect(await link.closed).toBe(4001);
    expect((await stop()).status).toBe(404);
    const state = await (await get("/api/state", { cookie })).json();
    expect(state).toMatchObject({ daemons: expect.arrayContaining([
      expect.objectContaining({ id: daemonId, name: "build-box", revoked: true, connected: false }),
    ]) });
    expect(await (await get("/api/floor", { cookie })).text()).toContain("build-box · Revoked");
    expect(await (await get(`/job?daemon=${daemonId}&job=${job.id}`, { cookie })).text()).toContain("Revoked");
    const publish = await fetch(`${origin}/api/job/publish?daemon=${daemonId}&job=${job.id}`, { method: "POST", headers: { cookie, origin } });
    expect(publish.status).toBe(404);
    const reconnect = () => upgradeStatus(origin, { authorization: `Bearer ${key}` });
    expect(await reconnect()).toBe(401);
    await dashboard.server.getWorker().evictDurableObject("OWNER", { name: "owner", webSockets: "close" });
    expect(await reconnect()).toBe(401);
    expect(await (await ownerStorage(dashboard)).exec("SELECT seq FROM job_commands WHERE daemon = ?", daemonId)).toEqual([]);
    const fresh = await pairDaemon(origin, cookie);
    expect(fresh.daemonId).not.toBe(daemonId);
    const replacement = await openLink(origin, fresh.key);
    await replacement.next();
    expect((await revoke({ cookie, origin })).status).toBe(200);
    expect(await reconnect()).toBe(401);
    replacement.send({ type: "job.upsert", seq: 1, job });
    expect(await replacement.next()).toEqual({ type: "ack", upTo: 1 });
    await replacement.close();
  });

  it("stores a replayed event once after a reconnect", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);

    let link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });
    link.send({ type: "job.upsert", seq: 1, job });
    link.send(event(2, "evt-a"));
    expect([await link.next(), await link.next()]).toEqual([{ type: "ack", upTo: 1 }, { type: "ack", upTo: 2 }]);
    await link.close();

    link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 2 });
    link.send(event(2, "evt-a"));
    expect(await link.next()).toEqual({ type: "ack", upTo: 2 });
    link.send(event(3, "evt-a"));
    expect(await link.next()).toEqual({ type: "ack", upTo: 3 });
    await link.close();

    expect(await eventIds(daemonId)).toEqual(["evt-a"]);
  });

  it("never lets a replayed message overwrite what came after it", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    let link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });
    link.send({ type: "job.upsert", seq: 1, job });
    link.send({ type: "job.upsert", seq: 2, job: { ...job, state: "completed" } });
    expect([await link.next(), await link.next()]).toEqual([{ type: "ack", upTo: 1 }, { type: "ack", upTo: 2 }]);
    await link.close();

    link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 2 });
    link.send({ type: "job.upsert", seq: 1, job });
    expect(await link.next()).toEqual({ type: "ack", upTo: 2 });
    await link.close();

    const state = (await (await get("/api/state", { cookie })).json()) as { jobs: { daemon: string; state: string }[] };
    expect(state.jobs.filter((j) => j.daemon === daemonId).map((j) => j.state)).toEqual(["completed"]);
  });

  it("keeps a link open while the Durable Object hibernates", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });
    link.send(event(1, "evt-before"));
    expect(await link.next()).toEqual({ type: "ack", upTo: 1 });

    await dashboard.server.getWorker().evictDurableObject("OWNER", { name: "owner", webSockets: "hibernate" });

    link.send(event(2, "evt-after"));
    expect(await link.next()).toEqual({ type: "ack", upTo: 2 });
    await link.close();
    expect(await eventIds(daemonId)).toEqual(["evt-before", "evt-after"]);
  });

  it("acks a frame it can't read so the frames after it still arrive", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });
    link.send({ type: "event.append", seq: 1, event: { id: "evt-bad", kind: "shout" } });
    link.send(event(2, "evt-good"));
    expect([await link.next(), await link.next()]).toEqual([{ type: "ack", upTo: 1 }, { type: "ack", upTo: 2 }]);
    await link.close();
    expect(await eventIds(daemonId)).toEqual(["evt-good"]);
  });
});

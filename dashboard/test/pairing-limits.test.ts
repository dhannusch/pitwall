import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approve, claim, makeInvite, ownerStorage, postJson, signIn, startDashboard, type Dashboard } from "./harness.ts";

let dashboard: Dashboard;
let origin: string;
let cookie: string;

beforeAll(async () => {
  dashboard = await startDashboard();
  origin = dashboard.origin;
  cookie = await signIn(origin);
});

afterAll(() => dashboard?.server.close());

const sql = async <T>(query: string, ...args: (string | number)[]) =>
  (await (await ownerStorage(dashboard)).exec(query, ...args)) as T[];

// Each test starts with fresh limit counters, no waiting requests and no invites, so any one
// of them passes on its own.
beforeEach(async () => {
  await sql("DELETE FROM access_limits WHERE id LIKE 'pair-%'");
  await sql("DELETE FROM pairings WHERE claimed_at IS NULL");
  await sql("DELETE FROM pair_invites");
});

const limitRows = () => sql<{ id: string; attempts: number }>("SELECT id, attempts FROM access_limits WHERE id LIKE 'pair-%' ORDER BY id");
const sourceRows = async () => (await limitRows()).filter((r) => r.id.startsWith("pair-source:")).length;
const allAttempts = async () => (await limitRows()).find((r) => r.id === "pair-all")?.attempts ?? 0;

let addresses = 0;
/** A fresh source address, as Cloudflare would report it. */
const address = () => `198.51.100.${++addresses}`;

const start = (from: string, body: Record<string, string> = {}) =>
  fetch(`${origin}/pair/start`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": from },
    body: JSON.stringify({ name: "box", ...body }),
  });

const started = async (res: Response) => {
  expect(res.status).toBe(201);
  return (await res.json()) as { code: string; claim: string };
};

const refusal = async (res: Response) => {
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe("600");
  return ((await res.json()) as { error: string }).error;
};

const pairPage = () => fetch(`${origin}/pair`, { headers: { cookie } }).then((r) => r.text());
const cancel = (form: Record<string, string>, headers: Record<string, string> = { origin, cookie }) =>
  fetch(`${origin}/pair/cancel`, { method: "POST", headers, body: new URLSearchParams(form) });
const pendingIds = async () => [...(await pairPage()).matchAll(/name="id" value="([0-9a-f-]+)"/g)].map((m) => m[1]!);

/** Pairs through an invite and returns the daemon's key response. */
async function pairWithInvite(name: string) {
  const pairing = await started(await postJson(`${origin}/pair/start`, { name, invite: await makeInvite(origin, cookie) }));
  expect((await approve(origin, cookie, pairing.code)).status).toBe(200);
  const paired = await claim(origin, pairing.claim);
  expect(paired.status).toBe(200);
  return pairing;
}

describe("public pairing pool", () => {
  it("fills at ten waiting requests, and owner invites still pair", async () => {
    const waiting = [];
    for (let i = 0; i < 10; i++) waiting.push(await started(await start(address())));
    const counted = await limitRows();
    expect(await allAttempts()).toBe(10);
    expect(await sourceRows()).toBe(10);
    // A start refused for a full pool counts against neither limit.
    expect(await refusal(await start(address()))).toContain("Too many computers are waiting");
    expect(await limitRows()).toEqual(counted);

    await pairWithInvite("owner-box");
    expect(await pairPage()).toContain("Public request");

    // Canceling one frees its slot and ends that request for the computer.
    const ids = await pendingIds();
    expect(ids).toHaveLength(10);
    expect((await cancel({ id: ids[0]! })).status).toBe(200);
    expect(await pendingIds()).toHaveLength(9);
    const gone = (await Promise.all(waiting.map(async (p) => (await claim(origin, p.claim)).status))).filter((s) => s === 410);
    expect(gone).toHaveLength(1);
    await started(await start(address()));

    // Only the signed-in owner, from a Pitwall page, can cancel.
    expect((await cancel({ all: "1" }, { cookie })).status).toBe(403);
    expect((await cancel({ all: "1" }, { origin })).status).toBe(401);
    const all = await cancel({ all: "1" });
    expect(await all.text()).toContain("Canceled 10 pairing requests.");
    expect(await pendingIds()).toHaveLength(0);
    for (const p of waiting) expect((await claim(origin, p.claim)).status).toBe(410);
    expect(await (await cancel({ id: ids[1]! })).text()).toContain("That request already ended.");
  });
});

describe("pairing invites", () => {
  it("work once", async () => {
    const invite = await makeInvite(origin, cookie);
    await started(await start(address(), { invite }));
    const again = await start(address(), { invite });
    expect(again.status).toBe(403);
    expect(((await again.json()) as { error: string }).error).toContain("not valid");
    expect((await start(address(), { invite: "u".repeat(32) })).status).toBe(403);
    await cancel({ all: "1" });
  });

  it("are made only by the signed-in owner, five open at a time", async () => {
    expect((await fetch(`${origin}/pair/invite`, { method: "POST", headers: { cookie } })).status).toBe(403);
    expect((await fetch(`${origin}/pair/invite`, { method: "POST", headers: { origin } })).status).toBe(401);
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await makeInvite(origin, cookie));
    const sixth = await fetch(`${origin}/pair/invite`, { method: "POST", headers: { origin, cookie } });
    expect(sixth.status).toBe(429);
    expect(await sixth.text()).not.toContain("PITWALL_PAIR_INVITE=");
    // An expired invite is refused and purged when the next one is made.
    await sql("UPDATE pair_invites SET expires_at = ? WHERE used_at IS NULL", Date.now() - 1);
    expect((await start(address(), { invite: made[0]! })).status).toBe(403);
    expect(await sql("SELECT hash FROM pair_invites")).toEqual([]);
    made.length = 0;
    for (let i = 0; i < 5; i++) made.push(await makeInvite(origin, cookie));
    await sql("UPDATE pair_invites SET expires_at = ? WHERE used_at IS NULL", Date.now() - 1);
    const fresh = await makeInvite(origin, cookie);
    expect(await sql("SELECT hash FROM pair_invites")).toHaveLength(1);
    made.length = 0;
    made.push(fresh);
    for (let i = 0; i < 4; i++) made.push(await makeInvite(origin, cookie));
    // Spending one makes room for another.
    await started(await start(address(), { invite: made.shift()! }));
    made.push(await makeInvite(origin, cookie));
    // Invited requests hold at most five owner slots. Canceling frees them.
    for (const invite of made.slice(0, 4)) await started(await start(address(), { invite }));
    expect(await refusal(await start(address(), { invite: made[4]! }))).toContain("Too many computers are waiting");
    await cancel({ all: "1" });
    await started(await start(address(), { invite: made[4]! }));
    await cancel({ all: "1" });
  });
});

describe("public pairing limits", () => {
  it("limit each source address, and refused starts count against nothing", async () => {
    const busy = address();
    for (let i = 0; i < 5; i++) await started(await start(busy));
    for (let i = 0; i < 3; i++) expect(await refusal(await start(busy))).toContain("Too many pairing requests");
    expect(await allAttempts()).toBe(5);
    await started(await start(address()));
    expect(await allAttempts()).toBe(6);
    expect(await sourceRows()).toBe(2);
  });

  it("accept exactly 30 starts from all sources together, then refuse until the window ends", async () => {
    for (let i = 1; i <= 30; i++) {
      await started(await start(address()));
      // Keep the public pool from filling, so only the rate limit can refuse.
      if (i % 10 === 0) await cancel({ all: "1" });
    }
    expect(await allAttempts()).toBe(30);
    expect(await sourceRows()).toBe(30);

    // New sources are refused and leave no rows behind.
    for (let i = 0; i < 5; i++) expect(await refusal(await start(address()))).toContain("Too many pairing requests");
    expect(await allAttempts()).toBe(30);
    expect(await sourceRows()).toBe(30);

    // Owner invites still pair.
    await pairWithInvite("owner-box-2");

    // When the window ends the counters are purged and starts are accepted again.
    await sql("UPDATE access_limits SET reset_at = ? WHERE id LIKE 'pair-%'", Date.now() - 1);
    await started(await start(address()));
    expect(await limitRows()).toEqual([
      { id: "pair-all", attempts: 1 },
      { id: expect.stringMatching(/^pair-source:[0-9a-f]{64}$/), attempts: 1 },
    ]);
  });
});

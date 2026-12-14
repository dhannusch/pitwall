import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLink, ownerStorage, pairDaemon, signIn, startDashboard, type Dashboard } from "./harness.ts";

let dashboard: Dashboard, origin: string, cookie: string;
beforeAll(async () => { dashboard = await startDashboard(); origin = dashboard.origin; cookie = await signIn(origin); });
afterAll(() => dashboard?.server.close());

const skill = {
  name: "pdf", description: "Reads PDFs.", digest: "d".repeat(64), files: 3, bytes: 2048,
  source: { repo: "anthropics/skills", path: "skills/pdf", commit: "a".repeat(40) },
};
const body = {
  instructions: "Run the tests.\nSay what changed.",
  skills: [skill],
  mcpServers: [{ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"] }],
  defaults: { claude: { model: "opus", permissions: "bypass" }, codex: { permissions: "workspace-write" } },
};
const status = {
  revision: 1, applied: 1, checkedAt: "2026-12-03T12:00:00.000Z",
  tools: {
    claude: { version: "2.1.104", model: { value: "Sonnet 4.6", from: "Claude Code default" }, effort: null, models: [] },
    codex: { version: "0.172.0", model: { value: "gpt-6.1-sol", from: "~/.codex/config.toml" }, effort: null, models: [] },
  },
  items: [{ item: "instructions", tool: "codex", state: "edited", path: "~/.pitwall/loadout/codex/AGENTS.md", text: "Run the tests.\nBe brief.\nSay what changed." }],
};

const post = (path: string, payload: unknown, headers: Record<string, string> = { origin }) =>
  fetch(`${origin}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });
const save = (daemon: string, base: number, restore: string[] = []) => post("/api/loadout/save", { daemon, base, loadout: body, restore });
const resolution = (daemon: string, request: string) =>
  fetch(`${origin}/api/loadout/resolution?${new URLSearchParams({ daemon, request })}`, { headers: { cookie } });

describe("saving a loadout", () => {
  it("returns 404 for management requests after revocation", async () => {
    const { daemonId: daemon } = await pairDaemon(origin, cookie);
    const revoke = await fetch(origin + "/pair/revoke", {
      method: "POST", headers: { cookie, origin }, body: new URLSearchParams({ daemon, confirm: "revoke" }),
    });
    expect(revoke.status).toBe(200);
    expect((await save(daemon, 0)).status).toBe(404);
    expect((await post("/api/loadout/resolve", { daemon, url: "https://github.com/anthropics/skills/tree/main/skills/pdf" })).status).toBe(404);
    expect((await post("/api/loadout/tool-update", { daemon, command: { action: "automatic", enabled: true } })).status).toBe(404);
    expect((await post("/api/logins/command", { daemon, tool: "codex", action: "check" })).status).toBe(404);
  });

  it("raises the revision and sends it to the connected computer, again on every reconnect", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });

    const first = await save(daemonId, 0);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ revision: 1 });
    expect(await link.next()).toEqual({ type: "loadout.apply", seq: 1, loadout: { ...body, revision: 1 }, restore: [] });

    const second = await save(daemonId, 1, ["instructions"]);
    expect(await second.json()).toEqual({ revision: 2 });
    expect(await link.next()).toMatchObject({ type: "loadout.apply", loadout: { revision: 2 }, restore: ["instructions"] });
    await link.close();

    const again = await openLink(origin, key);
    expect(await again.next()).toEqual({ type: "ack", upTo: 0 });
    expect(await again.next()).toMatchObject({ type: "loadout.apply", loadout: { revision: 2 }, restore: ["instructions"] });
    await again.close();
  });

  it("refuses a save from a stale page and keeps the newer one", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    expect((await save(daemonId, 0)).status).toBe(200);
    await link.next();

    const stale = await save(daemonId, 0, ["instructions"]);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: expect.stringContaining("another page") });
    await link.close();

    const again = await openLink(origin, key);
    await again.next();
    expect(await again.next()).toMatchObject({ type: "loadout.apply", loadout: { revision: 1 }, restore: [] });
    await again.close();
  });

  it("saves nothing while the computer is offline", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const offline = await save(daemonId, 0);
    expect(offline.status).toBe(503);
    expect(await offline.json()).toEqual({ error: expect.stringContaining("offline") });

    const link = await openLink(origin, key);
    expect(await link.next()).toEqual({ type: "ack", upTo: 0 });
    // The next frame is the ack for this status, so no saved loadout was sent on connect.
    link.send({ type: "loadout.status", seq: 1, status });
    expect(await link.next()).toEqual({ type: "ack", upTo: 1 });
    expect(await (await save(daemonId, 0)).json()).toEqual({ revision: 1 });
    await link.close();
  });

  it("refuses unknown computers, invalid loadouts, other origins, large bodies and signed-out callers", async () => {
    const { daemonId } = await pairDaemon(origin, cookie);
    expect((await save("no-such-computer", 0)).status).toBe(404);
    const invalid = await post("/api/loadout/save", { daemon: daemonId, base: 0, loadout: { ...body, mcpServers: [{ name: "a b", command: "x", args: [] }] }, restore: [] });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Use letters, digits, dashes and underscores." });
    expect((await post("/api/loadout/save", { daemon: daemonId, base: 0, loadout: body, restore: [] }, { origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await post("/api/loadout/save", { daemon: daemonId, base: 0, loadout: body, restore: [] }, {})).status).toBe(403);
    const large = await post("/api/loadout/save", { daemon: daemonId, base: 0, loadout: { ...body, instructions: "x".repeat(300_000) }, restore: [] });
    expect(large.status).toBe(413);
    const signedOut = await fetch(`${origin}/api/loadout/save`, { method: "POST", headers: { origin }, body: "{}" });
    expect(signedOut.status).toBe(401);
  });
});

describe("resolving a skill", () => {
  it("asks the computer and hands its answer to the page", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const url = "https://github.com/anthropics/skills/tree/main/skills/pdf";
    expect((await post("/api/loadout/resolve", { daemon: daemonId, url })).status).toBe(503);

    const link = await openLink(origin, key);
    await link.next();
    const started = await post("/api/loadout/resolve", { daemon: daemonId, url });
    expect(started.status).toBe(202);
    const { request } = (await started.json()) as { request: string };
    expect(await link.next()).toEqual({ type: "loadout.resolve", seq: 1, request, url });
    expect(await (await resolution(daemonId, request)).json()).toEqual({ state: "pending" });

    link.send({ type: "loadout.resolved", seq: 1, request, result: { ok: true, skill } });
    expect(await link.next()).toEqual({ type: "ack", upTo: 1 });
    expect(await (await resolution(daemonId, request)).json()).toEqual({ state: "done", result: { ok: true, skill } });

    const { daemonId: other } = await pairDaemon(origin, cookie);
    expect((await resolution(other, request)).status).toBe(404);

    const added = await post("/api/loadout/view", { daemon: daemonId, edit: { op: "add-skill", request } });
    expect(added.status).toBe(200);
    const html = await added.text();
    expect(html).toMatch(/<article class="item pending" data-row="skill:pdf"/);
    expect(html).toContain("Will install");
    expect(html).toContain("pinned aaaaaaa");
    expect((await post("/api/loadout/view", { daemon: other, edit: { op: "add-skill", request } })).status).toBe(422);
    await link.close();
  });
});

const unescape = (text: string) =>
  text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

describe("the Loadout page", () => {
  it("shows what the computer reported, and renders edits to the page's draft", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    await save(daemonId, 0);
    await link.next();
    link.send({ type: "loadout.status", seq: 1, status });
    await link.next();

    const page = await fetch(`${origin}/loadout?daemon=${daemonId}`, { headers: { cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Edited here");
    expect(html).toContain("~/.pitwall/loadout/codex/AGENTS.md");
    expect(html).toContain('<span class="m" aria-hidden="true">+</span><span class="t"><span class="sr-only">Added: </span>Be brief.</span>');
    expect(html).toContain("2.1.104");
    expect(html).toContain("Keep for both tools");
    // Nothing to save or apply, so the save bar stays out of the way.
    expect(html).not.toContain('id="save"');

    const draft: unknown = JSON.parse(unescape(html.match(/data-draft="([^"]*)"/)![1]!));
    expect(draft).toEqual({ base: 1, loadout: body, restore: [] });
    const kept = await post("/api/loadout/view", { daemon: daemonId, draft, edit: { op: "keep", tool: "codex" } });
    expect(kept.status).toBe(200);
    const after = await kept.text();
    expect(after).not.toContain("Keep for both tools");
    expect(after).toMatch(/<article class="item pending" data-row="instructions"/);

    const invalid = await post("/api/loadout/view", { daemon: daemonId, draft, edit: { op: "add-server", name: "two words", command: "npx", args: "" } });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({ error: "Use letters, digits, dashes and underscores." });
    const stale = await post("/api/loadout/view", { daemon: daemonId, draft: { ...(draft as object), base: 0 } });
    expect(stale.status).toBe(409);

    expect((await fetch(`${origin}/loadout?daemon=no-such-computer`, { headers: { cookie } })).status).toBe(404);
    expect((await fetch(`${origin}/loadout?daemon=${daemonId}`)).status).toBe(401);
    await link.close();
  });
});

it("answers setup snapshot requests, including replayed requests, without granting restore", async () => {
  const { daemonId, key } = await pairDaemon(origin, cookie);
  const link = await openLink(origin, key);
  try {
    await link.next(); // connection ack
    const request = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    link.send({ type: "loadout.request", seq: 1, request });
    expect(await link.next()).toMatchObject({ type: "loadout.snapshot", request, loadout: { revision: 0 } });
    expect(await link.next()).toEqual({ type: "ack", upTo: 1 });
    expect((await save(daemonId, 0, ["instructions"])).status).toBe(200);
    await link.next(); // normal loadout.apply
    link.send({ type: "loadout.request", seq: 1, request });
    const replay = await link.next();
    expect(replay).toMatchObject({ type: "loadout.snapshot", request, loadout: { revision: 1 } });
    expect(replay).not.toHaveProperty("restore");
    expect(await link.next()).toEqual({ type: "ack", upTo: 1 });
  } finally { await link.close(); }
});

it("shows updates and sends an allowlisted request only for the same-origin owner", async () => {
  const { daemonId, key } = await pairDaemon(origin, cookie);
  const link = await openLink(origin, key);
  try {
    await link.next();
    const path = "/api/loadout/tool-update";
    const command = { action: "update", tool: "codex", current: "0.172.0", latest: "0.177.4" };
    const request = { daemon: daemonId, command };
    expect((await post(path, request)).status).toBe(409);
    link.send({ type: "loadout.status", seq: 1, status: { ...status, toolUpdates: {
      automatic: false, tools: { codex: { state: "available", current: command.current, latest: command.latest, method: "npm", canUpdate: true } },
    } } });
    await link.next();
    const page = await fetch(`${origin}/loadout?daemon=${daemonId}`, { headers: { cookie } });
    expect(await page.text()).toContain("0.172.0 → 0.177.4");
    expect((await post(path, request, { origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await post(path, request, { origin, cookie: "" })).status).toBe(401);
    expect((await post(path, { ...request, command: { ...command, args: ["anything"] } })).status).toBe(400);
    expect((await post(path, request)).status).toBe(202);
    expect(await link.next()).toEqual({ type: "tool.update", seq: 1, command });
    const automatic = { action: "automatic", enabled: true };
    expect((await post(path, { daemon: daemonId, command: automatic })).status).toBe(202);
    expect(await link.next()).toEqual({ type: "tool.update", seq: 1, command: automatic });
  } finally { await link.close(); }
});

describe("a computer that restarts", () => {
  const offline = "is offline. Showing what it last reported.";
  const view = async (daemon: string) => (await post("/api/loadout/view", { daemon })).text();
  const lastSeen = async (daemon: string) =>
    (await (await ownerStorage(dashboard)).exec<{ last_seen_at: number }>("SELECT last_seen_at FROM daemons WHERE id = ?", daemon))[0]!.last_seen_at;

  it("is not called offline for a short drop, is after the grace window, and recovers without a reload", async () => {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    const updates = { automatic: false, tools: {
      claude: { state: "queued", current: "2.1.332", latest: "2.1.346", method: "npm", canUpdate: true },
      codex: { state: "available", current: "0.172.0", latest: "0.174.0", method: "npm", canUpdate: true },
    } };
    link.send({ type: "worker.update", seq: 1, worker: { id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [] } });
    link.send({ type: "job.upsert", seq: 2, job: { id: "job-1", requestedBy: "grok", worker: "claude", task: "Fix it", dir: "/tmp/x", state: "working" } });
    link.send({ type: "loadout.status", seq: 3, status: { ...status, toolUpdates: updates } });
    for (let i = 0; i < 3; i++) await link.next();
    expect(await view(daemonId)).toContain("Waiting for 1 job to finish");

    const before = await lastSeen(daemonId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await link.close();
    for (let i = 0; i < 100 && await lastSeen(daemonId) === before; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    // Within the grace window the page and the job list still show the computer as online.
    expect(await view(daemonId)).not.toContain(offline);
    const floor = await (await fetch(`${origin}/api/floor`, { headers: { cookie } })).text();
    expect(floor).toMatch(new RegExp(`data-computer="${daemonId}" data-name="[^"]*" data-connected="true"`));

    // After it, the page says so and keeps the Update control, disabled with the reason.
    await (await ownerStorage(dashboard)).exec("UPDATE daemons SET last_seen_at = ? WHERE id = ?", Date.now() - 16_000, daemonId);
    const away = await view(daemonId);
    expect(away).toContain(offline);
    expect(away).toContain("Available when your computer is online.");

    // The page's next refresh after the computer reconnects clears the banner.
    const again = await openLink(origin, key);
    await again.next();
    expect(await view(daemonId)).not.toContain(offline);
    await again.close();
  });
});

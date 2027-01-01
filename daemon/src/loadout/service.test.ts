import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { authoredDigest, LoadoutSkill, AgentId, JobId, WorkerId, emptyLoadout, type Loadout, type LoadoutStatus, type Resolution, type ToolProbe } from "@pitwall/protocol";
import { Store } from "../store/store.ts";
import { sha256 } from "./package.ts";
import { packageDir } from "./apply.ts";
import { fakeGithub, repo, tarball } from "./fixtures/github.ts";
import { resolveSkill } from "./github.ts";
import { LoadoutService } from "./service.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

const probe: ToolProbe = { version: "2.1.104", model: { value: "Sonnet 4.6", from: "Claude Code default" }, effort: { value: "High", from: "Claude Code default" }, models: [] };
const request = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const url = "https://github.com/acme/skills/tree/main/skills/release-checks";

function daemon(checkMs = 60_000) {
  const home = mkdtempSync(join(tmpdir(), "pitwall-loadout-service-"));
  const store = Store.open(join(home, "store.db"));
  const github = fakeGithub(tarball(repo));
  const service = new LoadoutService({ store, home, jobsDir: join(home, "jobs"), fetch: github, probe: async () => ({ claude: probe, codex: { ...probe, version: "0.172.0" } }), checkMs });
  cleanup.push(() => {
    void service.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const sent = () => store.changesAfter(0, 10_000).map((change) => change.message);
  const statuses = () => sent().flatMap((m): LoadoutStatus[] => (m.type === "loadout.status" ? [m.status] : []));
  const resolutions = () => sent().flatMap((m): Resolution[] => (m.type === "loadout.resolved" ? [m.result] : []));
  const apply = (loadout: Loadout, restore: ("instructions" | `skill:${string}`)[] = []) => {
    service.handle({ type: "loadout.apply", seq: 1, loadout, restore });
    return service.idle();
  };
  return { home, store, github, service, statuses, resolutions, apply };
}

const states = (status: LoadoutStatus | undefined) => Object.fromEntries((status?.items ?? []).map((i) => [`${i.item}/${i.tool}`, i.state]));

describe("loadout service", () => {
  it("installs verified authored text in the managed package without downloading anything", async () => {
    const d = daemon();
    d.service.start();
    const created = new Date().toISOString();
    const source = {
      agent: "bot", grant: request, created, updated: created,
      content: "---\nname: checks\ndescription: Run checks\n---\nCheck it.",
      files: [{ path: "refs/check.txt", content: "Check ✓" }],
    };
    const digest = await authoredDigest(source, async data => sha256(data));
    const skill = LoadoutSkill.parse({ name: "checks", description: "Run checks", source, digest, files: 2, bytes: 64 });
    await d.apply({ ...emptyLoadout, revision: 1, skills: [skill] });
    const dir = join(d.home, "loadout", packageDir(skill));
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toBe(source.content);
    expect(readFileSync(join(dir, "refs/check.txt"), "utf8")).toBe("Check ✓");
    expect(states(d.statuses().at(-1))).toMatchObject({ "skill:checks/claude": "synced", "skill:checks/codex": "synced" });
    const corrupt = { ...skill, digest: "a".repeat(64) };
    await d.apply({ ...emptyLoadout, revision: 2, skills: [corrupt] });
    expect(existsSync(join(d.home, "loadout", packageDir(corrupt)))).toBe(false);
    expect(states(d.statuses().at(-1))["skill:checks/claude"]).toBe("failed");
    expect(d.github.urls).toEqual([]);
  });

  it("applies a save, reports progress and the result, and reports nothing new when the same save comes again", async () => {
    const d = daemon();
    d.service.start();
    const skill = await resolveSkill(d.github, url);
    const loadout: Loadout = { ...emptyLoadout, revision: 1, instructions: "Run the checks.", skills: [skill] };
    await d.apply(loadout);
    const all = d.statuses();
    expect(all.some((s) => s.progress?.total === 3)).toBe(true);
    const last = all.at(-1)!;
    expect(last).toMatchObject({ revision: 1, applied: 1, tools: { claude: { version: "2.1.104" }, codex: { version: "0.172.0" } } });
    expect(last.progress).toBeUndefined();
    expect(states(last)).toEqual({ "instructions/claude": "synced", "instructions/codex": "synced", "skill:release-checks/claude": "synced", "skill:release-checks/codex": "synced" });
    expect(last.items.find((i) => i.tool === "codex" && i.item === "instructions")?.path).toMatch(/loadout\/codex\/AGENTS\.md$/);

    const downloads = d.github.urls.filter((u) => u.includes("codeload")).length;
    await d.apply(loadout);
    expect(d.github.urls.filter((u) => u.includes("codeload")).length).toBe(downloads);
    expect(d.statuses().at(-1)).toMatchObject({ revision: 1, applied: 1 });
  });

  it("keeps the newer revision when an older save arrives late", async () => {
    const d = daemon();
    await d.apply({ ...emptyLoadout, revision: 3, instructions: "three" });
    await d.apply({ ...emptyLoadout, revision: 2, instructions: "two" });
    expect(d.statuses().at(-1)).toMatchObject({ revision: 3, applied: 3 });
  });

  it("finds a hand edit between saves and reports its text", async () => {
    const d = daemon(20);
    d.service.start();
    await d.apply({ ...emptyLoadout, revision: 1, instructions: "Run the checks.\n" });
    writeFileSync(join(d.home, "loadout/codex/AGENTS.md"), "Run the checks.\nKeep replies short.\n");
    for (let i = 0; i < 100 && states(d.statuses().at(-1))["instructions/codex"] !== "edited"; i++) await sleep(20);
    const last = d.statuses().at(-1)!;
    expect(states(last)).toMatchObject({ "instructions/claude": "synced", "instructions/codex": "edited" });
    expect(last.items.find((i) => i.state === "edited")?.text).toBe("Run the checks.\nKeep replies short.\n");
  });

  it("answers a skill lookup with the pinned skill or the reason it was refused", async () => {
    const d = daemon();
    d.service.handle({ type: "loadout.resolve", seq: 1, request, url });
    d.service.handle({ type: "loadout.resolve", seq: 1, request, url: "https://example.com/not-github" });
    for (let i = 0; i < 100 && d.resolutions().length < 2; i++) await sleep(10);
    const [good, bad] = [d.resolutions().find((r) => r.ok), d.resolutions().find((r) => !r.ok)];
    expect(good).toMatchObject({ ok: true, skill: { name: "release-checks", source: { repo: "acme/skills", path: "skills/release-checks" } } });
    expect(bad).toEqual({ ok: false, error: "Only public https://github.com folder URLs are supported." });
  });

  it("keeps a dropped package while a job that pinned it can still run", async () => {
    const d = daemon();
    const skill = await resolveSkill(d.github, url);
    await d.apply({ ...emptyLoadout, revision: 1, skills: [skill] });
    const id = JobId.parse("job-1");
    d.store.upsertWorker({ id: WorkerId.parse("claude"), tool: "claude", plan: "max", login: "ok", limits: [] });
    d.store.createJob({ id, requestedBy: AgentId.parse("grok"), worker: WorkerId.parse("claude"), task: "t", dir: "/w" });
    d.store.updateJob(id, { move: "start" });
    mkdirSync(join(d.home, "jobs", id), { recursive: true });
    const setup = await d.service.setup("claude", join(d.home, "jobs", id));
    expect(setup.plugin).toBeDefined();

    await d.apply({ ...emptyLoadout, revision: 2 });
    expect(existsSync(join(d.home, "loadout", packageDir(skill)))).toBe(true);
    d.store.updateJob(id, { move: "fail" });
    await d.apply({ ...emptyLoadout, revision: 3 });
    expect(existsSync(join(d.home, "loadout", packageDir(skill)))).toBe(false);
  });

  it("refuses a package that is not the one the owner saw", async () => {
    const d = daemon();
    const skill = await resolveSkill(d.github, url);
    await d.apply({ ...emptyLoadout, revision: 1, skills: [{ ...skill, digest: "0".repeat(64) }] });
    const last = d.statuses().at(-1)!;
    expect(last).toMatchObject({ applied: 0, error: "One item could not be installed." });
    expect(last.items[0]).toMatchObject({ state: "failed", detail: expect.stringMatching(/not the one shown/) });
  });
});

describe("setup synchronization", () => {
  it("waits for the matching dashboard snapshot and applies it before setup continues", async () => {
    const d = daemon();
    const syncing = d.service.sync();
    const message = d.store.changesAfter(0).map(c => c.message).find(m => m.type === "loadout.request");
    if (!message || message.type !== "loadout.request") throw new Error("No snapshot request");
    d.service.handle({ type: "loadout.snapshot", seq: 1, request: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", loadout: { ...emptyLoadout, revision: 1, instructions: "wrong" } });
    await d.service.idle();
    expect(d.service.status().revision).toBe(0);
    d.service.handle({ type: "loadout.snapshot", seq: 1, request: message.request, loadout: { ...emptyLoadout, revision: 1, instructions: "Use the saved setup." } });
    await syncing;
    expect(d.service.status()).toMatchObject({ revision: 1, applied: 1 });
    expect(d.service.status().items.every(item => item.state === "synced")).toBe(true);
  });

  it("never restores hand edits during setup and refuses an older dashboard revision", async () => {
    const d = daemon();
    await d.apply({ ...emptyLoadout, revision: 2, instructions: "saved" });
    const file = join(d.home, "loadout/codex/AGENTS.md");
    writeFileSync(file, "owner edit");
    const syncing = d.service.sync();
    const requests = d.store.changesAfter(0).map(c => c.message).filter(m => m.type === "loadout.request");
    const message = requests.at(-1)!;
    if (message.type !== "loadout.request") throw new Error("No snapshot request");
    d.service.handle({ type: "loadout.snapshot", seq: 1, request: message.request, loadout: { ...emptyLoadout, revision: 2, instructions: "saved" } });
    await syncing;
    expect(d.service.status().items.find(item => item.tool === "codex")?.state).toBe("edited");
    const older = d.service.sync();
    const next = d.store.changesAfter(0).map(c => c.message).filter(m => m.type === "loadout.request").at(-1)!;
    if (next.type !== "loadout.request") throw new Error("No snapshot request");
    d.service.handle({ type: "loadout.snapshot", seq: 1, request: next.request, loadout: emptyLoadout });
    await expect(older).rejects.toThrow(/older Loadout/);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentId, JobId, PUBLISH_FEATURE, WorkerId, type Job } from "@pitwall/protocol";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { PublishCommands } from "../../daemon/src/publish-commands.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { JobView } from "../src/ui/job/model.ts";
import { renderPublish } from "../src/ui/job/render.ts";
import { approve, openLink, ownerStorage, pairDaemon, signIn, startDashboard, type Dashboard, type LinkSocket } from "./harness.ts";

const worker = { id: WorkerId.parse("claude-max"), tool: "claude" as const, plan: "max" as const, login: "ok" as const, limits: [] };
const finished: Job = { id: JobId.parse("ship"), requestedBy: AgentId.parse("grok"), worker: worker.id, task: "Ship it", dir: "/repo", state: "completed",
  result: { summary: "Done", files: ["a.ts"], branch: "pitwall/ship" } };
const prUrl = "https://github.com/owner/repo/pull/42";

describe("renderPublish", () => {
  const view = (job: Partial<Job> = {}, publish: Partial<JobView["publish"]> = {}, connected = true) =>
    renderPublish({ job: { ...finished, ...job }, daemon: { id: "d", name: "box", connected }, publish: { supported: true, state: "idle", ...publish } });

  it("links a GitHub pull request in a new tab without an opener", () => {
    const html = view({ pr: { url: prUrl, number: 42 } });
    expect(html).toContain(`href="${prUrl}"`);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Pull request #42 ↗");
    expect(html).not.toContain("data-publish");
    expect(view({ pr: { url: prUrl } })).toContain("Pull request ↗");
  });

  it.each(["http://github.com/owner/repo/pull/42", "https://github.invalid/owner/repo/pull/42", "https://evil.test/owner/repo/pull/42",
    "https://user:pw@github.com/owner/repo/pull/42"])("never links %s", (url) => {
    const html = view({ pr: { url, number: 42 } });
    expect(html).not.toContain("href=");
    expect(html).not.toContain("data-publish");
  });

  it("offers Open PR for a finished job with a branch", () => {
    expect(view()).toMatch(/<button type="button" class="primary" data-publish>Open PR<\/button>/);
    expect(view({ state: "input-required" })).toContain("data-publish");
    expect(view({ state: "failed" })).toContain("data-publish");
  });

  it("offers nothing for a busy, untracked or branchless job", () => {
    expect(view({ state: "working" })).toBe("");
    expect(view({ state: "submitted" })).toBe("");
    expect(view({ untracked: true })).toBe("");
    expect(view({ result: { summary: "Done", files: [] } })).toBe("");
    expect(view({ result: undefined })).toBe("");
  });

  it("disables the button while offline or while a request is pending", () => {
    expect(view({}, {}, false)).toContain("data-publish disabled");
    expect(view({}, {}, false)).toContain("Reconnect this computer");
    const pending = view({}, { state: "pending" });
    expect(pending).toContain('data-publish disabled aria-busy="true"');
    expect(pending).toContain("Opening pull request…");
  });

  it("shows the daemon's coded message, escaped, after a failure", () => {
    const html = view({}, { state: "failed", error: { code: "gh_signed_out", message: "gh is not signed in <b>now</b>." } });
    expect(html).toContain('data-publish-error="gh_signed_out"');
    expect(html).toContain("gh is not signed in &lt;b&gt;now&lt;/b&gt;.");
    expect(html).toContain("data-publish>Open PR");
  });

  it("asks for an update when the daemon cannot publish", () => {
    const html = view({}, { supported: false });
    expect(html).toContain("Update Pitwall on this computer to open pull requests here.");
    expect(html).not.toContain("data-publish");
  });

  it("defaults to unsupported when the view has no publish state", () => {
    const parsed = JobView.parse({ daemon: { id: "d", name: "box", connected: true }, worker: null, job: finished, events: [], messages: [] });
    expect(parsed.publish).toEqual({ supported: false, state: "idle" });
  });
});

describe("the Open PR route", () => {
  let dashboard: Dashboard, origin: string, cookie: string, home: string;
  beforeAll(async () => {
    dashboard = await startDashboard(); origin = dashboard.origin; cookie = await signIn(origin);
    home = mkdtempSync(join(tmpdir(), "pitwall-publish-"));
  });
  afterAll(async () => { await dashboard?.server.close(); rmSync(home, { recursive: true, force: true }); });

  const query = (daemon: string) => new URLSearchParams({ daemon, job: finished.id });
  const post = (daemon: string, headers: Record<string, string> = { cookie, origin }) => fetch(`${origin}/api/job/publish?${query(daemon)}`, { method: "POST", headers });
  const page = async (daemon: string) => (await fetch(`${origin}/api/job/view?${query(daemon)}`, { headers: { cookie } })).text();

  async function daemon(features?: string[]): Promise<{ daemonId: string; link: LinkSocket; seq: () => number }> {
    const { daemonId, key } = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key); await link.next();
    let seq = 0;
    link.send({ type: "hello", seq: ++seq, daemonId, version: "0.2.1", workers: [worker], ...(features ? { features } : {}) }); await link.next();
    link.send({ type: "job.upsert", seq: ++seq, job: finished }); await link.next();
    return { daemonId, link, seq: () => ++seq };
  }

  /** The next frame the dashboard sends, after proving with an ack that nothing else came first. */
  async function nothingSent(link: LinkSocket, seq: number) {
    link.send({ type: "transcript.chunk", seq, job: finished.id, text: "" });
    expect(await link.next()).toEqual({ type: "ack", upTo: seq });
  }

  it("requires the owner's session and a same-origin request", async () => {
    const { daemonId, link } = await daemon([PUBLISH_FEATURE]);
    try {
      expect((await post(daemonId, {})).status).toBe(401);
      expect((await post(daemonId, { origin })).status).toBe(401);
      expect((await post(daemonId, { cookie })).status).toBe(403);
      expect((await post(daemonId, { cookie, origin: "https://elsewhere.test" })).status).toBe(403);
      expect((await fetch(`${origin}/api/job/publish?${query(daemonId)}`, { headers: { cookie } })).status).toBe(405);
      expect((await post("other-computer")).status).toBe(404);
    } finally { await link.close(); }
  });

  it("never sends the command to a daemon that did not announce publishing", async () => {
    const { daemonId, link, seq } = await daemon();
    try {
      expect(await page(daemonId)).toContain("Update Pitwall on this computer to open pull requests here.");
      const response = await post(daemonId);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Update Pitwall on this computer to open pull requests here." });
      await nothingSent(link, seq());
    } finally { await link.close(); }
  });

  it("sends one request for repeated clicks, shows a coded failure, then the pull request", async () => {
    const { daemonId, link, seq } = await daemon([PUBLISH_FEATURE]);
    try {
      expect(await page(daemonId)).toContain("data-publish>Open PR");
      expect((await post(daemonId)).status).toBe(202);
      const first = await link.next() as { type: string; job: string; request: string };
      expect(first).toMatchObject({ type: "job.publish", job: finished.id });
      expect((await post(daemonId)).status).toBe(202);
      await nothingSent(link, seq());
      expect(await page(daemonId)).toContain("aria-busy");

      const failed = seq();
      link.send({ type: "publish.result", seq: failed, request: first.request, job: finished.id, result: { ok: false, error: { code: "gh_signed_out", message: "gh is not signed in to github.com." } } });
      await link.next();
      expect(await page(daemonId)).toContain("gh is not signed in to github.com.");

      expect((await post(daemonId)).status).toBe(202);
      const second = await link.next() as { request: string };
      expect(second.request).not.toBe(first.request);
      // A late answer to the first click changes nothing.
      link.send({ type: "publish.result", seq: seq(), request: first.request, job: finished.id, result: { ok: false, error: { code: "pr_failed", message: "old" } } });
      await link.next();
      expect(await page(daemonId)).toContain("aria-busy");

      link.send({ type: "job.upsert", seq: seq(), job: { ...finished, pr: { url: prUrl, number: 42 } } }); await link.next();
      link.send({ type: "publish.result", seq: seq(), request: second.request, job: finished.id, result: { ok: true, pr: { url: prUrl, number: 42 } } }); await link.next();
      const html = await page(daemonId);
      expect(html).toContain(`href="${prUrl}"`);
      expect(html).not.toContain("data-publish");
      const again = await post(daemonId);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ ok: true, pr: { url: prUrl, number: 42 } });
      await nothingSent(link, seq());
      const storage = await ownerStorage(dashboard);
      expect(await storage.exec("SELECT * FROM job_publishes WHERE daemon = ?", daemonId)).toEqual([]);
    } finally { await link.close(); }
  });

  it("refuses a busy job and an offline computer", async () => {
    const { daemonId, link, seq } = await daemon([PUBLISH_FEATURE]);
    link.send({ type: "job.upsert", seq: seq(), job: { ...finished, state: "working" } }); await link.next();
    expect((await post(daemonId)).status).toBe(409);
    link.send({ type: "job.upsert", seq: seq(), job: finished }); await link.next();
    await link.close();
    expect((await post(daemonId)).status).toBe(503);
  });

  it("reaches publishJob through a real daemon link and syncs the pull request back", async () => {
    const daemonId = await pair({ home, dashboardUrl: origin, name: "build-box", pollMs: 50, showCode: (code) => void approve(origin, cookie, code) });
    const store = Store.open(join(home, "store.db"));
    store.upsertWorker(worker);
    const { state: _state, ...rest } = finished;
    store.createJob(rest);
    store.updateJob(finished.id, { move: "start" });
    store.updateJob(finished.id, { move: "complete", result: finished.result });
    const calls: string[] = [];
    const publishes = new PublishCommands({ store, publish: async (job) => {
      calls.push(job);
      store.updateJob(JobId.parse(job), { pr: { url: prUrl, number: 42 } });
      return { job_id: job, branch: `pitwall/${job}`, base: "main", pr_url: prUrl, pr_number: 42, created: true, pushed: true, warnings: [] };
    } });
    const link = startLink({ store, home, dashboardUrl: origin, followStore: true, onCommand: (message) => void publishes.handle(message) });
    try {
      for (let i = 0; i < 100 && !(await page(daemonId)).includes("data-publish>Open PR"); i++) await new Promise((r) => setTimeout(r, 50));
      expect((await post(daemonId)).status).toBe(202);
      for (let i = 0; i < 100 && !(await page(daemonId)).includes(prUrl); i++) await new Promise((r) => setTimeout(r, 50));
      expect(await page(daemonId)).toContain(`href="${prUrl}"`);
      expect(calls).toEqual([finished.id]);
    } finally {
      link.close();
      await publishes.close();
      store.close();
    }
  });
});

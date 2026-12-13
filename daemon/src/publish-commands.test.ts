import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { JobId } from "@pitwall/protocol";
import { PitwallError } from "./cli/wire.ts";
import { PublishCommands } from "./publish-commands.ts";
import type { PublishResult } from "./publish.ts";
import { Store } from "./store/store.ts";

let store: Store, home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "pw-publish-cmd-")); store = Store.open(join(home, "store.db")); });
afterEach(() => { store.close(); rmSync(home, { recursive: true, force: true }); });

const command = (job = "job-1") => ({ type: "job.publish" as const, seq: 1, job: JobId.parse(job), request: crypto.randomUUID() });
const published = (job: string): PublishResult => ({ job_id: job, branch: `pitwall/${job}`, base: "main", pr_url: "https://github.com/o/r/pull/7", pr_number: 7, created: true, pushed: true, warnings: [] });
const results = () => store.changesAfter(0).map((c) => c.message).filter((m) => m.type === "publish.result");

it("calls publishJob for the job and reports the pull request", async () => {
  const calls: string[] = [];
  const service = new PublishCommands({ store, publish: async (job) => { calls.push(job); return published(job); } });
  const message = command();
  expect(service.handle(message)).toBe(true);
  await service.close();
  expect(calls).toEqual(["job-1"]);
  expect(results()).toEqual([{ type: "publish.result", request: message.request, job: "job-1", result: { ok: true, pr: { url: "https://github.com/o/r/pull/7", number: 7 } } }]);
});

it("ignores other dashboard messages", () => {
  const service = new PublishCommands({ store, publish: async () => { throw new Error("not called"); } });
  expect(service.handle({ type: "job.stop", seq: 1, job: JobId.parse("job-1") })).toBe(false);
});

it("publishes once for a repeated request id and answers each repeat the same way", async () => {
  let runs = 0;
  const service = new PublishCommands({ store, publish: async (job) => { runs++; return published(job); } });
  const message = command();
  service.handle(message); service.handle(message);
  await service.close();
  service.handle(message);
  await service.close();
  expect(runs).toBe(1);
  expect(results()).toHaveLength(2);
  expect(results()[0]).toEqual(results()[1]);
});

it("returns coded errors with their fixed message", async () => {
  const service = new PublishCommands({ store, publish: async () => { throw new PitwallError("gh_signed_out", "gh is not signed in to github.com. The owner signs in with gh auth login, then publishes again."); } });
  service.handle(command());
  await service.close();
  expect(results()[0]).toMatchObject({ result: { ok: false, error: { code: "gh_signed_out", message: expect.stringContaining("gh auth login") } } });
});

it("never forwards the text of an unexpected error", async () => {
  const secret = "ghp_" + "S".repeat(40);
  const service = new PublishCommands({ store, publish: async () => { throw new Error(`git said ${secret}`); } });
  service.handle(command());
  await service.close();
  const data = JSON.stringify(store.changesAfter(0));
  expect(data).not.toContain(secret);
  expect(results()[0]).toMatchObject({ result: { ok: false, error: { code: "internal" } } });
});

it("masks secrets in coded messages and reports a URL it cannot read as internal", async () => {
  const secret = "ghp_" + "T".repeat(40);
  let fail = true;
  const service = new PublishCommands({ store, publish: async (job) => {
    if (fail) throw new PitwallError("push_failed", `refused ${secret}`);
    return { ...published(job), pr_url: "not a url" };
  } });
  service.handle(command()); await service.close();
  fail = false;
  service.handle(command()); await service.close();
  expect(JSON.stringify(store.changesAfter(0))).not.toContain(secret);
  expect(results().map((r) => r.type === "publish.result" && !r.result.ok && r.result.error.code)).toEqual(["push_failed", "internal"]);
});

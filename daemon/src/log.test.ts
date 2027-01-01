import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "./daemon.ts";
import type { Jobs } from "./jobs.ts";
import { createLog, type Log } from "./log.ts";
import type { Roots } from "./roots.ts";

// Every value is fake and built at run time so that no scanner mistakes this file for a leak.
const fake = "FakeOnly".repeat(5);
const keyLine = (edge: string) => `-----${edge} PRIVATE KEY-----`;
const cutKey = [keyLine("BEGIN"), fake, fake, fake].join("\n");
const cases: { name: string; text: string; secrets: string[]; expected: string }[] = [
  { name: "token", text: `push failed for ghp_${fake}`, secrets: [fake], expected: "push failed for [masked GitHub token]" },
  { name: "bearer header", text: `Authorization: Bearer ${fake}`, secrets: [fake], expected: "Authorization: Bearer [masked bearer token]" },
  { name: "password assignment", text: "password=fake-pass next", secrets: ["fake-pass"], expected: "password=[masked secret] next" },
  { name: "URL credentials", text: "fetch https://fake-user:fake-pass@example.test/repo failed", secrets: ["fake-user", "fake-pass"], expected: "fetch https://[masked URL credentials]@example.test/repo failed" },
  { name: "multiline text", text: `first\ntoken: fake-one\nsecret='fake two'\nlast`, secrets: ["fake-one", "fake two"], expected: "first\ntoken: [masked secret]\nsecret='[masked secret]'\nlast" },
  { name: "private key block", text: `read\n${cutKey}\n${keyLine("END")}\ndone`, secrets: [fake], expected: "read\n[masked private key]\ndone" },
  { name: "private key cut off at the end of a record", text: `read\n${cutKey}`, secrets: [fake], expected: "read\n[masked private key]" },
];

let dir: string;
let file: string;
let log: Log;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pw-log-"));
  file = join(dir, "daemon.log");
  log = createLog((line) => appendFileSync(file, `${line}\n`));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const written = () => readFileSync(file, "utf8");

describe("the daemon log", () => {
  it.each(cases)("masks a $name before writing", ({ text, secrets, expected }) => {
    log(text);
    expect(written().replace(/^\S+ /, "")).toBe(`${expected}\n`);
    for (const secret of secrets) expect(written()).not.toContain(secret);
  });

  it.each(cases)("masks a $name in an error message and stack", async ({ text, secrets }) => {
    const jobs = { get: () => { throw new Error(text); } } as unknown as Jobs;
    const response = await answer(jobs, JSON.stringify({ op: "status", job: "1" }), new AbortController().signal, log, {} as Roots);
    expect(response.ok).toBe(false);
    expect(written()).toContain("internal error: Error: ");
    // A key with no end line is masked to the end of the record, so that case has no stack left.
    if (!text.includes("BEGIN") || text.includes("END")) expect(written()).toMatch(/\n\s+at .*log\.test\.ts/);
    for (const secret of secrets) expect(written()).not.toContain(secret);
  });

  it("keeps the timestamp, ordinary text and existing labels unchanged", () => {
    const record = 'tool-update codex: {"code":1,"stderr":"_authToken=[masked]\\ntoken=[masked secret]"}';
    log("daemon 42 listening on /tmp/fake/pitwall.sock");
    log(record);
    const [first, second] = written().trimEnd().split("\n");
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z daemon 42 listening on \/tmp\/fake\/pitwall\.sock$/);
    expect(second!.replace(/^\S+ /, "")).toBe(record);
  });
});

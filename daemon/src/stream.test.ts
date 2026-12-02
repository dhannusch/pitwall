import { mkdtemp, mkdir, appendFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { AgentId, JobId, WorkerId, type TranscriptFrame } from "@pitwall/protocol";
import { Store } from "./store/store.ts";
import { remoteJobs, transcriptText } from "./stream.ts";

it("projects complete conversation and command output, leaving session metadata out", () => {
  expect(transcriptText({ type: "session_meta", payload: { message: "private metadata" } }, "codex")).toBe("");
  expect(transcriptText({ type: "assistant", message: { content: [{ type: "text", text: "full answer" }] } }, "claude")).toContain("full answer");
  expect(transcriptText({ type: "response_item", payload: { type: "function_call_output", output: "full output" } }, "codex")).toContain("full output");
  expect(transcriptText({ type: "response_item", payload: { type: "custom_tool_call", name: "shell", input: "printf hello" } }, "codex")).toContain("printf hello");
  expect(transcriptText({ type: "response_item", payload: { type: "custom_tool_call_output", output: [{ type: "text", text: "hello" }] } }, "codex")).toContain("Tool result\nhello");
  expect(transcriptText({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "private setup" }] } }, "codex")).toBe("");
});

describe("transient readers", () => {
  it("masks before framing, follows complete lines, and stops when disconnected", async () => {
    const home = await mkdtemp(join(tmpdir(), "pw-stream-"));
    const store = Store.open(join(home, "store.db"));
    const connection = new AbortController();
    const session = randomUUID();
    await mkdir(join(home, "projects", "repo"), { recursive: true });
    const file = join(home, "projects", "repo", session + ".jsonl");
    const job = JobId.parse("one");
    store.upsertWorker({ id: WorkerId.parse("claude"), tool: "claude", login: "ok", plan: "unknown", limits: [] });
    store.createJob({ id: job, requestedBy: AgentId.parse("test"), worker: WorkerId.parse("claude"), task: "test", dir: home, sessionId: session });
    const token = "sk-ant-" + "a".repeat(30);
    const line = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
    await writeFile(file, line("private transcript marker " + token) + "\n" + line("second line"));
    const frames: TranscriptFrame[] = [];
    const handler = remoteJobs({ store, jobs: { stop: async () => { throw new Error("unused"); } }, roots: { claude: join(home, "projects") }, pollMs: 5 });
    const reading = handler({ type: "transcript.open", seq: 1, job, stream: randomUUID() }, frame => { if (frame.type === "transcript.data") frames.push(frame); return true; }, connection.signal);
    try {
      for (let i = 0; i < 100 && !frames.length; i++) await sleep(5);
      expect(frames.map(f => f.text).join("")).toContain("[masked Anthropic key]");
      expect(frames.map(f => f.text).join("")).not.toContain(token);
      expect(frames.map(f => f.text).join("")).not.toContain("second line");
      await appendFile(file, "\n");
      for (let i = 0; i < 100 && frames.length < 2; i++) await sleep(5);
      expect(frames.map(f => f.text).join("")).toContain("second line");
      expect(JSON.stringify(store.listEvents(job))).not.toContain("private transcript marker");
    } finally {
      connection.abort(); await reading; store.close(); await rm(home, { recursive: true, force: true });
    }
  });
});

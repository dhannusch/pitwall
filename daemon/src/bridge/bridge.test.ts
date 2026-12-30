import { createHmac } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentId, BridgeCall, DashboardMessage, JobId, MessageId, WebhookNotice } from "@pitwall/protocol";
import { loadConfig, pitwallPaths } from "../config.ts";
import type { Driver, DriverEvent, DriverStart } from "../drivers/driver.ts";
import { connectorCommands } from "../daemon.ts";
import { Roots } from "../roots.ts";
import { Jobs } from "../jobs.ts";
import { Store } from "../store/store.ts";
import { Bridge } from "./bridge.ts";
import { signHubWebhook, signWebhook, verifyWebhook } from "./webhooks.ts";

class Worker implements Driver {
  stream = new Readable({ objectMode: true, read() {} });
  events: AsyncIterable<DriverEvent> = this.stream;
  sessionId = "session-1";
  input?: DriverStart;
  sent: string[] = [];
  async start(input: DriverStart) { this.input = input; }
  async send(text: string) { this.sent.push(text); }
  async interrupt() { this.stream.push({ type: "turn-end", outcome: "canceled", text: "" }); }
  async close() { this.stream.push(null); }
  end(text = "done") { this.stream.push({ type: "turn-end", outcome: "completed", text }); }
}
let home: string;
let store: Store;
let jobs: Jobs;
let bridge: Bridge;
let worker: Worker;
let id: string;
let paths: ReturnType<typeof pitwallPaths>;
const until = async (test: () => boolean) => {
  for (let i = 0; i < 300; i++) { if (test()) return; await sleep(10); }
  throw new Error("condition did not settle");
};
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "pw-bridge-"));
  paths = pitwallPaths({ PITWALL_HOME: home });
  mkdirSync(paths.jobs);
  writeFileSync(paths.config, JSON.stringify({ roots: [], askTimeoutSeconds: 0.05 }));
  store = Store.open(paths.store);
  worker = new Worker();
  jobs = new Jobs({ store, jobsDir: paths.jobs, config: () => loadConfig(paths.config), drivers: () => worker, mcpServers: (job) => bridge.servers(job) });
  bridge = new Bridge(store, paths, jobs, () => {});
  jobs.reconcile();
  id = (await jobs.run({ op: "run", task: "ask a question", agent: "grok", worker: "claude", wait: false })).id;
  await until(() => jobs.get(id).state === "working");
});
afterEach(async () => {
  await bridge.close();
  await jobs.close();
  await sleep(20);
  store.close();
  rmSync(home, { recursive: true, force: true });
});
const call = (kind: "ask" | "note", text = "JSON or YAML?", callId = "question-1") => BridgeCall.parse({
  job: id, key: worker.input!.mcpServers[0]!.env.PITWALL_BRIDGE_KEY, id: callId, kind, text,
});
const reply = (text = "Use YAML.", messageId = "answer-1") => bridge.reply({ op: "reply", job: id, text, agent: "grok", wait: false, messageId });

describe("worker bridge", () => {
  it("records each note once and refuses the wrong job key", async () => {
    await bridge.call(call("note", "working"), new AbortController().signal);
    await bridge.call(call("note", "working"), new AbortController().signal);
    expect(store.listMessages(jobs.get(id).id)).toHaveLength(1);
    await expect(bridge.call({ ...call("note"), key: "wrong" }, new AbortController().signal)).rejects.toMatchObject({ code: "bridge_denied" });
    await expect(bridge.call(call("note", "changed"), new AbortController().signal)).rejects.toMatchObject({ code: "message_conflict" });
    expect(bridge.inbox("other", 0).messages).toEqual([]);
    const inbox = bridge.inbox("grok", 0);
    expect(inbox.messages).toHaveLength(1);
    expect(bridge.inbox("grok", inbox.cursor).messages).toEqual([]);
  });

  it("returns a timely answer through the open tool without steering the worker", async () => {
    const waiting = bridge.call(call("ask"), new AbortController().signal);
    expect(jobs.get(id).state).toBe("input-required");
    await reply();
    expect(await waiting).toEqual({ answer: "Use YAML." });
    expect(jobs.get(id).state).toBe("working");
    expect(worker.sent).toEqual([]);
    await reply();
    expect(worker.sent).toEqual([]);
    expect(await bridge.call(call("ask"), new AbortController().signal)).toEqual({ answer: "Use YAML." });
    expect(store.listMessages(jobs.get(id).id)).toHaveLength(2);
    await expect(reply("Use JSON.")).rejects.toMatchObject({ code: "message_conflict" });
  });

  it("resumes after timeout once the old turn ends and keeps the question state until answered", async () => {
    expect(await bridge.call(call("ask"), new AbortController().signal)).toMatchObject({ waiting: true });
    expect(jobs.get(id).state).toBe("input-required");
    const answering = reply();
    await sleep(20);
    expect(worker.sent).toEqual([]);
    worker.end("waiting for the agent");
    await answering;
    expect(worker.sent).toEqual(["Answer to your question: Use YAML."]);
    expect(jobs.get(id).state).toBe("working");
    worker.end();
    expect((await jobs.settled(id)).state).toBe("completed");
    expect(store.listMessages(jobs.get(id).id).filter((m) => m.kind === "answer")).toHaveLength(1);
    // Two turns collect real filesystem changes. Give their subprocesses room under the full suite.
  }, 15_000);

  it("handles an answer after the worker has already ended its turn", async () => {
    await bridge.call(call("ask"), new AbortController().signal);
    worker.end("waiting");
    await until(() => jobs.get(id).result?.summary === "waiting");
    expect(jobs.get(id).state).toBe("input-required");
    await reply();
    expect(worker.sent).toHaveLength(1);
  });

  it("resumes the saved session after a daemon restart while waiting for input", async () => {
    const waiting = bridge.call(call("ask"), new AbortController().signal);
    await bridge.close();
    expect(await waiting).toMatchObject({ waiting: true });
    await jobs.close();
    worker = new Worker();
    jobs = new Jobs({ store, jobsDir: paths.jobs, config: () => loadConfig(paths.config), drivers: () => worker, mcpServers: (job) => bridge.servers(job) });
    bridge = new Bridge(store, paths, jobs, () => {});
    jobs.reconcile();
    await reply();
    await until(() => worker.input !== undefined);
    expect(worker.input!.sessionId).toBe("session-1");
    expect(worker.input!.task).toBe("Answer to your question: Use YAML.");
  });

  it("retries signed webhook notices with the same id after an HTTP failure", async () => {
    const received: { notice: WebhookNotice; valid: boolean; hubValid: boolean }[] = [];
    const secret = "fixture-webhook-secret-123456";
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const body = bytes.toString("utf8");
      const hub = createHmac("sha256", secret).update(bytes).digest("hex");
      received.push({
        notice: WebhookNotice.parse(JSON.parse(body)),
        valid: verifyWebhook(secret, String(req.headers["x-pitwall-timestamp"]), body, String(req.headers["x-pitwall-signature"])),
        hubValid: req.headers["x-hub-signature-256"] === `sha256=${hub}`,
      });
      res.writeHead(received.length === 1 ? 503 : 200).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as { port: number };
      writeFileSync(join(home, "agents.json"), JSON.stringify({ grok: { url: `http://127.0.0.1:${address.port}/wake`, secret } }));
      const claude = store.listWorkers().find(w => w.tool === "claude")!;
      store.upsertWorker({ ...claude, login: "ok", limits: [
        { window: "week", usedPercent: 100, resetsAt: new Date(Date.now() + 3600000) },
      ] });
      await bridge.call(call("note", "ready"), new AbortController().signal);
      await until(() => received.length >= 2);
      expect(received[0]!.notice).toEqual(received[1]!.notice);
      expect(received[0]!.notice.usage_warning).toMatchObject({
        windows: [{ worker: "claude", window: "week", threshold: 100 }],
      });
      expect(received.every((r) => r.valid && r.hubValid)).toBe(true);
      expect(store.listMessages(jobs.get(id).id)).toHaveLength(1);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it.each([undefined, "hiring-bot"])("routes a connector run and its terminal result with agent %s", async (bot) => {
    await jobs.stop(id);
    worker = new Worker();
    const connector = "connector:test-grant";
    const agent = bot ?? connector;
    const secret = "fixture-" + crypto.randomUUID();
    const notices: WebhookNotice[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      notices.push(WebhookNotice.parse(JSON.parse(Buffer.concat(chunks).toString())));
      res.writeHead(200).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("no receiver port");
      writeFileSync(join(home, "agents.json"), JSON.stringify({ [agent]: { url: `http://127.0.0.1:${address.port}/wake`, secret } }), { mode: 0o600 });
      // Unregistered agents' older rows must leave room for this notice.
      const backlog = store.database.prepare("INSERT INTO bridge_deliveries (id, agent, payload) VALUES (?, 'unregistered', '{}')");
      for (let i = 0; i < 20; i++) backlog.run(`old-${i}`);
      const roots = new Roots(paths, store);
      const commands = connectorCommands(jobs, roots, bridge, () => {});
      const remote = (command: unknown) => DashboardMessage.parse({
        type: "remote.request", seq: 1, request: crypto.randomUUID(), agent: connector, command,
      });
      const run = remote({ op: "run", worker: "claude", task: "Finish without a summary", agent: bot });
      commands.handle(run);
      await commands.close();
      commands.handle(run);
      expect(jobs.list().filter((item) => item.requestedBy === agent)).toHaveLength(1);
      const job = jobs.list().find((item) => item.requestedBy === agent);
      if (!job) throw new Error("connector job was not created");
      await until(() => jobs.get(job.id).state === "working");
      worker.end("");
      await until(() => notices.length === 1);
      const messages = store.listMessages(job.id);
      expect(messages).toMatchObject([{ kind: "result", from: { worker: job.id }, body: "Job completed." }]);
      expect(notices).toMatchObject([{ id: messages[0]?.id, job: job.id, agent, kind: "result" }]);
      expect(store.database.prepare("SELECT agent FROM bridge_deliveries WHERE id = ?").get(notices[0]!.id)).toEqual({ agent });

      const execute = async (command: unknown, source = connector) => {
        commands.handle(DashboardMessage.parse({ ...remote(command), agent: source }));
        await commands.close();
        return store.changesAfter(0).at(-1)?.message;
      };
      expect(await execute({ op: "status", job: job.id, agent: bot })).toMatchObject({
        result: { ok: true, result: { job_id: job.id, requested_by: agent } },
      });
      const missing = { result: { ok: false, error: { code: "job_not_found", message: `no job ${job.id}` } } };
      for (const command of [
        { op: "status", job: job.id },
        { op: "thread", job: job.id },
        { op: "reply", job: job.id, text: "Follow up" },
        { op: "stop", job: job.id },
        { op: "run", parent: job.id, task: "Child job" },
      ]) {
        expect(await execute({ ...command, agent: "other-bot" })).toMatchObject(missing);
        expect(await execute({ ...command, agent }, "connector:other")).toMatchObject(missing);
      }
      expect(jobs.get(job.id).state).toBe("completed");
      expect(store.listMessages(job.id)).toEqual(messages);
      expect(await execute({ op: "status", agent: bot })).toMatchObject({
        result: { ok: true, result: { jobs: [{ job_id: job.id }] } },
      });
      expect(await execute({ op: "status", agent: "other-bot" })).toMatchObject({
        result: { ok: true, result: { jobs: [] } },
      });
      expect(await execute({ op: "thread", agent: bot, job: job.id })).toMatchObject({
        result: { ok: true, result: { messages: [{ kind: "result" }] } },
      });
      expect(await execute({ op: "roots" })).toMatchObject({ result: { ok: true, result: { roots: [] } } });
      expect(await execute({ op: "inbox", agent }, "connector:other")).toMatchObject({
        result: { ok: true, result: { messages: [] } },
      });
      expect(await execute({ op: "inbox", agent: bot })).toMatchObject({
        result: { ok: true, result: { messages: [{ job_id: job.id, kind: "result" }] } },
      });
      expect(await execute({ op: "inbox", agent: "other-bot" })).toMatchObject({
        result: { ok: true, result: { messages: [] } },
      });

      worker = new Worker();
      expect(await execute({ op: "reply", job: job.id, text: "Follow up", agent: bot })).toMatchObject({
        result: { ok: true },
      });
      expect(store.listMessages(job.id)).toContainEqual(expect.objectContaining({
        from: { agent }, body: "Follow up",
      }));

      // A job that records no connection, such as one started before scoping, stays with its hiring agent.
      const legacy = store.createJob({ id: JobId.parse("job-1e9ac700"), requestedBy: AgentId.parse(agent), worker: job.worker, task: "Older job", dir: job.dir });
      expect(await execute({ op: "status", job: legacy.id, agent }, "connector:other")).toMatchObject({ result: { ok: true, result: { job_id: legacy.id } } });
      expect(await execute({ op: "thread", job: legacy.id, agent: "other-bot" })).toMatchObject({ result: { ok: false, error: { code: "job_not_found" } } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("refuses a reply id that belongs to another job", async () => {
    store.appendMessage({ id: MessageId.parse("other-answer"), job: JobId.parse("another-job"), from: { agent: AgentId.parse("grok") }, kind: "answer", body: "Use YAML.", at: new Date() });
    await expect(reply("Use YAML.", "other-answer")).rejects.toMatchObject({ code: "message_conflict" });
    expect(worker.sent).toEqual([]);
  });

  it("expires a disconnected tool and does not resume after stop", async () => {
    const signal = new AbortController();
    const waiting = bridge.call(call("ask"), signal.signal);
    signal.abort();
    expect(await waiting).toMatchObject({ waiting: true });
    await jobs.stop(id);
    await expect(reply()).rejects.toMatchObject({ code: "job_closed" });
    expect(worker.sent).toEqual([]);
  });
});

describe("webhook signatures", () => {
  it("matches the RFC 4231 HMAC-SHA256 known-answer vector", () => {
    expect(signHubWebhook("\x0b".repeat(20), Buffer.from("Hi There"))).toBe(
      "sha256=b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
    );
  });
  it("authenticates the timestamp and exact body and rejects stale notices", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = '{"id":"message-1"}';
    const signature = signWebhook("a-secret-at-least-16-characters", timestamp, body);
    expect(verifyWebhook("a-secret-at-least-16-characters", timestamp, body, signature)).toBe(true);
    expect(verifyWebhook("a-secret-at-least-16-characters", timestamp, `${body} `, signature)).toBe(false);
    expect(verifyWebhook("different-secret", timestamp, body, signature)).toBe(false);
    expect(verifyWebhook("a-secret-at-least-16-characters", timestamp, body, signature, Date.now() + 301000)).toBe(false);
  });
});

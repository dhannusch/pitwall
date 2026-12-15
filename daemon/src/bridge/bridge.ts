import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AgentId, JobId, MessageId, Message, type BridgeCall, type Job } from "@pitwall/protocol";
import { loadConfig, type Paths } from "../config.ts";
import { PitwallError, type RequestOf } from "../cli/wire.ts";
import type { McpServer } from "../drivers/driver.ts";
import type { Jobs } from "../jobs.ts";
import type { Store } from "../store/store.ts";
import { startWebhooks, webhookTables } from "./webhooks.ts";

const tables = `
  CREATE TABLE IF NOT EXISTS bridge_runs (job TEXT PRIMARY KEY, key TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS bridge_questions (
    id TEXT PRIMARY KEY, job TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('waiting','expired','resuming','answered')),
    answer_id TEXT, answer TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS bridge_one_question ON bridge_questions (job) WHERE state != 'answered';
`;
const Question = z.object({ id: MessageId, job: JobId, state: z.enum(["waiting", "expired", "resuming", "answered"]), answer_id: z.string().nullable(), answer: z.string().nullable() });
type Question = z.infer<typeof Question>;
const timeoutAnswer = { waiting: true, instruction: "The agent has not answered yet. End your turn now. The same session will resume when the answer arrives." };

export function messageView(message: Message) {
  return { message_id: message.id, job_id: message.job, from: message.from, kind: message.kind, body: message.body, at: message.at.toISOString() };
}

export class Bridge {
  readonly store: Store;
  readonly paths: Paths;
  readonly jobs: Jobs;
  readonly log: (line: string) => void;
  readonly stopping = new AbortController();
  readonly waiting = new Map<string, (answer: unknown) => void>();
  readonly resuming = new Map<string, Promise<void>>();
  readonly stopWebhooks: () => Promise<void>;
  readonly retry: NodeJS.Timeout;

  constructor(store: Store, paths: Paths, jobs: Jobs, log: (line: string) => void) {
    this.store = store; this.paths = paths; this.jobs = jobs; this.log = log;
    store.database.exec(tables + webhookTables);
    // A previous process cannot still deliver a tool result after a daemon restart.
    store.database.exec("UPDATE bridge_questions SET state = 'expired' WHERE state = 'waiting'");
    this.stopWebhooks = startWebhooks(store, paths.home, log);
    this.retry = setInterval(() => this.recover(), 500);
  }

  servers(job: Job): readonly McpServer[] {
    this.store.database.prepare("INSERT OR IGNORE INTO bridge_runs (job, key) VALUES (?, ?)").run(job.id, randomUUID());
    const { key } = z.object({ key: z.string() }).parse(this.store.database.prepare("SELECT key FROM bridge_runs WHERE job = ?").get(job.id));
    return [{ name: "pitwall", command: process.execPath, args: ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./mcp.ts" : "../bridge/mcp.js", import.meta.url))],
      env: { PITWALL_HOME: this.paths.home, PITWALL_BRIDGE_JOB: job.id, PITWALL_BRIDGE_KEY: key } }];
  }

  private question(id: string): Question | undefined {
    return Question.optional().parse(this.store.database.prepare("SELECT * FROM bridge_questions WHERE id = ?").get(id));
  }

  async call(call: BridgeCall, signal: AbortSignal): Promise<unknown> {
    const row = z.object({ key: z.string() }).optional().parse(this.store.database.prepare("SELECT key FROM bridge_runs WHERE job = ?").get(call.job));
    const key = Buffer.from(call.key);
    const expected = Buffer.from(row?.key ?? "");
    if (!row || key.length !== expected.length || !timingSafeEqual(key, expected)) throw new PitwallError("bridge_denied", "this bridge does not belong to that job");
    const id = MessageId.parse(`${call.job}:${call.id}`);
    const job = this.jobs.get(call.job);
    const old = this.store.listMessages(job.id).find((m) => m.id === id);
    if (old && (old.body !== call.text || old.kind !== (call.kind === "ask" ? "question" : "note"))) throw new PitwallError("message_conflict", "message id was already used");
    if (!old && (job.untracked || !["working", "input-required"].includes(job.state))) throw new PitwallError("job_closed", "the worker is not running");
    const timeoutMs = (loadConfig(this.paths.config).askTimeoutSeconds ?? 120) * 1000;
    if (!old) {
      this.store.transaction(() => {
        if (call.kind === "ask") {
          if (job.state !== "working") throw new PitwallError("bad_args", "a question is already pending");
          this.store.database.prepare("INSERT INTO bridge_questions (id, job, state) VALUES (?, ?, 'waiting')").run(id, job.id);
        }
        this.store.appendMessage({ id, job: job.id, from: { worker: job.id }, kind: call.kind === "ask" ? "question" : "note", body: call.text, at: new Date() });
        if (call.kind === "ask") this.jobs.requireInput(job.id);
      });
    }
    // The bridge is shared with subagents. Only driver events identify whose tool call this is.
    if (call.kind === "note") return { message_id: id };
    const question = this.question(id)!;
    if (question.state === "answered" || question.state === "resuming") return { answer: question.answer };
    if (question.state === "expired") return timeoutAnswer;
    if (this.waiting.has(id)) throw new PitwallError("bad_args", "this question is already waiting");
    return new Promise((resolve) => {
      const finish = (answer: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", expire);
        this.stopping.signal.removeEventListener("abort", expire);
        this.waiting.delete(id);
        resolve(answer);
      };
      const expire = () => {
        this.store.database.prepare("UPDATE bridge_questions SET state = 'expired' WHERE id = ? AND state = 'waiting'").run(id);
        finish(timeoutAnswer);
      };
      const timer = setTimeout(expire, timeoutMs);
      this.waiting.set(id, finish);
      signal.addEventListener("abort", expire);
      this.stopping.signal.addEventListener("abort", expire);
      if (signal.aborted || this.stopping.signal.aborted) expire();
    });
  }

  async reply(request: RequestOf<"reply">): Promise<Job> {
    const job = this.jobs.get(request.job);
    this.jobs.requireRunFolder(job.id);
    if (job.untracked || ["canceled", "failed"].includes(job.state)) throw new PitwallError("job_closed", "the job is closed");
    if (request.messageId) {
      const old = this.store.getMessage(request.messageId);
      if (old) {
        if (old.job !== job.id || old.body !== request.text || !("agent" in old.from) || old.from.agent !== request.agent) throw new PitwallError("message_conflict", "message id was already used");
        return job;
      }
    }
    const question = Question.optional().parse(this.store.database.prepare("SELECT * FROM bridge_questions WHERE job = ? AND state != 'answered'").get(job.id));
    if (!question) return this.jobs.reply(request);
    if (question.state === "resuming") throw new PitwallError("bad_args", "an answer is already being delivered");
    const live = question.state === "waiting" && this.waiting.has(question.id);
    const answerId = MessageId.parse(request.messageId ?? randomUUID());
    this.store.transaction(() => {
      this.store.appendMessage({ id: answerId, job: job.id, from: { agent: AgentId.parse(request.agent) }, kind: "answer", body: request.text, at: new Date() });
      this.store.database.prepare("UPDATE bridge_questions SET state = ?, answer_id = ?, answer = ? WHERE id = ?")
        .run(live ? "answered" : "resuming", answerId, request.text, question.id);
      if (live) this.jobs.acceptAnswer(job.id);
    });
    if (live) this.waiting.get(question.id)!({ answer: request.text });
    else await this.resume(this.question(question.id)!);
    return this.jobs.get(job.id);
  }

  private resume(question: Question): Promise<void> {
    const old = this.resuming.get(question.id);
    if (old) return old;
    const task = (async () => {
      await this.jobs.whenIdle(question.job, this.stopping.signal);
      if (this.stopping.signal.aborted) return;
      const job = this.jobs.get(question.job);
      if (["canceled", "failed"].includes(job.state)) {
        this.store.database.prepare("UPDATE bridge_questions SET state = 'answered' WHERE id = ?").run(question.id);
        return;
      }
      await this.jobs.answerInput(question.job, `Answer to your question: ${question.answer}`);
      this.store.database.prepare("UPDATE bridge_questions SET state = 'answered' WHERE id = ?").run(question.id);
    })().finally(() => this.resuming.delete(question.id));
    this.resuming.set(question.id, task);
    return task;
  }

  private recover(): void {
    if (this.stopping.signal.aborted) return;
    for (const row of this.store.database.prepare("SELECT * FROM bridge_questions WHERE state = 'resuming'").all()) {
      void this.resume(Question.parse(row)).catch(() => this.log("answer resume deferred"));
    }
  }

  inbox(agent: string, after: number, connector?: string) {
    const rows = this.store.database.prepare("SELECT messages.rowid AS cursor, messages.data FROM messages JOIN job_access ON job_access.id = messages.job WHERE agent = ? AND (? IS NULL OR connector IS NULL OR connector = ?) AND messages.rowid > ? ORDER BY messages.rowid LIMIT 100").all(agent, connector ?? null, connector ?? null, after);
    const parsed = rows.map((raw) => z.object({ cursor: z.number(), data: z.string() }).parse(raw));
    return { messages: parsed.map((row) => messageView(this.decodeMessage(row.data))), cursor: parsed.at(-1)?.cursor ?? after };
  }

  private decodeMessage(data: string): Message {
    return Message.parse(JSON.parse(data));
  }

  async close(): Promise<void> {
    clearInterval(this.retry);
    this.stopping.abort();
    await this.stopWebhooks();
    await Promise.allSettled(this.resuming.values());
  }
}

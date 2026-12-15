import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DaemonMessage, Event, Job, JobId, Message, Worker, type JobPr, type JobResult } from "@pitwall/protocol";
import { applyMove, type JobMove } from "./transitions.ts";

/** Jobs started before connector scoping, and by the CLI, record no connection. Their hiring agent alone grants access. */
export type ConnectorCaller = { agent: string; connector: string };
export type NewJob = Omit<Job, "state">;
/** A daemon message with no table of its own, such as the loadout's status or a sign-in's progress. */
export type StoreNotice = Extract<DaemonMessage, { type: "loadout.status" | "loadout.request" | "loadout.resolved" | "login.flow" | "integration.update" | "remote.result" | "publish.result" }> extends infer M
  ? M extends unknown ? Omit<M, "seq"> : never
  : never;
export type JobChange = { silentSinceMs?: number; move?: JobMove; sessionId?: string; result?: JobResult; pr?: JobPr; dismissed?: true; generatedTitle?: string };

export class UnknownJob extends Error {
  readonly job: JobId;
  constructor(job: JobId) {
    super(`unknown job ${job}`);
    this.job = job;
  }
}

const tables = `
  CREATE TABLE IF NOT EXISTS store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS store_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS workers (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS job_connectors (job TEXT PRIMARY KEY, connector TEXT NOT NULL) STRICT;
  CREATE VIEW IF NOT EXISTS job_access AS
    SELECT jobs.id, jobs.rowid AS position, jobs.data, jobs.data ->> '$.requestedBy' AS agent,
           job_connectors.connector AS connector
    FROM jobs LEFT JOIN job_connectors ON job_connectors.job = jobs.id;
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    job TEXT GENERATED ALWAYS AS (data ->> '$.job') VIRTUAL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS messages_by_job ON messages (job);
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    job TEXT GENERATED ALWAYS AS (data ->> '$.job') VIRTUAL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS events_by_job ON events (job);
`;

const Row = z.object({ data: z.string() });

const decode =
  <T>(type: z.ZodType<T>) =>
  (row: unknown): T =>
    type.parse(JSON.parse(Row.parse(row).data));

const decodeWorker = decode(Worker);
const decodeJob = decode(Job);
const decodeMessage = decode(Message);
const decodeEvent = decode(Event);

function prepare(db: DatabaseSync) {
  return {
    upsertWorker: db.prepare(
      "INSERT INTO workers (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
    ),
    listWorkers: db.prepare("SELECT data FROM workers ORDER BY rowid"),
    insertJob: db.prepare("INSERT INTO jobs (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING"),
    updateJob: db.prepare("UPDATE jobs SET data = ? WHERE id = ?"),
    getJob: db.prepare("SELECT data FROM jobs WHERE id = ?"),
    listJobs: db.prepare("SELECT data FROM jobs ORDER BY rowid"),
    activeUntracked: db.prepare(`SELECT id FROM jobs WHERE data ->> '$.untracked' = 1
      AND data ->> '$.dismissed' IS NULL AND data ->> '$.state' IN ('submitted', 'working')`),
    getMessage: db.prepare("SELECT data FROM messages WHERE id = ?"),
    insertMessage: db.prepare("INSERT INTO messages (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING"),
    listMessages: db.prepare("SELECT data FROM messages WHERE job = ? ORDER BY rowid"),
    insertEvent: db.prepare("INSERT INTO events (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING"),
    newestEventTime: db.prepare("SELECT max(data ->> '$.at') AS at FROM events WHERE job = ?"),
    listEvents: db.prepare("SELECT data FROM events WHERE job = ? ORDER BY rowid"),
  };
}

export class Store {
  readonly #db: DatabaseSync;
  #transactionDepth = 0;
  readonly #sql: ReturnType<typeof prepare>;

  private constructor(db: DatabaseSync) {
    this.#db = db;
    this.#sql = prepare(db);
  }

  static open(path: string): Store {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL");
    db.exec(tables);
    db.exec("BEGIN IMMEDIATE");
    try {
      const fresh = db.prepare("SELECT value FROM store_meta WHERE key = 'id'").get() === undefined;
      db.prepare("INSERT OR IGNORE INTO store_meta (key, value) VALUES ('id', ?)").run(randomUUID());
      for (const [table, type] of [["workers", "worker"], ["jobs", "job"], ["messages", "message"], ["events", "event"]] as const) {
        const op = { worker: "worker.update", job: "job.upsert", message: "message.append", event: "event.append" }[type];
        const body = `json_object('type', '${op}', '${type}', json(NEW.data))`;
        db.exec(`CREATE TRIGGER IF NOT EXISTS changes_${table}_insert AFTER INSERT ON ${table} BEGIN
          INSERT INTO store_changes (body) VALUES (${body}); END;`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS changes_${table}_update AFTER UPDATE ON ${table} WHEN OLD.data != NEW.data BEGIN
          INSERT INTO store_changes (body) VALUES (${body}); END;`);
        if (fresh) db.exec(`INSERT INTO store_changes (body) SELECT json_object('type', '${op}', '${type}', json(data)) FROM ${table} ORDER BY rowid`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
    return new Store(db);
  }

  /** Shared connection for component tables; canonical job state still changes through updateJob. */
  get database(): DatabaseSync { return this.#db; }

  transaction<T>(action: () => T): T {
    const nested = this.#transactionDepth > 0;
    const point = `store_${this.#transactionDepth}`;
    this.#db.exec(nested ? `SAVEPOINT ${point}` : "BEGIN IMMEDIATE");
    this.#transactionDepth++;
    try {
      const result = action();
      this.#db.exec(nested ? `RELEASE ${point}` : "COMMIT");
      return result;
    } catch (error) {
      this.#db.exec(nested ? `ROLLBACK TO ${point}; RELEASE ${point}` : "ROLLBACK");
      throw error;
    } finally {
      this.#transactionDepth--;
    }
  }

  get sourceId(): string {
    return z.object({ value: z.string() }).parse(this.#db.prepare("SELECT value FROM store_meta WHERE key = 'id'").get()).value;
  }

  get latestCursor(): number {
    return z.number().parse(this.#db.prepare("SELECT coalesce(max(seq), 0) AS cursor FROM store_changes").get()?.cursor);
  }

  get savedClaudeLogin(): boolean {
    return this.#db.prepare("SELECT value FROM store_meta WHERE key = 'claude-login-source'").get()?.value === "cli";
  }
  preferSavedClaudeLogin(): void {
    this.#db.prepare("INSERT INTO store_meta(key,value) VALUES ('claude-login-source','cli') ON CONFLICT(key) DO UPDATE SET value = 'cli'").run();
  }

  /** Committed writes, including writes from the tailer, in order. Trigger rows share each write's transaction. */
  changesAfter(after: number, limit = 256) {
    return this.#db.prepare("SELECT seq, body FROM store_changes WHERE seq > ? ORDER BY seq LIMIT ?").all(after, limit).map((raw) => {
      const row = z.object({ seq: z.number(), body: z.string() }).parse(raw);
      const parsed = DaemonMessage.parse({ ...JSON.parse(row.body), seq: row.seq });
      if (!("seq" in parsed)) throw new Error("invalid store change");
      const { seq, ...message } = parsed;
      return { cursor: seq, message };
    });
  }

  /** Queues a message for the dashboard in the same ordered, durable feed as the store's own changes. */
  publish(message: StoreNotice): void {
    this.#db.prepare("INSERT INTO store_changes (body) VALUES (?)").run(JSON.stringify(message));
  }

  close(): void {
    this.#db.close();
  }

  upsertWorker(worker: Worker): void {
    this.#sql.upsertWorker.run(worker.id, JSON.stringify(worker));
  }

  listWorkers(): Worker[] {
    return this.#sql.listWorkers.all().map(decodeWorker);
  }

  createJob(job: NewJob, connector?: string): Job {
    return this.transaction(() => {
      const submitted: Job = { ...job, state: "submitted" };
      this.#sql.insertJob.run(job.id, JSON.stringify(submitted));
      if (connector !== undefined) {
        this.#db.prepare("INSERT INTO job_connectors (job, connector) VALUES (?, ?)").run(job.id, connector);
      }
      return this.#mustGetJob(job.id);
    });
  }

  getJob(id: JobId, caller?: ConnectorCaller): Job | undefined {
    const row = caller
      ? this.#db.prepare("SELECT data FROM job_access WHERE id = ? AND agent = ? AND (connector IS NULL OR connector = ?)").get(id, caller.agent, caller.connector)
      : this.#sql.getJob.get(id);
    return row === undefined ? undefined : decodeJob(row);
  }

  listJobs(caller?: ConnectorCaller): Job[] {
    if (caller) return this.#db.prepare("SELECT data FROM job_access WHERE agent = ? AND (connector IS NULL OR connector = ?) ORDER BY position").all(caller.agent, caller.connector).map(decodeJob);
    return this.#sql.listJobs.all().map(decodeJob);
  }

  activeUntrackedJobs(): JobId[] {
    return this.#sql.activeUntracked.all().map((row) => JobId.parse(row.id));
  }

  updateJob(id: JobId, change: JobChange): Job {
    return this.transaction(() => {
      const job = this.#mustGetJob(id);
      const next: Job = {
        ...job,
        state: change.move === undefined ? job.state : applyMove(job, change.move),
        silentSinceMs: change.move ? undefined : "silentSinceMs" in change ? change.silentSinceMs : job.silentSinceMs,
        sessionId: change.sessionId ?? job.sessionId,
        result: change.result ?? job.result,
        pr: change.pr ?? job.pr,
        dismissed: change.dismissed ?? job.dismissed,
        generatedTitle: change.generatedTitle ?? job.generatedTitle,
      };
      this.#sql.updateJob.run(JSON.stringify(next), id);
      return next;
    });
  }

  getMessage(id: string): Message | undefined {
    const row = this.#sql.getMessage.get(id);
    return row === undefined ? undefined : decodeMessage(row);
  }

  appendMessage(message: Message): void {
    this.#sql.insertMessage.run(message.id, JSON.stringify(message));
  }

  listMessages(job: JobId): Message[] {
    return this.#sql.listMessages.all(job).map(decodeMessage);
  }

  appendEvent(event: Event): void {
    this.#sql.insertEvent.run(event.id, JSON.stringify(event));
  }

  newestEventTime(job: JobId): number | undefined {
    const { at } = z.object({ at: z.iso.datetime().nullable() }).parse(this.#sql.newestEventTime.get(job));
    return at === null ? undefined : Date.parse(at);
  }

  listEvents(job: JobId): Event[] {
    return this.#sql.listEvents.all(job).map(decodeEvent);
  }

  #mustGetJob(id: JobId): Job {
    const job = this.getJob(id);
    if (job === undefined) throw new UnknownJob(id);
    return job;
  }
}

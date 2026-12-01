import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Event, Job, Message, Worker, type JobId, type JobResult } from "@pitwall/protocol";
import { applyMove, type JobMove } from "./transitions.ts";

export type NewJob = Omit<Job, "state">;
export type JobChange = { move?: JobMove; sessionId?: string; result?: JobResult };

export class UnknownJob extends Error {
  readonly job: JobId;
  constructor(job: JobId) {
    super(`unknown job ${job}`);
    this.job = job;
  }
}

const tables = `
  CREATE TABLE IF NOT EXISTS workers (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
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
    insertMessage: db.prepare("INSERT INTO messages (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING"),
    listMessages: db.prepare("SELECT data FROM messages WHERE job = ? ORDER BY rowid"),
    insertEvent: db.prepare("INSERT INTO events (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING"),
    listEvents: db.prepare("SELECT data FROM events WHERE job = ? ORDER BY rowid"),
  };
}

export class Store {
  readonly #db: DatabaseSync;
  readonly #sql: ReturnType<typeof prepare>;

  private constructor(db: DatabaseSync) {
    this.#db = db;
    this.#sql = prepare(db);
  }

  static open(path: string): Store {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(tables);
    return new Store(db);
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

  createJob(job: NewJob): Job {
    const submitted: Job = { ...job, state: "submitted" };
    this.#sql.insertJob.run(job.id, JSON.stringify(submitted));
    return this.#mustGetJob(job.id);
  }

  getJob(id: JobId): Job | undefined {
    const row = this.#sql.getJob.get(id);
    return row === undefined ? undefined : decodeJob(row);
  }

  listJobs(): Job[] {
    return this.#sql.listJobs.all().map(decodeJob);
  }

  updateJob(id: JobId, change: JobChange): Job {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const job = this.#mustGetJob(id);
      const next: Job = {
        ...job,
        state: change.move === undefined ? job.state : applyMove(job, change.move),
        sessionId: change.sessionId ?? job.sessionId,
        result: change.result ?? job.result,
      };
      this.#sql.updateJob.run(JSON.stringify(next), id);
      this.#db.exec("COMMIT");
      return next;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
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

  listEvents(job: JobId): Event[] {
    return this.#sql.listEvents.all(job).map(decodeEvent);
  }

  #mustGetJob(id: JobId): Job {
    const job = this.getJob(id);
    if (job === undefined) throw new UnknownJob(id);
    return job;
  }
}

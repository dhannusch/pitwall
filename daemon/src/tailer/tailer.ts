import { createHash } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import {
  AgentId,
  EventId,
  JobId,
  WorkerId,
  type JobState,
  type Worker,
  type WorkerLimit,
} from "@pitwall/protocol";
import type { NewJob, Store } from "../store/store.ts";
import type { JobMove } from "../store/transitions.ts";
import { formats, type LineFacts, type LogFormat, type Tool, type Turn } from "./formats.ts";

export type TailerRoots = Partial<Record<Tool, string>>;

export type TailerOptions = {
  store: Store;
  /** The SQLite file that keeps read offsets. The daemon passes its store's file. */
  dbPath: string;
  roots: TailerRoots;
  /** True for a session Pitwall started. Its log is never read. */
  isTracked: (sessionId: string) => boolean;
  /** On the first start only, logs last written before this are ignored until they change. Defaults to 24 hours ago. */
  since?: Date;
  /** How long a new log waits before `isTracked` decides it, so a Pitwall run can report its session id first. */
  settleMs?: number;
  pollMs?: number;
  onError?: (error: unknown) => void;
};

/** Where each tool writes its session logs on this computer. */
export function defaultRoots(env: NodeJS.ProcessEnv = process.env): Required<TailerRoots> {
  return {
    claude: join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects"),
    codex: join(env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions"),
  };
}

const tables = `
  CREATE TABLE IF NOT EXISTS tailer_files (path TEXT PRIMARY KEY, "offset" INTEGER) STRICT;
  CREATE TABLE IF NOT EXISTS tailer_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

// A file the tailer has decided on. A tracked file is skipped for good. An untracked one is read
// from `offset`, the first byte after the last complete line it applied. A partial last line is
// left in the file and read again once its newline arrives, so it needs no saved buffer.
type FileRow = { tracked: true } | { tracked: false; offset: number };
const Row = z.object({ offset: z.number().nullable() });
const Value = z.object({ value: z.string() });

// The moves that take an untracked job to the turn state reported by its log.
const movesTo: Partial<Record<JobState, Record<Turn, readonly JobMove[]>>> = {
  submitted: { working: ["start"], completed: ["start", "complete"] },
  idle: { working: ["start"], completed: ["start", "complete"] },
  working: { working: [], completed: ["complete"] },
  completed: { working: ["resume"], completed: [] },
};

const chunkBytes = 1 << 20;
const newline = 0x0a;
const staleMs = 15 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;

type Line = { offset: number; facts: LineFacts };
type Head = Pick<LineFacts, "prompt" | "dir" | "requestedBy">;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads the complete lines of `path` from `from`, one chunk at a time. `end` is the byte after the last line. */
async function* readLines(path: string, from: number, format: LogFormat): AsyncGenerator<{ lines: Line[]; end: number }> {
  const file = await open(path, "r");
  try {
    let position = from;
    let size = chunkBytes;
    for (;;) {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, position);
      const last = buffer.subarray(0, bytesRead).lastIndexOf(newline);
      if (last === -1) {
        // One line longer than the chunk: read more of it. Otherwise this is a partial last line.
        if (bytesRead < size) return;
        size *= 2;
        continue;
      }
      const lines: Line[] = [];
      let start = 0;
      while (start <= last) {
        const stop = buffer.indexOf(newline, start);
        const text = buffer.toString("utf8", start, stop).trim();
        if (text) lines.push({ offset: position + start, facts: format.read(parseJson(text)) });
        start = stop + 1;
      }
      position += last + 1;
      size = chunkBytes;
      yield { lines, end: position };
    }
  } finally {
    await file.close();
  }
}

async function listLogs(root: string, depth: number): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (depth === 1) return entries.filter((e) => e.isFile()).map((e) => join(root, e.name));
  const nested = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => listLogs(join(root, e.name), depth - 1)));
  return nested.flat();
}

const jobIdOf = (tool: Tool, session: string) => JobId.parse(`untracked-${tool}-${session}`);
const fileKey = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 16);

export type Tailer = { scan(): Promise<void>; close(): void };

/** Opens the tailer's state. Each `scan` reads what the logs gained since the last one. */
export function openTailer(options: TailerOptions): Tailer {
  const { store, roots, isTracked, settleMs = 5000, onError = console.error } = options;
  const db = new DatabaseSync(options.dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(tables);
  const sql = {
    getFile: db.prepare(`SELECT "offset" FROM tailer_files WHERE path = ?`),
    putFile: db.prepare(
      `INSERT INTO tailer_files (path, "offset") VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET "offset" = excluded."offset"`,
    ),
    getMeta: db.prepare("SELECT value FROM tailer_meta WHERE key = ?"),
    putMeta: db.prepare(
      "INSERT INTO tailer_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ),
  };

  const getMeta = (key: string) => Value.safeParse(sql.getMeta.get(key)).data?.value;
  const setMeta = (key: string, value: string) => sql.putMeta.run(key, value);
  if (getMeta("since") === undefined) setMeta("since", (options.since ?? new Date(Date.now() - day)).toISOString());
  const since = Date.parse(getMeta("since") ?? "");

  function getFile(path: string): FileRow | undefined {
    const row = sql.getFile.get(path);
    if (row === undefined) return undefined;
    const { offset } = Row.parse(row);
    return offset === null ? { tracked: true } : { tracked: false, offset };
  }
  const putFile = (path: string, row: FileRow) => sql.putFile.run(path, row.tracked ? null : row.offset);

  // Sizes seen on the last scan, so an unchanged file is not read again.
  const sizes = new Map<string, number>();
  const firstSeen = new Map<string, number>();

  function workerFor(tool: Tool): Worker {
    const existing = store.listWorkers().find((w) => w.tool === tool);
    if (existing) return existing;
    const worker: Worker = { id: WorkerId.parse(tool), tool, plan: "unknown", login: "ok", limits: [] };
    store.upsertWorker(worker);
    return worker;
  }

  // Lines can arrive out of order across files, so a reading older than the last one applied is dropped.
  function applyLimits(tool: Tool, limits: WorkerLimit[], at: Date) {
    const worker = workerFor(tool);
    const key = `limitsAt:${worker.id}`;
    const last = getMeta(key);
    if (last !== undefined && Date.parse(last) > at.getTime()) return;
    const windows = new Set(limits.map((l) => l.window));
    store.upsertWorker({ ...worker, limits: [...worker.limits.filter((l) => !windows.has(l.window)), ...limits] });
    setMeta(key, at.toISOString());
  }

  async function readHead(path: string, format: LogFormat): Promise<Head> {
    const head: Head = {};
    for await (const { lines } of readLines(path, 0, format)) {
      for (const { facts } of lines) {
        head.dir ??= facts.dir;
        head.requestedBy ??= facts.requestedBy;
        head.prompt ??= facts.prompt;
        if (head.prompt !== undefined) return head;
      }
    }
    return head;
  }

  async function follow(path: string, tool: Tool, session: string, from: number, fallbackAt: Date) {
    const format = formats[tool];
    const job = jobIdOf(tool, session);
    const key = fileKey(path);
    let state = store.getJob(job)?.state;
    for await (const { lines, end } of readLines(path, from, format)) {
      if (store.getJob(job)?.dismissed) return;
      for (const { offset, facts } of lines) {
        const at = facts.at ?? fallbackAt;
        facts.activity.forEach(({ kind, line }, i) =>
          store.appendEvent({ id: EventId.parse(`tail-${key}-${offset}-${i}`), job, at, kind, line }),
        );
        const turn = facts.turn ?? (state === "idle" && facts.activity.length > 0 ? "working" : undefined);
        for (const move of turn === undefined || state === undefined ? [] : (movesTo[state]?.[turn] ?? [])) {
          state = store.updateJob(job, { move }).state;
        }
        if (facts.limits) applyLimits(tool, facts.limits, at);
      }
      // Saved after the store writes, so a crash replays lines whose writes are keyed and harmless.
      putFile(path, { tracked: false, offset: end });
    }
  }

  // Decides a file the first time it is seen: skip it, wait for its first prompt, or adopt it as a job.
  async function adopt(path: string, tool: Tool, session: string): Promise<FileRow | undefined> {
    if (isTracked(session)) {
      putFile(path, { tracked: true });
      return { tracked: true };
    }
    const head = await readHead(path, formats[tool]);
    if (head.prompt === undefined) return undefined;
    const job: NewJob = {
      id: jobIdOf(tool, session),
      requestedBy: AgentId.parse(head.requestedBy || "unknown"),
      worker: workerFor(tool).id,
      task: head.prompt.slice(0, 1000),
      dir: head.dir ?? "",
      sessionId: session,
      untracked: true,
    };
    store.createJob(job);
    const row: FileRow = { tracked: false, offset: 0 };
    putFile(path, row);
    return row;
  }

  async function visit(path: string, tool: Tool, now: number, recent: Set<JobId>) {
    const session = formats[tool].sessionOf(path);
    if (session === undefined) return;
    const info = await stat(path).catch(() => undefined);
    if (info === undefined) return;
    const job = jobIdOf(tool, session);
    if (now - info.mtimeMs < staleMs) recent.add(job);
    if (sizes.get(path) === info.size || store.getJob(job)?.dismissed) return;
    let row = getFile(path);
    if (row === undefined) {
      if (info.mtimeMs < since) {
        sizes.set(path, info.size);
        return;
      }
      const seen = firstSeen.get(path) ?? now;
      firstSeen.set(path, seen);
      if (now - seen < settleMs) return;
      row = await adopt(path, tool, session);
    }
    if (row !== undefined && !row.tracked) await follow(path, tool, session, row.offset, info.mtime);
    sizes.set(path, info.size);
  }

  async function scan() {
    const now = Date.now();
    const recent = new Set<JobId>();
    for (const tool of Object.keys(formats) as Tool[]) {
      const root = roots[tool];
      if (root === undefined) continue;
      for (const path of await listLogs(root, formats[tool].depth)) {
        await visit(path, tool, now, recent).catch(onError);
      }
    }
    for (const job of store.activeUntrackedJobs()) {
      if (!recent.has(job)) store.updateJob(job, { move: "idle" });
    }
  }

  return { scan, close: () => db.close() };
}

/**
 * Records sessions started without Pitwall as untracked jobs, polling each tool's logs.
 * Returns a function that stops polling and waits for the current scan to finish.
 */
export function startTailer(options: TailerOptions): () => Promise<void> {
  const { pollMs = 1000, onError = console.error } = options;
  const tailer = openTailer(options);
  const stopping = new AbortController();
  const running = (async () => {
    while (!stopping.signal.aborted) {
      await tailer.scan().catch(onError);
      await sleep(pollMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  })();
  return async () => {
    stopping.abort();
    await running;
    tailer.close();
  };
}

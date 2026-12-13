import { createHash } from "node:crypto";
import type { DashboardMessage, RemoteRequest, RemoteResult } from "@pitwall/protocol";
import { REMOTE_RETENTION_MS, RemoteResult as ResultSchema } from "@pitwall/protocol";
import type { Store } from "./store/store.ts";
import { maskSecrets } from "./link/mask.ts";

type Options = { store: Store; execute: (command: RemoteRequest, agent: string, request: string, connector: string) => Promise<RemoteResult> };
/** Writes an intent before running it. Interrupted mutations are reported, never silently retried. */
export class RemoteCommands {
  readonly #store: Store;
  readonly #execute: Options["execute"];
  readonly #running = new Map<string, Promise<void>>();
  constructor({ store, execute }: Options) {
    this.#store = store; this.#execute = execute;
    const db = store.database;
    db.exec("CREATE TABLE IF NOT EXISTS remote_requests (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT, created INTEGER NOT NULL) STRICT");
    // Earlier versions kept no timestamp. Preserve their retry window from upgrade.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('remote_requests') WHERE name = 'created'").get()) {
      store.transaction(() => {
        db.exec("ALTER TABLE remote_requests ADD COLUMN created INTEGER NOT NULL DEFAULT 0");
        db.prepare("UPDATE remote_requests SET created = ?").run(Date.now());
      });
    }
    db.exec(`CREATE INDEX IF NOT EXISTS remote_created ON remote_requests(created);
      CREATE INDEX IF NOT EXISTS remote_notices ON store_changes(body ->> '$.request')
      WHERE body ->> '$.type' = 'remote.result';
      CREATE TRIGGER IF NOT EXISTS expire_remote_notices AFTER DELETE ON remote_requests BEGIN
        DELETE FROM store_changes WHERE body ->> '$.type' = 'remote.result' AND body ->> '$.request' = OLD.id;
      END;`);
    db.prepare("DELETE FROM remote_requests WHERE created <= ?").run(Date.now() - REMOTE_RETENTION_MS);
    // A prior daemon could have stopped after a side effect and before its result was committed.
    store.database.prepare("UPDATE remote_requests SET result = ? WHERE result IS NULL").run(JSON.stringify({ ok: false, error: { code: "interrupted", message: "The daemon restarted during this request. Check status before making a new request. This request will not run twice." } }));
  }
  cleanup(): void {
    // Running requests have no result yet. Startup also removes expired interrupted requests.
    this.#store.database.prepare("DELETE FROM remote_requests WHERE created <= ? AND result IS NOT NULL")
      .run(Date.now() - REMOTE_RETENTION_MS);
  }
  handle(message: DashboardMessage): boolean {
    if (message.type !== "remote.request") return false;
    this.cleanup();
    const task = this.#running.get(message.request);
    if (task) { void task.then(() => this.handle(message)); return true; }
    const fingerprint = createHash("sha256").update(JSON.stringify({ agent: message.agent, command: message.command })).digest("hex");
    const old = this.#store.database.prepare("SELECT fingerprint, result FROM remote_requests WHERE id = ?").get(message.request) as { fingerprint: string; result: string | null } | undefined;
    if (old) {
      const result: RemoteResult = old.fingerprint === fingerprint ? ResultSchema.parse(JSON.parse(old.result!)) : { ok: false, error: { code: "request_conflict", message: "This request id was used for a different command." } };
      this.#store.publish({ type: "remote.result", request: message.request, result }); return true;
    }
    this.#store.database.prepare("INSERT INTO remote_requests (id, fingerprint, created) VALUES (?, ?, ?)").run(message.request, fingerprint, Date.now());
    const { command } = message;
    const agent = ("agent" in command ? command.agent : undefined) ?? message.agent;
    const work = (async () => {
      let result: RemoteResult;
      try { result = await this.#execute(command, agent, message.request, message.agent); }
      catch { result = { ok: false, error: { code: "internal", message: "The command failed. Check the computer's status before retrying." } }; }
      if (!result.ok) result = { ...result, error: { ...result.error, code: result.error.code.slice(0,100), message: result.error.message.slice(0,2000) } };
      // Mask before either storage or transport. Bound results rather than silently truncating JSON.
      let wire = JSON.stringify(result, (_key, value: unknown) => typeof value === "string" ? maskSecrets(value) : value);
      if (wire.length > 512_000) wire = JSON.stringify({ ok: false, error: { code: "too_large", message: "The result is too large. Open the job in Pitwall." } });
      const safe = ResultSchema.parse(JSON.parse(wire));
      this.#store.transaction(() => {
        this.#store.database.prepare("UPDATE remote_requests SET result = ? WHERE id = ?").run(wire, message.request);
        this.#store.publish({ type: "remote.result", request: message.request, result: safe });
      });
    })().finally(() => this.#running.delete(message.request));
    this.#running.set(message.request, work);
    return true;
  }
  async close(): Promise<void> { await Promise.allSettled(this.#running.values()); }
}

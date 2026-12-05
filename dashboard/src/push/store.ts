import { PushPreferences, PushRegistration, PushSubscription, type Job, type PushNotification, type Worker } from "@pitwall/protocol";
import { decode, generateSigningKey, pushRequest, type SigningKey } from "./crypto.ts";
import { sha256Hex } from "../util.ts";

type SqlValue = string | number | ArrayBuffer | null;
export interface PushSql {
  exec<T extends Record<string, SqlValue> = Record<string, SqlValue>>(query: string, ...bindings: (string | number | null)[]): { toArray(): T[] };
}
const schema = `
CREATE TABLE IF NOT EXISTS push_config (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, data TEXT NOT NULL, preferences TEXT NOT NULL, last_status INTEGER, last_attempt_at INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS push_signals (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS push_deliveries (id TEXT PRIMARY KEY, subscription TEXT NOT NULL, data TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS push_health (subscription TEXT PRIMARY KEY, stage TEXT NOT NULL, error TEXT) STRICT;
CREATE INDEX IF NOT EXISTS push_due ON push_deliveries(next_at);
`;
type Category = keyof PushPreferences;
type StoredKey = SigningKey & { subject: string };
type Device = { id: string; data: string; preferences: string; last_status: number | null; last_attempt_at: number | null };

export class PushStore {
  readonly sql: PushSql;
  constructor(sql: PushSql) { this.sql = sql; sql.exec(schema); }
  #one<T extends Record<string, SqlValue>>(query: string, ...args: (string | number | null)[]): T | undefined { return this.sql.exec<T>(query, ...args).toArray()[0]; }

  async key(origin: string): Promise<StoredKey> {
    let row = this.#one<{ data: string }>("SELECT data FROM push_config WHERE id = 1");
    if (!row) {
      const key = await generateSigningKey();
      const value = { ...key, subject: origin.startsWith("https:") ? origin : "https://localhost" };
      this.sql.exec("INSERT INTO push_config (id, data) VALUES (1, ?) ON CONFLICT DO NOTHING", JSON.stringify(value));
      row = this.#one<{ data: string }>("SELECT data FROM push_config WHERE id = 1")!;
    }
    return JSON.parse(row.data) as StoredKey;
  }

  async register(raw: unknown, origin: string): Promise<void> {
    const { subscription, preferences } = PushRegistration.parse(raw);
    // Validate the elliptic-curve point now, not only on the first notification.
    await crypto.subtle.importKey("raw", decode(subscription.keys.p256dh).buffer, { name: "ECDH", namedCurve: "P-256" }, false, []);
    if (subscription.expirationTime && subscription.expirationTime <= Date.now()) throw new Error("Subscription expired");
    await this.key(origin);
    const id = await sha256Hex(subscription.endpoint);
    const count = this.#one<{ n: number }>("SELECT count(*) AS n FROM push_subscriptions")!.n;
    if (count >= 16 && !this.#one("SELECT id FROM push_subscriptions WHERE id = ?", id)) throw new Error("Device limit reached");
    this.sql.exec("INSERT INTO push_subscriptions (id, data, preferences) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, preferences = excluded.preferences", id, JSON.stringify(subscription), JSON.stringify(preferences));
    // Turning an event off also drops its already queued delivery for this device.
    for (const category of ["completed", "failed", "login", "usage"] as const) if (!preferences[category]) this.sql.exec("DELETE FROM push_deliveries WHERE subscription = ? AND json_extract(data, '$.category') = ?", id, category);
  }

  async status(endpoint: string) {
    const row = this.#one<Device>("SELECT * FROM push_subscriptions WHERE id = ?", await sha256Hex(endpoint));
    return row ? { enabled: true, preferences: PushPreferences.parse(JSON.parse(row.preferences)), lastStatus: row.last_status, lastAttemptAt: row.last_attempt_at } : { enabled: false };
  }

  async remove(endpoint: string): Promise<void> {
    const id = await sha256Hex(endpoint);
    this.sql.exec("DELETE FROM push_deliveries WHERE subscription = ?", id);
    this.sql.exec("DELETE FROM push_subscriptions WHERE id = ?", id);
  }

  #observe(id: string, value: unknown): unknown {
    const row = this.#one<{ data: string }>("SELECT data FROM push_signals WHERE id = ?", id);
    this.sql.exec("INSERT INTO push_signals (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", id, JSON.stringify(value));
    return row ? JSON.parse(row.data) : undefined;
  }

  job(daemon: string, job: Job, sequence: number, computer: string, previousState?: string): void {
    const old = this.#observe(JSON.stringify(["job", daemon, job.id]), job.state) ?? previousState;
    if (old === undefined || old === job.state || (job.state !== "completed" && job.state !== "failed")) return;
    const category = job.state;
    this.#queue(category, { id: JSON.stringify([daemon, job.id, category, sequence]), title: category === "completed" ? "Job completed" : "Job failed", body: `A job ${category === "completed" ? "finished" : "needs attention"} on ${computer}.`, url: `/job?daemon=${encodeURIComponent(daemon)}&job=${encodeURIComponent(job.id)}` });
  }

  worker(daemon: string, worker: Worker, sequence: number, computer: string, now = Date.now(), previous?: Worker): void {
    const old = (this.#observe(JSON.stringify(["worker", daemon, worker.id]), worker) as Worker | undefined) ?? previous;
    if (!old) return;
    const name = worker.tool === "claude" ? "Claude Code" : "Codex";
    if (worker.login === "expired" && old.login !== "expired") this.#queue("login", { id: JSON.stringify([daemon, worker.id, "login", sequence]), title: "Worker sign-in expired", body: `${name} needs you to sign in again on ${computer}.`, url: "/" });
    if (worker.tool !== "codex") return;
    for (const limit of worker.limits) {
      const previous = old.limits.find(l => l.window === limit.window);
      const reset = new Date(limit.resetsAt).getTime();
      const previousReset = previous ? new Date(previous.resetsAt).getTime() : 0;
      if (reset > now && (limit.usedPercent ?? 0) > 80 && (!previous || previousReset !== reset || (previous.usedPercent ?? 0) <= 80)) {
        this.#queue("usage", { id: JSON.stringify([daemon, worker.id, limit.window, "usage", sequence]), title: "Plan usage above 80%", body: `${name}'s ${limit.window === "5h" ? "5-hour" : "weekly"} window passed 80% on ${computer}.`, url: "/" });
      }
    }
  }

  #queue(category: Category | "test", notification: PushNotification, only?: string): void {
    const now = Date.now();
    for (const row of this.sql.exec<Device>("SELECT * FROM push_subscriptions").toArray()) {
      if (only && row.id !== only) continue;
      const preferences = PushPreferences.parse(JSON.parse(row.preferences));
      if (category !== "test" && !preferences[category]) continue;
      const id = JSON.stringify([row.id, notification.id]);
      this.sql.exec("INSERT INTO push_deliveries (id, subscription, data, next_at, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", id, row.id, JSON.stringify({ category, notification }), now, now + 3600_000);
    }
  }

  security(notification: PushNotification, subscription: string): void {
    const id=JSON.stringify([subscription,notification.id]); const now=Date.now();
    this.sql.exec("INSERT INTO push_deliveries (id,subscription,data,next_at,expires_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING",id,subscription,JSON.stringify({category:'security',notification}),now,now+3600_000);
  }
  async removeId(id: string): Promise<void> {
    this.sql.exec('DELETE FROM push_deliveries WHERE subscription = ?',id);
    this.sql.exec('DELETE FROM push_subscriptions WHERE id = ?',id);
  }

  async test(endpoint: string): Promise<boolean> {
    const id = await sha256Hex(endpoint);
    if (!this.#one("SELECT id FROM push_subscriptions WHERE id = ?", id)) return false;
    this.#queue("test", { id: crypto.randomUUID(), title: "Pitwall is connected", body: "Notifications are ready on this device.", url: "/notifications" }, id);
    return true;
  }

  health() {
    return {
      devices: this.sql.exec<{ last_status: number | null; last_attempt_at: number | null; stage: string | null; error: string | null }>("SELECT s.last_status, s.last_attempt_at, h.stage, h.error FROM push_subscriptions s LEFT JOIN push_health h ON s.id = h.subscription").toArray(),
      queued: this.#one<{ n: number }>("SELECT count(*) AS n FROM push_deliveries")!.n,
      signals: this.#one<{ n: number }>("SELECT count(*) AS n FROM push_signals")!.n,
    };
  }

  next(): number | undefined {
    return this.#one<{ at: number | null }>("SELECT min(next_at) AS at FROM push_deliveries")?.at ?? undefined;
  }

  async deliver(fetcher: typeof fetch = fetch, now = Date.now()): Promise<void> {
    const config = this.#one<{ data: string }>("SELECT data FROM push_config WHERE id = 1");
    if (!config) return;
    const key = JSON.parse(config.data) as StoredKey;
    this.sql.exec("DELETE FROM push_deliveries WHERE expires_at <= ?", now);
    const due = this.sql.exec<{ id: string; subscription: string; data: string; attempts: number }>("SELECT * FROM push_deliveries WHERE next_at <= ? ORDER BY next_at LIMIT 16", now).toArray();
    for (const delivery of due) {
      const device = this.#one<Device>("SELECT * FROM push_subscriptions WHERE id = ?", delivery.subscription);
      if (!device) { this.sql.exec("DELETE FROM push_deliveries WHERE id = ?", delivery.id); continue; }
      let status = 0;
      let stage = "prepare";
      let errorName: string | null = null;
      try {
        const request = await pushRequest(PushSubscription.parse(JSON.parse(device.data)), JSON.parse(delivery.data).notification, key, key.subject);
        stage = "send";
        const response = await fetcher(new Request(request, { signal: AbortSignal.timeout(10_000) }));
        status = response.status;
        stage = response.ok ? "accepted" : "rejected";
        await response.body?.cancel();
      } catch (error) {
        const name = error instanceof Error ? error.name : "Error";
        errorName = ["TypeError", "DataError", "OperationError", "NotSupportedError", "InvalidAccessError", "AbortError", "TimeoutError", "ZodError"].includes(name) ? name : "Error";
      }
      this.sql.exec("INSERT INTO push_health (subscription, stage, error) VALUES (?, ?, ?) ON CONFLICT(subscription) DO UPDATE SET stage = excluded.stage, error = excluded.error", device.id, stage, errorName);
      this.sql.exec("UPDATE push_subscriptions SET last_status = ?, last_attempt_at = ? WHERE id = ?", status, now, device.id);
      if (status === 404 || status === 410) {
        this.sql.exec("DELETE FROM push_subscriptions WHERE id = ?", device.id);
        this.sql.exec("DELETE FROM push_deliveries WHERE subscription = ?", device.id);
      } else if ((status >= 200 && status < 300) || (status >= 300 && status < 500 && status !== 429) || delivery.attempts >= 7) {
        this.sql.exec("DELETE FROM push_deliveries WHERE id = ?", delivery.id);
      } else {
        this.sql.exec("UPDATE push_deliveries SET attempts = attempts + 1, next_at = ? WHERE id = ?", now + Math.min(300_000, 1000 * 2 ** delivery.attempts), delivery.id);
      }
    }
  }
}

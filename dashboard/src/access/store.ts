import { normalizeCode, randomToken, sha256Hex } from "../util.ts";
import type { PushSql } from "../push/store.ts";
export const DAY = 86400_000;
export const IDLE = 30 * DAY;
export const HARD = 180 * DAY;
export const LINK = 5 * 60_000;
export const HARD_WARNING = 14 * DAY;
export const IDLE_WARNING = 3 * DAY;
type Session = {
  id_hash: string;
  expires_at: number;
  absolute_at: number;
  created_at: number;
  last_used_at: number;
  name: string;
  cycle: number;
  hard_warned: number;
  idle_warned: number;
};
type RequestRow = {
  claim_hash: string;
  code_hash: string;
  expires_at: number;
  state: string;
  name: string;
  target: string | null;
  cycle: number;
  approver: string | null;
};
export type AccessNotice = {
  id: string;
  title: string;
  body: string;
  url: string;
  at: number;
  target: string | null;
  exclude: string | null;
};
export type Device = {
  id: string;
  current: boolean;
  name: string;
  createdAt: number;
  lastUsedAt: number;
  idleAt: number;
  hardAt: number;
  renewalDue: boolean;
  notificationsEnabled: boolean;
};

/** All transitions are synchronous after hashing. DO transactions serialize competing claims. */
export class AccessStore {
  readonly sql: PushSql;
  readonly transaction: <T>(fn: () => T) => T;
  constructor(
    sql: PushSql,
    transaction: <T>(fn: () => T) => T,
    initialHash: string,
    now = Date.now(),
  ) {
    this.sql = sql;
    this.transaction = transaction;
    sql.exec(`CREATE TABLE IF NOT EXISTS access_meta (id INTEGER PRIMARY KEY, initial_hash TEXT NOT NULL, initialized INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS access_keys (hash TEXT PRIMARY KEY, request TEXT, link TEXT) STRICT;
CREATE TABLE IF NOT EXISTS access_requests (request TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, claim_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, target TEXT, cycle INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, approver TEXT) STRICT;
CREATE TABLE IF NOT EXISTS access_links (request TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS access_notices (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, at INTEGER NOT NULL, target TEXT, exclude TEXT, queued INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS access_push (subscription TEXT PRIMARY KEY, session TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS access_limits (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, reset_at INTEGER NOT NULL) STRICT;`);
    const columns = new Set(
      this.all<{ name: string }>("PRAGMA table_info(sessions)").map(
        (c) => c.name,
      ),
    );
    for (const [name, definition] of Object.entries({
      created_at: "INTEGER NOT NULL DEFAULT 0",
      last_used_at: "INTEGER NOT NULL DEFAULT 0",
      absolute_at: "INTEGER NOT NULL DEFAULT 0",
      name: "TEXT NOT NULL DEFAULT 'Existing browser'",
      cycle: "INTEGER NOT NULL DEFAULT 0",
      hard_warned: "INTEGER NOT NULL DEFAULT 0",
      idle_warned: "INTEGER NOT NULL DEFAULT 0",
    })) {
      if (!columns.has(name))
        sql.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${definition}`);
    }
    if (!this.one("SELECT id FROM access_meta"))
      this.transaction(() => {
        const existing =
          this.one<{ n: number }>("SELECT count(*) AS n FROM sessions")!.n >
            0 ||
          !!this.one(
            "SELECT token_hash FROM sign_in_links WHERE used_at IS NOT NULL LIMIT 1",
          );
        sql.exec(
          "INSERT INTO access_meta VALUES (1, ?, ?)",
          initialHash,
          existing ? 1 : 0,
        );
        // Existing installs must never regain installer access after their sessions disappear.
        if (existing) {
          sql.exec(
            "INSERT OR IGNORE INTO access_keys (hash) VALUES (?)",
            initialHash,
          );
          sql.exec("DELETE FROM sign_in_links");
        }
        for (const row of this.all<Session>(
          "SELECT * FROM sessions WHERE created_at = 0 ORDER BY id_hash",
        )) {
          const hard = this.deadline(now, row.id_hash);
          sql.exec(
            "UPDATE sessions SET created_at = ?, last_used_at = ?, absolute_at = ?, expires_at = min(expires_at, ?) WHERE id_hash = ?",
            now,
            now,
            hard,
            now + IDLE,
            row.id_hash,
          );
        }
        // Old subscriptions have no session ownership. Require re-enabling them rather than leaking alerts.
        sql.exec("DELETE FROM push_subscriptions");
        sql.exec("DELETE FROM push_deliveries");
      });
  }
  one<T>(q: string, ...args: (string | number | null)[]): T | undefined {
    return this.sql.exec(q, ...args).toArray()[0] as T | undefined;
  }
  all<T>(q: string, ...args: (string | number | null)[]): T[] {
    return this.sql.exec(q, ...args).toArray() as T[];
  }
  live(hash: string, now = Date.now()): Session | undefined {
    const s = this.one<Session>(
      "SELECT * FROM sessions WHERE id_hash = ?",
      hash,
    );
    return s && s.expires_at > now && s.absolute_at > now ? s : undefined;
  }
  /** Distinct calendar deadlines for up to 16 devices, all no later than 180 days. */
  deadline(now: number, exclude = ""): number {
    const occupied = new Set(
      this.all<{ absolute_at: number }>(
        "SELECT absolute_at FROM sessions WHERE id_hash != ? AND expires_at > ? AND absolute_at > ?",
        exclude,
        now,
        now,
      ).map((s) => Math.floor(s.absolute_at / DAY)),
    );
    for (let offset = 0; offset < 16; offset++) {
      const at = now + HARD - offset * DAY;
      if (!occupied.has(Math.floor(at / DAY))) return at;
    }
    throw new Error("Device limit reached");
  }
  limit(id: string, max: number, window = 60_000, now = Date.now()): boolean {
    return this.limitAll([{ id, max }], window, now);
  }
  /** Counts one attempt against every limit, or against none when any of them is used up. */
  limitAll(limits: { id: string; max: number }[], window = 60_000, now = Date.now()): boolean {
    this.sql.exec("DELETE FROM access_limits WHERE reset_at <= ?", now);
    for (const { id, max } of limits) {
      const r = this.one<{ attempts: number }>(
        "SELECT attempts FROM access_limits WHERE id = ?",
        id,
      );
      if ((r?.attempts ?? 0) >= max) return false;
    }
    for (const { id } of limits)
      this.sql.exec(
        "INSERT INTO access_limits VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET attempts = attempts + 1",
        id,
        now + window,
      );
    return true;
  }
  async bootstrap(key: string): Promise<string | null> {
    const hash = await sha256Hex(key),
      token = randomToken(24),
      linkHash = await sha256Hex(token);
    return this.transaction(() => {
      const meta = this.one<{ initialized: number; initial_hash: string }>(
        "SELECT * FROM access_meta",
      )!;
      if (
        meta.initialized ||
        meta.initial_hash !== hash ||
        this.one("SELECT hash FROM access_keys WHERE hash = ?", hash)
      )
        return null;
      if (!this.limit("bootstrap", 5)) return null;
      this.sql.exec(
        "INSERT INTO sign_in_links (token_hash,expires_at) VALUES (?,?)",
        linkHash,
        Date.now() + LINK,
      );
      this.sql.exec(
        "INSERT INTO access_links VALUES (?,?,?)",
        crypto.randomUUID(),
        linkHash,
        "bootstrap",
      );
      return token;
    });
  }
  async makeLink(session: string, request: string): Promise<string | null> {
    const hash = await sha256Hex(session),
      token = await sha256Hex(`owner-link:${session}:${request}`),
      linkHash = await sha256Hex(token);
    return this.transaction(() => {
      if (!this.live(hash)) return null;
      const prior = this.one<{ hash: string }>(
        "SELECT hash FROM access_links WHERE request = ?",
        request,
      );
      if (prior)
        return prior.hash === linkHash && this.linkLive(linkHash)
          ? token
          : null;
      if (!this.limit(`links:${hash}`, 5)) return null;
      this.sql.exec(
        "INSERT INTO sign_in_links (token_hash,expires_at) VALUES (?,?)",
        linkHash,
        Date.now() + LINK,
      );
      this.sql.exec(
        "INSERT INTO access_links VALUES (?,?,?)",
        request,
        linkHash,
        "owner",
      );
      return token;
    });
  }
  linkLive(hash: string, now = Date.now()): boolean {
    const r = this.one<{ used_at: number | null; expires_at: number }>(
      "SELECT used_at,expires_at FROM sign_in_links WHERE token_hash = ?",
      hash,
    );
    return !!r && r.used_at === null && r.expires_at > now;
  }
  addSession(hash: string, name: string, now: number): void {
    if (
      this.all<Session>(
        "SELECT * FROM sessions WHERE expires_at > ? AND absolute_at > ?",
        now,
        now,
      ).length >= 16
    )
      throw new Error("Device limit reached");
    const hard = this.deadline(now);
    this.sql.exec(
      "INSERT INTO sessions (id_hash,expires_at,created_at,last_used_at,absolute_at,name) VALUES (?,?,?,?,?,?)",
      hash,
      now + IDLE,
      now,
      now,
      hard,
      name,
    );
    this.notice(
      `new:${hash}`,
      "New device signed in",
      `${name}. Review Devices if this wasn’t you.`,
      null,
      hash,
      now,
    );
  }
  async redeem(token: string, name: string): Promise<string | null> {
    const hash = await sha256Hex(token),
      session = randomToken(32),
      sh = await sha256Hex(session);
    return this.transaction(() => {
      const now = Date.now();
      if (!this.linkLive(hash, now)) return null;
      this.addSession(sh, name, now);
      this.sql.exec(
        "UPDATE sign_in_links SET used_at = ? WHERE token_hash = ?",
        now,
        hash,
      );
      const meta = this.one<{ initialized: number; initial_hash: string }>(
        "SELECT * FROM access_meta",
      )!;
      if (!meta.initialized) {
        this.sql.exec("UPDATE access_meta SET initialized = 1");
        this.sql.exec(
          "INSERT OR IGNORE INTO access_keys (hash) VALUES (?)",
          meta.initial_hash,
        );
        this.sql.exec(
          "UPDATE sign_in_links SET used_at = ? WHERE used_at IS NULL AND token_hash IN (SELECT hash FROM access_links WHERE kind = ?)",
          now,
          "bootstrap",
        );
      }
      return session;
    });
  }
  async recover(key: string, request: string): Promise<string | null> {
    const hash = await sha256Hex(key),
      token = await sha256Hex(`recovery:${key}:${request}`),
      linkHash = await sha256Hex(token);
    return this.transaction(() => {
      const meta = this.one<{ initial_hash: string }>(
        "SELECT initial_hash FROM access_meta",
      )!;
      if (hash === meta.initial_hash) return null;
      const old = this.one<{ request: string | null; link: string | null }>(
        "SELECT request,link FROM access_keys WHERE hash = ?",
        hash,
      );
      if (old)
        return old.request === request &&
          old.link === linkHash &&
          this.linkLive(linkHash)
          ? token
          : null;
      this.revokeAll();
      this.sql.exec(
        "INSERT INTO access_keys VALUES (?,?,?)",
        hash,
        request,
        linkHash,
      );
      this.sql.exec(
        "INSERT OR IGNORE INTO access_keys (hash) VALUES (?)",
        meta.initial_hash,
      );
      this.sql.exec("UPDATE access_meta SET initialized = 1");
      this.sql.exec(
        "INSERT INTO sign_in_links (token_hash,expires_at) VALUES (?,?)",
        linkHash,
        Date.now() + LINK,
      );
      this.sql.exec(
        "INSERT INTO access_links VALUES (?,?,?)",
        request,
        linkHash,
        "recovery",
      );
      return token;
    });
  }
  async start(request: string, name: string, targetSession: string | null) {
    const target = targetSession ? await sha256Hex(targetSession) : null;
    // Deterministic secrets make a lost response safely retryable, bound to a private request UUID.
    const requestHash = await sha256Hex(request);
    const secret = targetSession ?? request;
    const claim = await sha256Hex(`device-claim:${secret}:${request}`),
      ch = await sha256Hex(claim);
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const chars = Array.from(
      { length: 8 },
      (_, i) => letters[parseInt(claim.slice(i * 2, i * 2 + 2), 16) % 32],
    ).join("");
    const code = chars.slice(0, 4) + "-" + chars.slice(4),
      codeHash = await sha256Hex(normalizeCode(code));
    return this.transaction(() => {
      const now = Date.now(),
        s = target ? this.live(target, now) : undefined;
      if (target && !s) return null;
      const old = this.one<RequestRow>(
        "SELECT * FROM access_requests WHERE request = ?",
        requestHash,
      );
      if (old)
        return old.claim_hash === ch &&
          old.target === target &&
          old.state === "waiting" &&
          old.expires_at > now
          ? { code, claim, expiresAt: old.expires_at, renew: target !== null }
          : null;
      if (
        !this.limit("device-start", 20) ||
        (target && !this.limit(`renew:${target}`, 3))
      )
        return null;
      this.sql.exec(
        "DELETE FROM access_requests WHERE expires_at < ?",
        now - DAY,
      );
      this.sql.exec(
        "INSERT INTO access_requests (request,code_hash,claim_hash,name,target,cycle,expires_at,state) VALUES (?,?,?,?,?,?,?,?)",
        requestHash,
        codeHash,
        ch,
        name,
        target,
        s?.cycle ?? 0,
        now + LINK,
        "waiting",
      );
      return { code, claim, expiresAt: now + LINK, renew: target !== null };
    });
  }
  async review(session: string, code: string) {
    const sh = await sha256Hex(session),
      ch = await sha256Hex(normalizeCode(code));
    if (!this.live(sh) || !this.limit(`review:${sh}`, 10)) return null;
    const row = this.one<RequestRow>(
      "SELECT * FROM access_requests WHERE code_hash = ?",
      ch,
    );
    if (
      !row ||
      row.state !== "waiting" ||
      row.expires_at <= Date.now() ||
      row.target === sh
    )
      return null;
    if (row.target && !this.live(row.target)) return null;
    return {
      name: row.name,
      renew: row.target !== null,
      code,
      expiresAt: row.expires_at,
    };
  }
  async approve(
    session: string,
    code: string,
    deny: boolean,
  ): Promise<boolean> {
    const sh = await sha256Hex(session),
      ch = await sha256Hex(normalizeCode(code));
    return this.transaction(() => {
      if (!this.live(sh) || !this.limit(`approve:${sh}`, 10)) return false;
      const r = this.one<RequestRow>(
        "SELECT * FROM access_requests WHERE code_hash = ?",
        ch,
      );
      if (
        !r ||
        r.state !== "waiting" ||
        r.expires_at <= Date.now() ||
        r.target === sh ||
        (r.target && !this.live(r.target))
      )
        return false;
      this.sql.exec(
        "UPDATE access_requests SET state = ?, approver = ? WHERE code_hash = ?",
        deny ? "denied" : "approved",
        sh,
        ch,
      );
      return true;
    });
  }
  async claim(claim: string, targetSession: string | null) {
    const ch = await sha256Hex(claim),
      sh = targetSession ? await sha256Hex(targetSession) : null;
    const session = await sha256Hex("claimed-session:" + claim),
      newHash = await sha256Hex(session);
    return this.transaction(() => {
      const now = Date.now(),
        r = this.one<RequestRow>(
          "SELECT * FROM access_requests WHERE claim_hash = ?",
          ch,
        );
      if (!r || r.expires_at <= now || r.state === "denied")
        return { state: "gone" as const };
      if (r.state === "claimed")
        return r.target &&
          sh === r.target &&
          this.live(sh)?.cycle === r.cycle + 1
          ? { state: "done" as const, session: null, renewed: true }
          : !r.target && this.live(newHash)
            ? { state: "done" as const, session, renewed: false }
            : { state: "gone" as const };
      if (r.target && (!sh || r.target !== sh || !this.live(sh, now)))
        return { state: "gone" as const };
      if (r.state === "waiting") return { state: "waiting" as const };
      if (!r.approver || !this.live(r.approver, now))
        return { state: "gone" as const };
      if (r.target) {
        const s = this.live(r.target, now)!;
        if (s.cycle !== r.cycle) return { state: "gone" as const };
        const hard = this.deadline(now, r.target);
        this.sql.exec(
          "UPDATE sessions SET created_at = ?,last_used_at = ?,absolute_at = ?,expires_at = ?,cycle = cycle + 1,hard_warned = 0,idle_warned = 0 WHERE id_hash = ?",
          now,
          now,
          hard,
          now + IDLE,
          r.target,
        );
        this.sql.exec(
          "DELETE FROM push_deliveries WHERE json_extract(data, '$.notification.id') IN (SELECT id FROM access_notices WHERE target = ?)",
          r.target,
        );
        this.sql.exec("DELETE FROM access_notices WHERE target = ?", r.target);
      } else this.addSession(newHash, r.name, now);
      this.sql.exec(
        "UPDATE access_requests SET state = 'claimed' WHERE claim_hash = ?",
        ch,
      );
      return {
        state: "done" as const,
        session: r.target ? null : session,
        renewed: r.target !== null,
      };
    });
  }
  touch(hash: string, now = Date.now()): number | null {
    const s = this.live(hash, now);
    if (!s) return null;
    const until = Math.min(now + IDLE, s.absolute_at);
    this.sql.exec(
      "UPDATE sessions SET last_used_at = ?,expires_at = ?,idle_warned = 0 WHERE id_hash = ?",
      now,
      now + IDLE,
      hash,
    );
    this.sql.exec(
      "DELETE FROM push_deliveries WHERE json_extract(data, '$.notification.id') IN (SELECT id FROM access_notices WHERE target = ? AND id LIKE 'idle:%')",
      hash,
    );
    this.sql.exec(
      "DELETE FROM access_notices WHERE target = ? AND id LIKE 'idle:%'",
      hash,
    );
    return until;
  }
  devices(hash: string, now = Date.now()): Device[] {
    return this.all<Session>(
      "SELECT * FROM sessions WHERE expires_at > ? AND absolute_at > ? ORDER BY created_at",
      now,
      now,
    ).map((s) => ({
      id: s.id_hash,
      current: s.id_hash === hash,
      name: s.name,
      createdAt: s.created_at,
      lastUsedAt: s.last_used_at,
      idleAt: s.expires_at,
      hardAt: s.absolute_at,
      renewalDue: s.absolute_at - now <= HARD_WARNING,
      notificationsEnabled: !!this.one(
        "SELECT subscription FROM access_push WHERE session = ?",
        s.id_hash,
      ),
    }));
  }
  revoke(hash: string): void {
    this.sql.exec("DELETE FROM sessions WHERE id_hash = ?", hash);
    this.sql.exec(
      "DELETE FROM push_deliveries WHERE subscription IN (SELECT subscription FROM access_push WHERE session = ?)",
      hash,
    );
    this.sql.exec(
      "DELETE FROM push_subscriptions WHERE id IN (SELECT subscription FROM access_push WHERE session = ?)",
      hash,
    );
    this.sql.exec("DELETE FROM access_push WHERE session = ?", hash);
    this.sql.exec(
      "DELETE FROM access_requests WHERE target = ? OR approver = ?",
      hash,
      hash,
    );
  }
  revokeAll(): void {
    this.sql.exec("DELETE FROM sessions");
    this.sql.exec("DELETE FROM sign_in_links");
    this.sql.exec("DELETE FROM access_links");
    this.sql.exec("DELETE FROM access_requests");
    this.sql.exec("DELETE FROM push_deliveries");
    this.sql.exec("DELETE FROM push_subscriptions");
    this.sql.exec("DELETE FROM access_push");
    this.sql.exec("DELETE FROM access_notices");
  }
  notice(
    id: string,
    title: string,
    body: string,
    target: string | null,
    exclude: string | null,
    now: number,
  ): void {
    this.sql.exec(
      "INSERT OR IGNORE INTO access_notices (id,title,body,url,at,target,exclude) VALUES (?,?,?,?,?,?,?)",
      id,
      title,
      body,
      "/devices",
      now,
      target,
      exclude,
    );
  }
  warnings(now = Date.now()): void {
    for (const s of this.all<Session>("SELECT * FROM sessions")) {
      if (!this.live(s.id_hash, now)) {
        this.revoke(s.id_hash);
        continue;
      }
      if (s.absolute_at - now <= HARD_WARNING && !s.hard_warned) {
        this.notice(
          `hard:${s.id_hash}:${s.cycle}`,
          "Renew your Pitwall sign-in",
          `${s.name} expires on ${new Date(s.absolute_at).toISOString().slice(0, 10)}. Approve renewal from another signed-in device.`,
          s.id_hash,
          null,
          now,
        );
        this.sql.exec(
          "UPDATE sessions SET hard_warned = 1 WHERE id_hash = ?",
          s.id_hash,
        );
      }
      if (s.expires_at - now <= IDLE_WARNING && !s.idle_warned) {
        this.notice(
          `idle:${s.id_hash}:${s.last_used_at}`,
          "Open Pitwall to keep alerts working",
          `${s.name} will be signed out after 30 days without use. Open the app before ${new Date(s.expires_at).toISOString().slice(0, 10)} to keep its alerts.`,
          s.id_hash,
          null,
          now,
        );
        this.sql.exec(
          "UPDATE sessions SET idle_warned = 1 WHERE id_hash = ?",
          s.id_hash,
        );
      }
    }
    this.sql.exec("DELETE FROM access_notices WHERE at < ?", now - 30 * DAY);
  }
  next(now = Date.now()): number | undefined {
    const deadlines = this.all<Session>("SELECT * FROM sessions").flatMap(
      (s) => [
        s.expires_at,
        s.absolute_at,
        ...(s.idle_warned ? [] : [s.expires_at - IDLE_WARNING]),
        ...(s.hard_warned ? [] : [s.absolute_at - HARD_WARNING]),
      ],
    );
    return deadlines.length
      ? Math.max(now + 100, Math.min(...deadlines))
      : undefined;
  }
  notices(hash: string): AccessNotice[] {
    return this.all<AccessNotice>(
      "SELECT * FROM access_notices WHERE exclude IS NULL OR exclude != ? ORDER BY at DESC LIMIT 12",
      hash,
    );
  }
  pendingNotices(): AccessNotice[] {
    return this.all<AccessNotice>(
      "SELECT * FROM access_notices WHERE queued = 0",
    );
  }
}

import { AccessStore } from "./access/store.ts";
import { Mcp } from "./mcp/index.ts";
import { PushStore } from "./push/store.ts";
import { z } from "zod";
import { DurableObject } from "cloudflare:workers";
import { AUTHORED_SKILLS_FEATURE, DAEMON_KEY_HEADER, DAEMON_KEY_REVOKED, DISMISS_UNTRACKED_FEATURE, Job, JobId, LoadoutStatus, LoginEnvelope, PUBLISH_FEATURE, PublishError, PushRegistration, emptyLoadout, parseDaemonMessage, parseTranscriptFrame, type GithubLogin, type LoginFlow, type LoginTarget, type DashboardMessage, type ItemKey, type JobPr, type Loadout, type LoadoutSummary, type Resolution, type ToolUpdateAction, type Worker } from "@pitwall/protocol";
import { safeEqual, bearer, json, normalizeCode, randomCode, randomToken, sha256Hex } from "./util.ts";

export interface Env {
  OWNER: DurableObjectNamespace<Owner>;
  PITWALL_ADMIN_KEY?: string;
}

const PAIRING_TTL_MS = 10 * 60_000;
/** Open pairings each pool may hold. Owner invites draw from their own pool, so public requests can't fill it. */
const OPEN_PAIRINGS = { public: 10, owner: 5 } as const;
/** Public pairing starts per window, per source address and in total. */
const PAIR_STARTS = { source: 5, all: 30, windowMs: 10 * 60_000 } as const;
const OPEN_INVITES = 5;
const DAY_MS = 24 * 3600_000;
const RESOLUTION_TTL_MS = 3600_000;
const RUNNING = "('submitted', 'working', 'input-required')";
// A publication can push for two minutes and call gh several times. After this the page offers a retry.
const PUBLISH_TTL_MS = 5 * 60_000;
// A daemon restart or a network change drops the link for a few seconds. Pages call a computer
// offline only after this long without contact, so a brief drop never flashes "offline".
export const RECONNECT_GRACE_MS = 15_000;
// Jobs in these states may still be committing, so the daemon refuses to publish them.
const BUSY = ["submitted", "working"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS job_commands (seq INTEGER PRIMARY KEY AUTOINCREMENT, daemon TEXT NOT NULL, job TEXT NOT NULL, UNIQUE(daemon, job)) STRICT;
CREATE TABLE IF NOT EXISTS sign_in_links (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used_at INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS daemon_capabilities (daemon TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS job_publishes (
  daemon TEXT NOT NULL, job TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL, error TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (daemon, job)
) STRICT;
CREATE TABLE IF NOT EXISTS pairings (
  code_hash TEXT PRIMARY KEY,
  claim_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  claimed_at INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS pair_invites (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used_at INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS daemons (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  paired_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER,
  acked_seq INTEGER NOT NULL DEFAULT 0,
  version TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS workers (daemon TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (daemon, id)) STRICT;
CREATE TABLE IF NOT EXISTS jobs (daemon TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (daemon, id)) STRICT;
CREATE TABLE IF NOT EXISTS messages (
  daemon TEXT NOT NULL, id TEXT NOT NULL, job TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (daemon, id)
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_job ON messages (daemon, job);
CREATE TABLE IF NOT EXISTS events (
  daemon TEXT NOT NULL, id TEXT NOT NULL, job TEXT NOT NULL, data TEXT NOT NULL, received_at INTEGER NOT NULL,
  PRIMARY KEY (daemon, id)
) STRICT;
CREATE INDEX IF NOT EXISTS events_by_job ON events (daemon, job);
CREATE TABLE IF NOT EXISTS login_flows (daemon TEXT NOT NULL, tool TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (daemon, tool)) STRICT;
CREATE TABLE IF NOT EXISTS integrations (daemon TEXT NOT NULL, name TEXT NOT NULL, login TEXT NOT NULL, PRIMARY KEY (daemon, name)) STRICT;
CREATE TABLE IF NOT EXISTS loadouts (daemon TEXT PRIMARY KEY, data TEXT NOT NULL, restore TEXT NOT NULL, saved_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS loadout_status (daemon TEXT PRIMARY KEY, data TEXT NOT NULL, received_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS loadout_resolutions (
  request TEXT PRIMARY KEY, daemon TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL
) STRICT;
`;

type PairingRow = { name: string; expires_at: number; approved_at: number | null; claimed_at: number | null };
type PairingState = "waiting" | "approved" | "claimed" | "expired";

const pairingState = (p: PairingRow, now: number): PairingState =>
  p.claimed_at !== null ? "claimed" : p.expires_at <= now ? "expired" : p.approved_at !== null ? "approved" : "waiting";

export type Pairing = { code: string; claim: string; expiresAt: number };
/** Who asked to pair: anyone on the network, or a computer holding an owner invite. */
export type PairSource = { kind: "public"; address: string } | { kind: "owner"; invite: string };
export type PairStart = { ok: true; pairing: Pairing } | { ok: false; reason: "limited" | "full" | "invite" };
export type PendingPairing = { id: string; name: string; origin: "public" | "owner"; state: "waiting" | "approved"; createdAt: number; expiresAt: number };
export type Approval = { ok: true; name: string } | { ok: false; reason: "unknown" | "expired" | "used" };
export type Claim = { status: "waiting" } | { status: "paired"; daemonId: string; key: string } | { status: "gone" };

export type SavedLoadout = { loadout: Loadout; restore: ItemKey[]; savedAt: number };
export type LoadoutSave = { status: 200; revision: number } | { status: 404 | 409 | 503; error: string };
export type ResolveStart = { status: 202; request: string } | { status: 404 | 503; error: string };
/** The page's view of a job's latest "Open PR" request. A success clears it, because the job then carries its `pr`. */
export type PublishView = { supported: boolean; state: "idle" | "pending" | "failed"; error?: PublishError };
export type PublishStart = { status: 200 | 202 | 404 | 409 | 503; error?: string; pr?: JobPr };

export type ResolutionState = { state: "pending" } | { state: "done"; result: Resolution };

export type DaemonView = {
  id: string;
  name: string;
  version: string | null;
  pairedAt: number;
  revoked: boolean;
  lastSeenAt: number | null;
  ackedSeq: number;
  connected: boolean;
};

type Row = Record<string, unknown>;
const Viewer = z.object({ daemon: z.string(), job: z.string(), stream: z.string().uuid(), sessionHash: z.string() });
type Viewer = z.infer<typeof Viewer>;

const ack = (upTo: number) => JSON.stringify({ type: "ack", upTo } satisfies DashboardMessage);
// The daemon applies a revision once and treats a repeat as a no-op, so these need no ack.
const applyFrame = ({ loadout, restore }: SavedLoadout) =>
  JSON.stringify({ type: "loadout.apply", seq: 1, loadout, restore } satisfies DashboardMessage);

const seqOf = (raw: unknown): number | undefined => {
  const seq = typeof raw === "object" && raw !== null && "seq" in raw ? raw.seq : undefined;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
};

function parseJson(data: string | ArrayBuffer): unknown {
  if (typeof data !== "string") return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/**
 * The owner's one Durable Object: sign-in, pairing, and the state each daemon syncs over its
 * WebSocket. Daemon tables hold what the daemon sent, keyed by daemon and id. Transcripts are
 * never stored.
 */
export class Owner extends DurableObject<Env> {
  readonly #sql: SqlStorage;
  readonly #push: PushStore;
  readonly #mcp: Mcp;
  #access!: AccessStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec(SCHEMA);
    if (!this.#one("SELECT 1 FROM pragma_table_info('daemons') WHERE name = 'revoked_at'")) {
      ctx.storage.transactionSync(() => {
        this.#sql.exec("ALTER TABLE daemons ADD COLUMN revoked_at INTEGER");
        this.#sql.exec("DROP VIEW IF EXISTS paired_daemons");
        this.#sql.exec("UPDATE daemons SET revoked_at = ?, key_hash = lower(hex(randomblob(32))) WHERE key_hash = 'revoked:' || id", Date.now());
      });
    }
    this.#sql.exec("CREATE VIEW IF NOT EXISTS paired_daemons AS SELECT * FROM daemons WHERE revoked_at IS NULL");
    this.#migratePairings();
    this.#push = new PushStore(this.#sql);
    this.#mcp = new Mcp({sql:this.#sql,
      loadout: daemon => this.#savedLoadout(daemon)?.loadout ?? emptyLoadout,
      saveLoadout: this.saveLoadout.bind(this),
      schedule:()=>this.#schedulePush(), session:async request=>{
      const url=new URL(request.url),name=url.protocol==='https:'?'__Host-pitwall':'pitwall_session';
      const token=(request.headers.get('cookie')??'').split(';').map(part=>part.trim().split('=')).find(part=>part[0]===name)?.[1];
      return token&&await this.sessionValid(token)?token:null;
    },computers:()=>this.pairedComputers().map(d=>({...d,connected:this.#link(d.id)!==undefined})),send:(daemon,message)=>{const link=this.#link(daemon);if(!link)return false;try{link.send(JSON.stringify(message));return true}catch{return false}}});
    ctx.blockConcurrencyWhile(async () => {
      await this.#mcp.migrateRequests();
      this.#access = new AccessStore(this.#sql, fn => ctx.storage.transactionSync(fn), await sha256Hex(env.PITWALL_ADMIN_KEY ?? ''));
      await this.#schedulePush();
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  #one<T>(query: string, ...args: unknown[]): T | null {
    return (this.#sql.exec(query, ...args).toArray()[0] as T | undefined) ?? null;
  }

  #all<T>(query: string, ...args: unknown[]): T[] {
    return this.#sql.exec(query, ...args).toArray() as T[];
  }

  // ---- sign-in ----------------------------------------------------------------

  async createSignInLink(): Promise<string | null> { return this.#access.bootstrap(this.env.PITWALL_ADMIN_KEY ?? ''); }
  async redeemSignInLink(token: string, name = 'Browser') {
    const kind=this.#access.one<{kind:string}>('SELECT kind FROM access_links WHERE hash = ?',await sha256Hex(token))?.kind;
    const session = await this.#access.redeem(token, name);
    await this.#schedulePush(); return session ? {session,recovered:kind==='recovery'} : null;
  }
  async sessionValid(session: string): Promise<boolean> { return !!this.#access.live(await sha256Hex(session)); }
  async endSession(session: string): Promise<void> { this.#access.revoke(await sha256Hex(session)); this.#closeExpiredViewers(); }
  async accessLimit(id: string): Promise<boolean> { return this.#access.limit(id, id.startsWith('claim:')?120:10, 60_000); }
  async accessState(session: string) {
    const hash = await sha256Hex(session); if (!this.#access.live(hash)) return null;
    this.#access.warnings(); await this.#schedulePush();
    return { devices: this.#access.devices(hash), notices: this.#access.notices(hash) };
  }
  async accessTouch(session: string) { const until=this.#access.touch(await sha256Hex(session)); await this.#schedulePush(); return until; }
  async accessLink(session: string, request: string) { const token=await this.#access.makeLink(session,request);return token?{token,expiresAt:this.#access.one<{expires_at:number}>('SELECT expires_at FROM sign_in_links WHERE token_hash = ?',await sha256Hex(token))!.expires_at}:null; }
  async accessRecover(key: string, request: string) { if(!safeEqual(key,this.env.PITWALL_ADMIN_KEY??''))return null; const token=await this.#access.recover(key,request); this.#closeExpiredViewers(); await this.#schedulePush(); return token?{token,expiresAt:this.#access.one<{expires_at:number}>('SELECT expires_at FROM sign_in_links WHERE token_hash = ?',await sha256Hex(token))!.expires_at}:null; }
  async accessStart(request: string, name: string, target: string|null) { return this.#access.start(request,name,target); }
  async accessReview(session: string, code: string) { return this.#access.review(session,code); }
  async accessApprove(session: string, code: string, deny: boolean) { return this.#access.approve(session,code,deny); }
  async accessClaim(claim: string, session: string|null) { const result=await this.#access.claim(claim,session); await this.#schedulePush(); return result; }
  async accessRevoke(session: string, id: string) { if (!await this.sessionValid(session)) return false; this.#access.revoke(id); this.#closeExpiredViewers(); return true; }
  async accessRevokeAll(session: string) { if (!await this.sessionValid(session)) return false; this.#access.revokeAll(); this.#closeExpiredViewers(); return true; }
  #closeExpiredViewers(): void {
    for (const ws of this.ctx.getWebSockets('viewer')) { const view=this.#viewer(ws); if(view&&!this.#access.live(view.sessionHash)){this.#closeReader(view);ws.close(1008,'Signed out');} }
  }

  // ---- pairing ----------------------------------------------------------------

  /** Pairings made before the pools existed count as public requests with a fresh id. */
  #migratePairings(): void {
    const columns = new Set(this.#all<{ name: string }>("PRAGMA table_info(pairings)").map((c) => c.name));
    if (!columns.has("id")) this.#sql.exec("ALTER TABLE pairings ADD COLUMN id TEXT");
    if (!columns.has("origin")) this.#sql.exec("ALTER TABLE pairings ADD COLUMN origin TEXT NOT NULL DEFAULT 'public'");
    if (!columns.has("created_at")) this.#sql.exec("ALTER TABLE pairings ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0");
    this.#sql.exec("UPDATE pairings SET id = lower(hex(randomblob(16))) WHERE id IS NULL");
  }

  /**
   * A new pairing for a daemon. Public requests are rate limited per source and in total, and
   * share the public pool. A valid owner invite skips the limits and uses the owner pool.
   */
  async startPairing(name: string, source: PairSource): Promise<PairStart> {
    const code = randomCode();
    const claim = randomToken(24);
    const [codeHash, claimHash, sourceHash] = await Promise.all([
      sha256Hex(normalizeCode(code)),
      sha256Hex(claim),
      sha256Hex(source.kind === "owner" ? `pair-invite:${source.invite}` : `pair-source:${source.address}`),
    ]);
    return this.ctx.storage.transactionSync((): PairStart => {
      const now = Date.now();
      this.#sql.exec("DELETE FROM pairings WHERE expires_at < ?", now - DAY_MS);
      this.#purgeInvites(now);
      if (source.kind === "owner") {
        const invite = this.#one<{ used_at: number | null; expires_at: number }>("SELECT used_at, expires_at FROM pair_invites WHERE hash = ?", sourceHash);
        if (invite === null || invite.used_at !== null || invite.expires_at <= now) return { ok: false, reason: "invite" };
        if (this.#openPairings("owner", now) >= OPEN_PAIRINGS.owner) return { ok: false, reason: "full" };
        this.#sql.exec("UPDATE pair_invites SET used_at = ? WHERE hash = ?", now, sourceHash);
      } else {
        // A refused start, for a full pool or a used-up limit, counts against neither limit,
        // so refused sources add no rows.
        if (this.#openPairings("public", now) >= OPEN_PAIRINGS.public) return { ok: false, reason: "full" };
        const allowed = this.#access.limitAll([
          { id: `pair-source:${sourceHash}`, max: PAIR_STARTS.source },
          { id: "pair-all", max: PAIR_STARTS.all },
        ], PAIR_STARTS.windowMs, now);
        if (!allowed) return { ok: false, reason: "limited" };
      }
      const expiresAt = now + PAIRING_TTL_MS;
      this.#sql.exec(
        "INSERT INTO pairings (code_hash, claim_hash, name, expires_at, id, origin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        codeHash,
        claimHash,
        name,
        expiresAt,
        crypto.randomUUID(),
        source.kind,
        now,
      );
      return { ok: true, pairing: { code, claim, expiresAt } };
    });
  }

  #openPairings(origin: "public" | "owner", now: number): number {
    return this.#one<{ n: number }>(
      "SELECT count(*) AS n FROM pairings WHERE expires_at > ? AND claimed_at IS NULL AND origin = ?",
      now,
      origin,
    )?.n ?? 0;
  }

  /** An expired invite can never be used, whether or not it was spent. */
  #purgeInvites(now: number): void {
    this.#sql.exec("DELETE FROM pair_invites WHERE expires_at <= ?", now);
  }

  /** A single-use invite that lets one computer start pairing from the owner pool. */
  async createPairingInvite(): Promise<{ invite: string; expiresAt: number } | null> {
    const invite = randomToken(24);
    const hash = await sha256Hex(`pair-invite:${invite}`);
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.#purgeInvites(now);
      const open = this.#one<{ n: number }>("SELECT count(*) AS n FROM pair_invites WHERE used_at IS NULL")?.n ?? 0;
      if (open >= OPEN_INVITES) return null;
      const expiresAt = now + PAIRING_TTL_MS;
      this.#sql.exec("INSERT INTO pair_invites (hash, expires_at) VALUES (?, ?)", hash, expiresAt);
      return { invite, expiresAt };
    });
  }

  /** Pairing requests that hold a slot: not yet claimed and not expired. */
  async pendingPairings(): Promise<PendingPairing[]> {
    const now = Date.now();
    return this.#all<{ id: string; name: string; origin: string; approved_at: number | null; created_at: number; expires_at: number }>(
      "SELECT id, name, origin, approved_at, created_at, expires_at FROM pairings WHERE expires_at > ? AND claimed_at IS NULL ORDER BY created_at, id",
      now,
    ).map((p) => ({
      id: p.id,
      name: p.name,
      origin: p.origin === "owner" ? "owner" : "public",
      state: p.approved_at === null ? "waiting" : "approved",
      createdAt: p.created_at,
      expiresAt: p.expires_at,
    }));
  }

  /** Cancels one unclaimed pairing, or all of them when `id` is null. Returns how many ended. */
  async cancelPairings(id: string | null): Promise<number> {
    const cursor = id === null
      ? this.#sql.exec("DELETE FROM pairings WHERE claimed_at IS NULL")
      : this.#sql.exec("DELETE FROM pairings WHERE claimed_at IS NULL AND id = ?", id);
    return cursor.rowsWritten;
  }

  /** The owner typed `code` on the dashboard. */
  async approvePairing(code: string): Promise<Approval> {
    const hash = await sha256Hex(normalizeCode(code));
    const pairing = this.#one<PairingRow>(
      "SELECT name, expires_at, approved_at, claimed_at FROM pairings WHERE code_hash = ?",
      hash,
    );
    if (pairing === null) return { ok: false, reason: "unknown" };
    switch (pairingState(pairing, Date.now())) {
      case "waiting":
        this.#sql.exec("UPDATE pairings SET approved_at = ? WHERE code_hash = ?", Date.now(), hash);
        return { ok: true, name: pairing.name };
      case "expired":
        return { ok: false, reason: "expired" };
      case "approved":
      case "claimed":
        return { ok: false, reason: "used" };
    }
  }

  /** The daemon polls with its claim secret. Once the owner approved, the first claim gets the key. */
  async claimPairing(claim: string): Promise<Claim> {
    const key = randomToken(32);
    const [claimHash, keyHash] = await Promise.all([sha256Hex(claim), sha256Hex(key)]);
    const pairing = this.#one<PairingRow>(
      "SELECT name, expires_at, approved_at, claimed_at FROM pairings WHERE claim_hash = ?",
      claimHash,
    );
    if (pairing === null) return { status: "gone" };
    const now = Date.now();
    switch (pairingState(pairing, now)) {
      case "waiting":
        return { status: "waiting" };
      case "approved": {
        const daemonId = crypto.randomUUID();
        this.ctx.storage.transactionSync(() => {
          this.#sql.exec("UPDATE pairings SET claimed_at = ? WHERE claim_hash = ?", now, claimHash);
          this.#sql.exec(
            "INSERT INTO daemons (id, key_hash, name, paired_at) VALUES (?, ?, ?, ?)",
            daemonId,
            keyHash,
            pairing.name,
            now,
          );
        });
        return { status: "paired", daemonId, key };
      }
      case "expired":
      case "claimed":
        return { status: "gone" };
    }
  }

  pairedComputers() {
    return this.#all<{ id: string; name: string; pairedAt: number }>(
      "SELECT id, name, paired_at AS pairedAt FROM paired_daemons ORDER BY paired_at",
    );
  }

  revokeComputer(daemon: string): boolean {
    if (!this.#one("SELECT id FROM daemons WHERE id = ?", daemon)) return false;
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("UPDATE daemons SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", Date.now(), daemon);
      this.#sql.exec("DELETE FROM job_commands WHERE daemon = ?", daemon);
      this.#sql.exec("DELETE FROM job_publishes WHERE daemon = ? AND state = 'pending'", daemon);
      this.#sql.exec("DELETE FROM loadout_resolutions WHERE daemon = ? AND result IS NULL", daemon);
      this.#expireLoginFlows(daemon, true);
      this.#mcp.revokeComputer(daemon);
    });
    for (const tag of [daemon, `viewer:${daemon}`]) {
      for (const socket of this.ctx.getWebSockets(tag)) socket.close(DAEMON_KEY_REVOKED, "Computer key revoked");
    }
    return true;
  }

  // ---- the daemon link ----------------------------------------------------------

  /** Accepts a daemon's WebSocket when its key is known. The first frame is an ack of what is already stored. */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname === "/connectors" || url.pathname.startsWith("/oauth/") || url.pathname.startsWith("/.well-known/")) return this.#mcp.fetch(request);
    if (url.pathname === "/api/job/transcript") {
      const cookieName = url.protocol === "https:" ? "__Host-pitwall" : "pitwall_session";
      const session = (request.headers.get("cookie") ?? "").split(";").map(p => p.trim().split("=")).find(p => p[0] === cookieName)?.[1];
      if (!session || !await this.sessionValid(session)) return json({ error: "Sign in first." }, 401);
      if (request.headers.get("origin") !== url.origin) return json({ error: "Bad origin" }, 403);
      const daemon = url.searchParams.get("daemon"), job = url.searchParams.get("job");
      if (!daemon || !job) return json({ error: "Pass daemon and job." }, 400);
      return this.#transcript(request, daemon, job, session);
    }

    const key = bearer(request);
    const daemon =
      key === null
        ? null
        : this.#one<{ id: string; acked_seq: number }>(
            "SELECT id, acked_seq FROM paired_daemons WHERE key_hash = ?",
            await sha256Hex(key),
          );
    if (request.method === "HEAD") {
      return new Response(null, { status: daemon ? 204 : 401, headers: { "cache-control": "no-store", [DAEMON_KEY_HEADER]: daemon ? "valid" : "rejected" } });
    }
    if (daemon === null) return json({ error: "Unknown daemon key. Pair this computer again." }, 401);
    for (const old of this.ctx.getWebSockets(daemon.id)) old.close(4000, "Replaced by a newer connection");
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [daemon.id]);
    server.send(ack(daemon.acked_seq));
    for (const pending of this.#all<{ seq: number; job: string }>("SELECT seq, job FROM job_commands WHERE daemon = ? ORDER BY seq", daemon.id)) {
      server.send(JSON.stringify({ type: "job.stop", seq: pending.seq, job: pending.job }));
    }
    this.#mcp.reconnect(daemon.id);
    // Delivers a save the daemon missed while offline. A revision it already has changes nothing.
    const saved = this.#savedLoadout(daemon.id);
    if (saved !== null) server.send(applyFrame(saved));
    // A reconnect gets new readers only when the browser explicitly reopens the stream.
    for (const viewer of this.ctx.getWebSockets(`viewer:${daemon.id}`)) viewer.close(1012, "Computer reconnected");
    this.#sql.exec("UPDATE daemons SET last_seen_at = ? WHERE id = ?", Date.now(), daemon.id);
    return new Response(null, { status: 101, webSocket: client });
  }

  #viewer(ws: WebSocket): Viewer | undefined {
    try { return Viewer.safeParse(ws.deserializeAttachment()).data; } catch { return undefined; }
  }

  #viewerLive(view: Viewer): boolean {
    return !!this.#access.live(view.sessionHash);
  }

  #closeReader(view: Viewer): void {
    const daemon = this.#link(view.daemon);
    if (daemon) {
      try { daemon.send(JSON.stringify({ type: "transcript.close", seq: 1, job: view.job, stream: view.stream })); } catch {}
    }
  }

  override webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): void {
    if (this.#viewer(ws)) return;
    const [daemon] = this.ctx.getTags(ws);
    if (!daemon || !this.#paired(daemon)) return;
    const raw = parseJson(data);
    const transient = parseTranscriptFrame(raw);
    if (transient.ok) {
      const frame = transient.message;
      for (const viewer of this.ctx.getWebSockets(`viewer:${daemon}`)) {
        const view = this.#viewer(viewer);
        if (!view || view.stream !== frame.stream || view.job !== frame.job) continue;
        if (!this.#viewerLive(view) || viewer.bufferedAmount > 256 * 1024) {
          this.#closeReader(view); viewer.close(1008, "Viewer expired or too slow"); continue;
        }
        viewer.send(JSON.stringify(frame));
        if (frame.done) { this.#closeReader(view); viewer.close(1000, "Stream ended"); }
      }
      return;
    }
    // Transient frames are never put through the durable receive or acknowledgment path.
    if (typeof raw === "object" && raw !== null && "type" in raw && raw.type === "transcript.data") return;
    const setup = parseDaemonMessage(raw);
    if (setup.ok && setup.message.type === "loadout.request") {
      // Replayed requests get a fresh snapshot too. No restore permission is inferred.
      ws.send(JSON.stringify({ type: "loadout.snapshot", seq: 1, request: setup.message.request,
        loadout: this.#savedLoadout(daemon)?.loadout ?? emptyLoadout } satisfies DashboardMessage));
    }
    ws.send(ack(this.#receive(daemon, data)));
    this.ctx.waitUntil(this.#schedulePush());
  }

  override webSocketClose(ws: WebSocket): void {
    const view = this.#viewer(ws);
    if (view) this.#closeReader(view);
    else {
      const [daemon] = this.ctx.getTags(ws);
      // The grace window for showing the computer offline starts when its link drops.
      if (daemon) this.#sql.exec("UPDATE daemons SET last_seen_at = ? WHERE id = ?", Date.now(), daemon);
      if (daemon) for (const viewer of this.ctx.getWebSockets(`viewer:${daemon}`)) viewer.close(1012, "Computer disconnected");
    }
    try { ws.close(); } catch {}
  }

  override webSocketError(ws: WebSocket): void { this.webSocketClose(ws); }

  /** Authenticated browser subscription. The attachment contains routing only, never transcript text. */
  async #transcript(request: Request, daemon: string, job: string, session: string): Promise<Response> {
    if (!this.#one("SELECT id FROM jobs WHERE daemon = ? AND id = ?", daemon, job)) return json({ error: "Job not found." }, 404);
    const sessionHash = await sha256Hex(session);
    if (!this.#paired(daemon)) return json({ error: "Computer not found." }, 404);
    const link = this.#link(daemon);
    if (!link) return json({ error: "Computer offline." }, 503);
    if (this.ctx.getWebSockets("viewer").length >= 16) return json({ error: "Too many open transcripts." }, 429);
    if (request.headers.get("upgrade") !== "websocket") return json({ error: "Expected a WebSocket upgrade." }, 426);
    const view: Viewer = { daemon, job, stream: crypto.randomUUID(), sessionHash };
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, ["viewer", `viewer:${daemon}`]);
    server.serializeAttachment(view);
    link.send(JSON.stringify({ type: "transcript.open", seq: 1, job, stream: view.stream }));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A repeated stop targets the same durable command until it is acknowledged. */
  stopJob(daemon: string, job: string): { status: number; error?: string } {
    if (!this.#paired(daemon)) return { status: 404, error: "Computer not found." };
    const row = this.#one<{ data: string }>("SELECT data FROM jobs WHERE daemon = ? AND id = ?", daemon, job);
    if (!row) return { status: 404, error: "Job not found." };
    const record = Job.parse(JSON.parse(row.data));
    if (record.dismissed) return { status: 200 };
    if (record.untracked && !this.#can(daemon, DISMISS_UNTRACKED_FEATURE)) {
      return { status: 409, error: "Update Pitwall on this computer to dismiss external sessions." };
    }
    if (!record.untracked && !["submitted", "working", "input-required"].includes(record.state)) return { status: 200 };
    const link = this.#link(daemon);
    if (!link) return { status: 503, error: "Computer offline. Reconnect before stopping this job." };
    this.#sql.exec("INSERT INTO job_commands (daemon, job) VALUES (?, ?) ON CONFLICT DO NOTHING", daemon, job);
    const pending = this.#one<{ seq: number }>("SELECT seq FROM job_commands WHERE daemon = ? AND job = ?", daemon, job)!;
    link.send(JSON.stringify({ type: "job.stop", seq: pending.seq, job }));
    return { status: 202 };
  }

  #publishView(daemon: string, job: string): PublishView {
    const supported = this.#can(daemon, PUBLISH_FEATURE);
    const row = this.#one<{ state: string; error: string | null; at: number }>("SELECT state, error, at FROM job_publishes WHERE daemon = ? AND job = ?", daemon, job);
    if (!row) return { supported, state: "idle" };
    if (row.state === "pending") {
      if (row.at > Date.now() - PUBLISH_TTL_MS) return { supported, state: "pending" };
      return { supported, state: "failed", error: { code: "no_answer", message: "The computer did not answer. Check that it is online, then try again." } };
    }
    const error = PublishError.safeParse(JSON.parse(row.error ?? "null"));
    return { supported, state: "failed", ...(error.success ? { error: error.data } : {}) };
  }

  /**
   * Asks the daemon to push the job's branch and open its pull request. Repeated clicks while one
   * request is pending return that request. A job that already has a pull request returns it.
   * Only a daemon that announced the publish feature is ever sent the command.
   */
  publishJob(daemon: string, job: string): PublishStart {
    if (!this.#paired(daemon)) return { status: 404, error: "Computer not found." };
    const row = this.#one<{ data: string }>("SELECT data FROM jobs WHERE daemon = ? AND id = ?", daemon, job);
    if (!row) return { status: 404, error: "Job not found." };
    const data = JSON.parse(row.data) as { state: string; untracked?: boolean; pr?: JobPr; result?: { branch?: string } };
    if (data.pr) return { status: 200, pr: data.pr };
    if (data.untracked) return { status: 409, error: "This job was started outside Pitwall and has no branch to publish." };
    if (!data.result?.branch) return { status: 409, error: "This job has no branch to publish." };
    if (BUSY.includes(data.state)) return { status: 409, error: "Wait for the worker's turn to end, then open the pull request." };
    if (!this.#can(daemon, PUBLISH_FEATURE)) return { status: 409, error: "Update Pitwall on this computer to open pull requests here." };
    if (this.#publishView(daemon, job).state === "pending") return { status: 202 };
    const link = this.#link(daemon);
    if (!link) return { status: 503, error: "Computer offline. Reconnect it before opening a pull request." };
    const request = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO job_publishes (daemon, job, request, state, error, at) VALUES (?, ?, ?, 'pending', NULL, ?) ON CONFLICT DO UPDATE SET request = excluded.request, state = excluded.state, error = NULL, at = excluded.at",
      daemon, job, request, Date.now(),
    );
    try {
      link.send(JSON.stringify({ type: "job.publish", seq: 1, job: JobId.parse(job), request } satisfies DashboardMessage));
    } catch {
      this.#sql.exec("DELETE FROM job_publishes WHERE daemon = ? AND job = ? AND request = ?", daemon, job, request);
      return { status: 503, error: "Computer disconnected. Reconnect it before opening a pull request." };
    }
    return { status: 202 };
  }

  /** Applies one frame at most once and returns the highest seq now stored for the daemon. */
  #receive(daemon: string, data: string | ArrayBuffer): number {
    const acked = this.#one<{ acked_seq: number }>("SELECT acked_seq FROM daemons WHERE id = ?", daemon)?.acked_seq ?? 0;
    const raw = parseJson(data);
    const parsed = parseDaemonMessage(raw);
    if (!parsed.ok) {
      // A frame this version can't read still uses up its seq, so it can't block the frames after it.
      const seq = seqOf(raw);
      console.warn("pitwall: dropped an unreadable daemon frame", { daemon, seq, issues: parsed.issues });
      if (seq === undefined || seq <= acked) return acked;
      this.#sql.exec("UPDATE daemons SET acked_seq = ? WHERE id = ?", seq, daemon);
      return seq;
    }
    const message = parsed.message;
    if (message.type === "ack") {
      this.#sql.exec("DELETE FROM job_commands WHERE daemon = ? AND seq = ?", daemon, message.upTo);
      return acked;
    }
    if (message.seq <= acked) return acked;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      switch (message.type) {
        case "hello": {
          this.#expireLoginFlows(daemon, true);
          // Capabilities and features share one list. Both name what this daemon can do.
          this.#sql.exec("INSERT INTO daemon_capabilities VALUES (?,?) ON CONFLICT(daemon) DO UPDATE SET data = excluded.data", daemon, JSON.stringify([...message.capabilities ?? [], ...message.features ?? []]));
          const previous = new Map(this.#all<{ id: string; data: string }>("SELECT id, data FROM workers WHERE daemon = ?", daemon).map(row => [row.id, JSON.parse(row.data) as Worker]));
          this.#sql.exec("UPDATE daemons SET version = ? WHERE id = ?", message.version, daemon);
          this.#sql.exec("DELETE FROM workers WHERE daemon = ?", daemon);
          for (const worker of message.workers) this.#upsertWorker(daemon, worker, message.seq, previous.get(worker.id));
          break;
        }
        case "worker.update":
          this.#upsertWorker(daemon, message.worker, message.seq);
          break;
        case "job.upsert": {
          if (!message.historical) {
            const old = this.#one<{ data: string }>("SELECT data FROM jobs WHERE daemon = ? AND id = ?", daemon, message.job.id);
            const computer = this.#one<{ name: string }>("SELECT name FROM daemons WHERE id = ?", daemon)?.name ?? "your computer";
            this.#push.job(daemon, message.job, message.seq, computer, old ? (JSON.parse(old.data) as { state: string }).state : undefined);
          }
          this.#sql.exec(
            "INSERT INTO jobs (daemon, id, data) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data",
            daemon,
            message.job.id,
            JSON.stringify(message.job),
          );
          break;
        }
        case "message.append":
          this.#sql.exec(
            "INSERT INTO messages (daemon, id, job, data) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
            daemon,
            message.message.id,
            message.message.job,
            JSON.stringify(message.message),
          );
          break;
        case "event.append":
          this.#sql.exec(
            "INSERT INTO events (daemon, id, job, data, received_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            daemon,
            message.event.id,
            message.event.job,
            JSON.stringify(message.event),
            now,
          );
          break;
        case "transcript.chunk":
          break;
        case "remote.result":
          this.#mcp.receive(daemon, message.request, message.result);
          break;
        case "publish.result":
          // Only the request the page is waiting on changes anything. A late answer to an older click is dropped.
          if (message.result.ok) this.#sql.exec("DELETE FROM job_publishes WHERE daemon = ? AND job = ? AND request = ?", daemon, message.job, message.request);
          else this.#sql.exec("UPDATE job_publishes SET state = 'failed', error = ? WHERE daemon = ? AND job = ? AND request = ?", JSON.stringify(message.result.error), daemon, message.job, message.request);
          break;
        case "login.flow": {
          const current = this.#loginFlow(daemon, message.tool);
          if (current?.id === message.flow.id && ["starting", "waiting", "browser", "completing"].includes(current.state)) this.#saveLoginFlow(daemon, message.tool, message.flow);
          break;
        }
        case "integration.update":
          // A confirmed sign-in must not outlive a later report that the login is gone.
          if (message.login !== "ok") this.#sql.exec("DELETE FROM login_flows WHERE daemon = ? AND tool = ? AND json_extract(data, '$.state') = 'succeeded'", daemon, message.name);
          this.#sql.exec("INSERT INTO integrations (daemon, name, login) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET login = excluded.login", daemon, message.name, message.login);
          break;
        case "loadout.status":
          this.#sql.exec(
            "INSERT INTO loadout_status (daemon, data, received_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data, received_at = excluded.received_at",
            daemon,
            JSON.stringify(message.status),
            now,
          );
          break;
        case "loadout.resolved":
          this.#mcp.resolved(daemon, message.request, message.result);
          this.#sql.exec(
            "UPDATE loadout_resolutions SET result = ? WHERE request = ? AND daemon = ?",
            JSON.stringify(message.result),
            message.request,
            daemon,
          );
          break;
      }
      this.#sql.exec("UPDATE daemons SET acked_seq = ?, last_seen_at = ? WHERE id = ?", message.seq, now, daemon);
    });
    return message.seq;
  }

  #upsertWorker(daemon: string, worker: Worker, sequence: number, previous?: Worker): void {
    // A confirmed sign-in must not outlive a later report that the login is gone.
    if (worker.login !== "ok") this.#sql.exec("DELETE FROM login_flows WHERE daemon = ? AND tool = ? AND json_extract(data, '$.state') = 'succeeded'", daemon, worker.tool);
    const row = this.#one<{ data: string }>("SELECT data FROM workers WHERE daemon = ? AND id = ?", daemon, worker.id);
    const computer = this.#one<{ name: string }>("SELECT name FROM daemons WHERE id = ?", daemon)?.name ?? "your computer";
    this.#push.worker(daemon, worker, sequence, computer, Date.now(), previous ?? (row ? JSON.parse(row.data) as Worker : undefined));
    this.#sql.exec(
      "INSERT INTO workers (daemon, id, data) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data",
      daemon,
      worker.id,
      JSON.stringify(worker),
    );
  }

  async pushKey(origin: string) { return { publicKey: (await this.#push.key(origin)).publicKey }; }
  async pushRegister(raw: unknown, origin: string, session: string) {
    const hash=await sha256Hex(session); if(!this.#access.live(hash))throw new Error('Signed out');
    await this.#push.register(raw, origin);
    const id=await sha256Hex(PushRegistration.parse(raw).subscription.endpoint);
    if(!this.#access.live(hash)){await this.#push.removeId(id);throw new Error('Signed out');}
    this.#sql.exec('INSERT INTO access_push VALUES (?,?) ON CONFLICT(subscription) DO UPDATE SET session = excluded.session',id,hash);
  }
  pushHealth() { return this.#push.health(); }
  async pushStatus(endpoint: string) { return this.#push.status(endpoint); }
  async pushRemove(endpoint: string) { await this.#push.remove(endpoint); }
  async pushTest(endpoint: string) {
    const queued = await this.#push.test(endpoint);
    await this.#schedulePush();
    return queued;
  }

  async #schedulePush(): Promise<void> {
    if(!this.#access)return;
    this.#access.warnings();
    for(const notice of this.#access.pendingNotices()) {
      for(const target of this.#access.all<{subscription:string;session:string}>('SELECT * FROM access_push')) {
        if(this.#access.live(target.session) && (!notice.target || notice.target===target.session) && notice.exclude!==target.session) this.#push.security(notice,target.subscription);
      }
      this.#sql.exec('UPDATE access_notices SET queued = 1 WHERE id = ?',notice.id);
    }
    const deadlines = this.#all<{ data: string }>("SELECT data FROM login_flows").flatMap(row => {
      const flow = JSON.parse(row.data) as LoginFlow;
      return "expiresAt" in flow ? [new Date(flow.expiresAt).getTime()] : flow.state === "starting" ? [new Date(flow.at).getTime() + 35_000] : [];
    });
    const expiry = this.#mcp.nextExpiry();
    if (expiry !== undefined) deadlines.push(expiry);
    const accessDeadline=this.#access.next();
    if(accessDeadline!==undefined)deadlines.push(accessDeadline);
    const push = this.#push.next();
    if (push !== undefined) deadlines.push(push);
    if (!deadlines.length) return;
    const next = Math.min(...deadlines);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(Math.max(Date.now() + 10, next));
  }

  override async alarm(): Promise<void> {
    this.#mcp.cleanup();
    this.#access.warnings();
    this.#closeExpiredViewers();
    await this.#schedulePush();
    for (const row of this.#all<{ daemon: string }>("SELECT DISTINCT daemon FROM login_flows")) this.#expireLoginFlows(row.daemon);
    await this.#push.deliver();
    await this.#schedulePush();
  }

  // Only the current flow is retained. Expiration and terminal steps discard its code.
  #saveLoginFlow(daemon: string, tool: LoginTarget, flow: LoginFlow): void {
    this.#sql.exec("INSERT INTO login_flows (daemon, tool, data) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data", daemon, tool, JSON.stringify(flow));
  }

  #loginFlow(daemon: string, tool: LoginTarget): LoginFlow | null {
    const row = this.#one<{ data: string }>("SELECT data FROM login_flows WHERE daemon = ? AND tool = ?", daemon, tool);
    return row ? JSON.parse(row.data) as LoginFlow : null;
  }

  #expireLoginFlows(daemon: string, interrupted = false): void {
    for (const tool of ["claude", "codex", "github"] as const) {
      const flow = this.#loginFlow(daemon, tool);
      if (!flow || !["starting", "waiting", "browser", "completing"].includes(flow.state)) continue;
      const deadline = "expiresAt" in flow ? new Date(flow.expiresAt).getTime() : new Date(flow.at).getTime() + 35_000;
      if (interrupted || deadline <= Date.now()) this.#saveLoginFlow(daemon, tool, { state: "failed", id: flow.id, at: new Date(), reason: interrupted ? "interrupted" : "expired" });
    }
  }

  loginState(daemon: string | null) {
    const daemons = this.#computers();
    const selected = daemon ?? (daemons.find(d => d.connected) ?? daemons[0])?.id ?? null;
    if (selected !== null && !daemons.some(d => d.id === selected)) return null;
    if (selected) this.#expireLoginFlows(selected);
    const workers = selected ? this.#all<{ data: string }>("SELECT data FROM workers WHERE daemon = ?", selected).map(row => JSON.parse(row.data) as Worker) : [];
    // `github` is null until the daemon reports it. Older daemons never do, and cannot sign in to GitHub.
    const github = selected ? this.#github(selected) : null;
    // Show a succeeded flow only while the daemon still reports that tool's login as ok.
    const flow = (tool: LoginTarget) => {
      const found = selected ? this.#loginFlow(selected, tool) : null;
      const login = tool === "github" ? github : workers.find(w => w.tool === tool)?.login;
      return found?.state === "succeeded" && login !== "ok" ? null : found;
    };
    return { daemons, daemon: selected, workers, claudeBrowser: selected ? this.#claudeBrowser(selected) : false, github, flows: { claude: flow("claude"), codex: flow("codex"), github: flow("github") } };
  }

  #github(daemon: string): GithubLogin | null {
    return this.#one<{ login: GithubLogin }>("SELECT login FROM integrations WHERE daemon = ? AND name = 'github'", daemon)?.login ?? null;
  }

  #claudeBrowser(daemon: string): boolean {
    return this.#can(daemon, "claude-browser-login");
  }

  #can(daemon: string, feature: string): boolean {
    const row = this.#one<{data:string}>("SELECT data FROM daemon_capabilities WHERE daemon = ?", daemon);
    return !!row && (JSON.parse(row.data) as string[]).includes(feature);
  }

  /** Forward ciphertext directly to the live computer. No SQL, outbox or mutation cache. */
  async completeClaude(daemon: string, id: string, raw: unknown, session: string) {
    const hash = await sha256Hex(session);
    if (!this.#access.live(hash)) return {status:401,error:"Sign in first."};
    if (!this.#paired(daemon)) return { status: 404, error: "Computer not found." };
    if (!this.#access.limit("claude-code:" + hash, 10, 60_000)) return {status:429,error:"Too many attempts. Wait a minute and try again."};
    this.#expireLoginFlows(daemon);
    const flow = this.#loginFlow(daemon,"claude"), parsed = LoginEnvelope.safeParse(raw);
    const link = this.#link(daemon);
    if (!link) return {status:503,error:"Computer offline. Reconnect it and start sign-in again."};
    if (!parsed.success || flow?.id !== id || flow.state !== "browser") return {status:409,error:"This sign-in is no longer waiting for a code. Start again."};
    try {
      link.send(JSON.stringify({type:"login.complete",seq:1,tool:"claude",flow:id,envelope:parsed.data} satisfies DashboardMessage));
    } catch { return {status:503,error:"Computer disconnected. Reconnect it and start sign-in again."}; }
    return {status:202};
  }

  loginCommand(daemon: string, tool: LoginTarget, action: "start" | "cancel" | "check", id?: string): { status: number; error?: string } {
    if (!this.#paired(daemon)) return { status: 404, error: "Computer not found." };
    const link = this.#link(daemon);
    if (!link) return { status: 503, error: "Computer offline. Reconnect before signing in." };
    this.#expireLoginFlows(daemon);
    const current = this.#loginFlow(daemon, tool);
    let message: DashboardMessage;
    if (action === "check") message = { type: "login.check", seq: 1, tool };
    else if (action === "cancel") {
      if (!current || current.id !== id || !["starting", "waiting", "browser", "completing"].includes(current.state)) return { status: 409, error: "That sign-in is no longer running." };
      message = { type: "login.cancel", seq: 1, tool, flow: current.id };
      this.#saveLoginFlow(daemon, tool, { state: "failed", id: current.id, at: new Date(), reason: "canceled" });
    } else {
      if (tool === "claude" && !this.#claudeBrowser(daemon)) return { status: 409, error: "Update Pitwall on this computer to enable Claude browser sign-in." };
      if (tool === "github" && this.#github(daemon) === null) return { status: 409, error: "Update Pitwall on this computer to enable GitHub sign-in." };
      if (current && ["starting", "waiting", "browser", "completing"].includes(current.state)) return { status: 202 };
      const flow = crypto.randomUUID();
      this.#saveLoginFlow(daemon, tool, { state: "starting", id: flow, at: new Date() });
      message = { type: "login.start", seq: 1, tool, flow };
    }
    link.send(JSON.stringify(message));
    this.ctx.waitUntil(this.#schedulePush());
    return { status: 202 };
  }

  // ---- loadout --------------------------------------------------------------------

  #savedLoadout(daemon: string): SavedLoadout | null {
    const row = this.#one<{ data: string; restore: string; saved_at: number }>(
      "SELECT data, restore, saved_at FROM loadouts WHERE daemon = ?",
      daemon,
    );
    return row && { loadout: JSON.parse(row.data) as Loadout, restore: JSON.parse(row.restore) as ItemKey[], savedAt: row.saved_at };
  }

  #paired(daemon: string): boolean {
    return !!this.#one("SELECT id FROM paired_daemons WHERE id = ?", daemon);
  }

  #link(daemon: string): WebSocket | undefined {
    return this.#paired(daemon) ? this.ctx.getWebSockets(daemon)[0] : undefined;
  }

  /**
   * Whether pages show a computer as online: its link is open, or it dropped less than
   * RECONNECT_GRACE_MS ago and is probably reconnecting. Commands still need an open link.
   */
  #online(daemon: string, lastSeenAt: number | null): boolean {
    return this.#link(daemon) !== undefined || (lastSeenAt !== null && Date.now() - lastSeenAt < RECONNECT_GRACE_MS);
  }

  #computers(): { id: string; name: string; connected: boolean }[] {
    return this.#all<{ id: string; name: string; last_seen_at: number | null }>("SELECT id, name, last_seen_at FROM paired_daemons ORDER BY paired_at")
      .map((d) => ({ id: d.id, name: d.name, connected: this.#online(d.id, d.last_seen_at) }));
  }

  saveDraft(daemon: string, base: number, body: Omit<LoadoutSummary, "revision">, restore: ItemKey[]): LoadoutSave {
    const saved = this.#savedLoadout(daemon)?.loadout;
    const skills: Loadout["skills"] = [];
    for (const skill of body.skills) {
      if ("repo" in skill.source) {
        skills.push({...skill, source:skill.source});
        continue;
      }
      const pin = saved?.skills.find(s => s.name === skill.name && s.digest === skill.digest && "content" in s.source);
      if (!pin) return { status: 409, error: "Skill changed. Reload Loadout." };
      skills.push(pin);
    }
    return this.saveLoadout(daemon, base, {...body, skills}, restore);
  }

  /**
   * Saves the next revision only when the page saw the current one and the computer is online,
   * so a stale page never overwrites a newer save and a save is never left undelivered.
   */
  saveLoadout(daemon: string, base: number, body: Omit<Loadout, "revision">, restore: ItemKey[]): LoadoutSave {
    if (!this.#paired(daemon)) return { status: 404, error: "No computer with that id." };
    const current = this.#savedLoadout(daemon)?.loadout.revision ?? 0;
    if (base !== current) return { status: 409, error: "This loadout was saved from another page. Showing the latest." };
    const link = this.#link(daemon);
    if (!link) return { status: 503, error: "This computer is offline. Save again when it reconnects." };
    if (body.skills.some(skill => "content" in skill.source) && !this.#can(daemon, AUTHORED_SKILLS_FEATURE)) {
      return { status: 409, error: "Update Pitwall on this computer to install connector-written skills." };
    }
    const saved: SavedLoadout = { loadout: { ...body, revision: base + 1 }, restore, savedAt: Date.now() };
    this.#sql.exec(
      "INSERT INTO loadouts (daemon, data, restore, saved_at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data, restore = excluded.restore, saved_at = excluded.saved_at",
      daemon,
      JSON.stringify(saved.loadout),
      JSON.stringify(saved.restore),
      saved.savedAt,
    );
    link.send(applyFrame(saved));
    return { status: 200, revision: saved.loadout.revision };
  }

  /** Asks the daemon to pin a skill URL. The page polls `resolution` for the answer. */
  resolveSkill(daemon: string, url: string): ResolveStart {
    if (!this.#paired(daemon)) return { status: 404, error: "No computer with that id." };
    const link = this.#link(daemon);
    if (!link) return { status: 503, error: "This computer is offline. Add the skill when it reconnects." };
    const request = crypto.randomUUID();
    const now = Date.now();
    this.#sql.exec("DELETE FROM loadout_resolutions WHERE created_at < ?", now - RESOLUTION_TTL_MS);
    this.#sql.exec("INSERT INTO loadout_resolutions (request, daemon, created_at) VALUES (?, ?, ?)", request, daemon, now);
    link.send(JSON.stringify({ type: "loadout.resolve", seq: 1, request, url } satisfies DashboardMessage));
    return { status: 202, request };
  }

  resolution(daemon: string, request: string): ResolutionState | null {
    if (!this.#paired(daemon)) return null;
    const row = this.#one<{ result: string | null }>(
      "SELECT result FROM loadout_resolutions WHERE request = ? AND daemon = ?",
      request,
      daemon,
    );
    if (row === null) return null;
    return row.result === null ? { state: "pending" } : { state: "done", result: JSON.parse(row.result) as Resolution };
  }

  // ---- reads for the owner --------------------------------------------------------

  toolUpdate(daemon: string, command: ToolUpdateAction): { status: number; error?: string } {
    if (!this.#paired(daemon)) return { status: 404, error: "Computer not found." };
    const link = this.#link(daemon);
    if (!link) return { status: 409, error: "Connect this computer to change tool updates." };
    const row = this.#one<{ data: string }>("SELECT data FROM loadout_status WHERE daemon = ?", daemon);
    const updates = LoadoutStatus.safeParse(row && JSON.parse(row.data)).data?.toolUpdates;
    if (!updates) return { status: 409, error: "This computer has not reported tool update support." };
    if (command.action === "update") {
      const status = updates.tools[command.tool];
      if (!status || status.state === "updated" || !status.canUpdate ||
          status.current !== command.current || status.latest !== command.latest) {
        return { status: 409, error: "This update changed. Check the current tool version." };
      }
    }
    try {
      link.send(JSON.stringify({ type: "tool.update", seq: 1, command } satisfies DashboardMessage));
      return { status: 202 };
    } catch {
      return { status: 409, error: "The computer disconnected. Try again when it is online." };
    }
  }

  /** One computer's loadout as saved and as its daemon last reported it, or null for an unknown id. */
  loadoutState(daemon: string | null) {
    const daemons = this.#computers();
    if (daemon !== null && !daemons.some((d) => d.id === daemon)) return null;
    const selected = daemon ?? (daemons.find((d) => d.connected) ?? daemons[0])?.id ?? null;
    if (selected === null) return { daemons, daemon: null, saved: null, status: null, running: 0 };
    const status = this.#one<{ data: string }>("SELECT data FROM loadout_status WHERE daemon = ?", selected);
    // Jobs started outside Pitwall never got a loadout, so they are not counted as keeping one.
    const running = this.#one<{ n: number }>(
      `SELECT count(*) AS n FROM jobs WHERE daemon = ? AND json_extract(data, '$.state') IN ${RUNNING}
        AND coalesce(json_extract(data, '$.untracked'), 0) = 0`,
      selected,
    )?.n ?? 0;
    // A tool update waits for every job Pitwall runs with that tool. Untracked runs do not hold it.
    const busy = Object.fromEntries(this.#all<{ tool: string; n: number }>(
      `SELECT json_extract(w.data, '$.tool') AS tool, count(*) AS n FROM jobs j
        JOIN workers w ON w.daemon = j.daemon AND w.id = json_extract(j.data, '$.worker')
        WHERE j.daemon = ? AND json_extract(j.data, '$.state') IN ${RUNNING} AND coalesce(json_extract(j.data, '$.untracked'), 0) = 0
        GROUP BY tool`,
      selected,
    ).map((r) => [r.tool, r.n]));
    return { daemons, daemon: selected, saved: this.#savedLoadout(selected), status: status && (JSON.parse(status.data) as unknown), running, busy };
  }

  /** One short activity line per job. Full transcripts never enter this projection. */
  floorState() {
    const activity = this.#all<Row>(`WITH activity AS (
      SELECT daemon, job, json_extract(data, '$.at') AS at,
        json_extract(data, '$.line') AS line, json_extract(data, '$.kind') AS kind, rowid AS n
        FROM events WHERE json_extract(data, '$.kind') != 'usage'
      UNION ALL
      SELECT daemon, job, json_extract(data, '$.at'), json_extract(data, '$.body'),
        json_extract(data, '$.kind'), rowid FROM messages
    ), ranked AS (
      SELECT daemon, job, line, kind, min(at) OVER (PARTITION BY daemon, job) AS firstAt,
        max(at) OVER (PARTITION BY daemon, job) AS lastAt,
        row_number() OVER (PARTITION BY daemon, job ORDER BY at DESC, n DESC) AS rank FROM activity
    ) SELECT daemon, job, firstAt, lastAt, substr(line, 1, 500) AS line, kind FROM ranked WHERE rank = 1`);
    return { ...this.state(), activity };
  }

  state(): { daemons: DaemonView[]; workers: Row[]; jobs: Row[] } {
    const daemons = this.#all<{
      id: string;
      name: string;
      version: string | null;
      paired_at: number;
      last_seen_at: number | null;
      acked_seq: number;
      revoked: number;
    }>("SELECT id, name, version, paired_at, last_seen_at, acked_seq, revoked_at IS NOT NULL AS revoked FROM daemons ORDER BY revoked, paired_at").map((d) => ({
      id: d.id,
      name: d.name,
      revoked: Boolean(d.revoked),
      version: d.version,
      pairedAt: d.paired_at,
      lastSeenAt: d.last_seen_at,
      ackedSeq: d.acked_seq,
      connected: !d.revoked && this.#online(d.id, d.last_seen_at),
    }));
    const rows = (table: "workers" | "jobs") =>
      this.#all<{ daemon: string; data: string }>(`SELECT daemon, data FROM ${table} ORDER BY rowid`).map((r): Row => ({
        daemon: r.daemon,
        ...(JSON.parse(r.data) as Row),
      }));
    return { daemons, workers: rows("workers"), jobs: rows("jobs").filter((job) => job.dismissed !== true) };
  }

  jobView(daemon: string, id: string) {
    const row = this.#one<{ data: string }>("SELECT data FROM jobs WHERE daemon = ? AND id = ?", daemon, id);
    if (!row) return null;
    const job = JSON.parse(row.data) as { worker: string };
    const worker = this.#one<{ data: string }>("SELECT data FROM workers WHERE daemon = ? AND id = ?", daemon, job.worker);
    return { daemon: this.state().daemons.find(d => d.id === daemon), job, publish: this.#publishView(daemon, id),
      worker: worker ? JSON.parse(worker.data) : null,
      events: this.events(daemon, id),
      messages: this.#all<{ data: string }>("SELECT data FROM messages WHERE daemon = ? AND job = ? ORDER BY rowid", daemon, id).map(r => JSON.parse(r.data)) };
  }

  /** A job's events in the order the dashboard received them. */
  events(daemon: string, job: string): Row[] {
    return this.#all<{ data: string; received_at: number }>(
      "SELECT data, received_at FROM events WHERE daemon = ? AND job = ? ORDER BY rowid",
      daemon,
      job,
    ).map((r) => ({ ...(JSON.parse(r.data) as Row), receivedAt: r.received_at }));
  }
}

import { dashboardOrigin } from "./origin.ts";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import { z } from "zod";
import { AUTHORED_SKILLS_FEATURE, DAEMON_KEY_HEADER, DAEMON_KEY_REVOKED, DISMISS_UNTRACKED_FEATURE, PUBLISH_FEATURE, parseDashboardMessage, type DashboardMessage } from "@pitwall/protocol";
import type { CommandHandler } from "../stream.ts";
import type { Store } from "../store/store.ts";
import { openLinkDb, readCredentials } from "./db.ts";
import { Outbox, type Outgoing } from "./outbox.ts";

export type LinkOptions = { store: Store; home: string; dashboardUrl: string; followStore?: boolean; onError?: (error: unknown) => void; onCommand?: CommandHandler };

export interface Link {
  /** Masks and stores `message`, sends it once the link is up, and returns its seq. */
  enqueue(message: Outgoing): number;
  /** Resolves once the dashboard has stored every message up to `seq`. */
  acked(seq: number): Promise<void>;
  close(): void;
}

export class NotPaired extends Error {
  constructor(dashboardUrl: string) {
    super(`this computer is not paired with ${dashboardUrl}`);
  }
}

const CONNECT_TIMEOUT_MS = 10_000;
const PING_AFTER_MS = 10_000;
const PONG_TIMEOUT_MS = 10_000;
const CLOCK_JUMP_MS = 10_000;
const STABLE_AFTER_MS = 30_000;
const IN_FLIGHT = 256;

/** Full jitter: a random wait up to a cap that doubles with each failed attempt, to at most 10 s. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return random() * Math.min(10_000, 500 * 2 ** attempt);
}

const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL(import.meta.url.endsWith(".ts") ? "../../package.json" : "../package.json", import.meta.url), "utf8")));

function parseFrame(data: unknown): DashboardMessage | undefined {
  if (typeof data !== "string") return undefined;
  try {
    const parsed = parseDashboardMessage(JSON.parse(data));
    return parsed.ok ? parsed.message : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps one WebSocket open to the dashboard. Every enqueued message waits in the outbox until the
 * dashboard acks it. After each reconnect the dashboard's first ack says what it already has, and
 * the link replays the outbox from there.
 */
export function startLink({ store, home, dashboardUrl, followStore = false, onError = console.error, onCommand }: LinkOptions): Link {
  const origin = dashboardOrigin(dashboardUrl);
  const db = openLinkDb(home);
  const credentials = readCredentials(db);
  if (credentials?.dashboardUrl !== origin) {
    db.close();
    throw new NotPaired(origin);
  }
  const outbox = new Outbox(db);
  const url = `${origin.replace(/^http/, "ws")}/link`;
  const headers = { authorization: `Bearer ${credentials.key}` };

  let closed = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let socket: { flush(): void; drop(): void } | undefined;
  let ackedUpTo = 0;
  let rejected: Error | undefined;
  let waiters: { seq: number; resolve: () => void; reject: (error: Error) => void }[] = [];

  // Confirm a failed upgrade with the dashboard before asking the owner to pair again.
  async function keyRejected() {
    try {
      const response = await fetch(`${origin}/link`, {
        method: "HEAD", headers, redirect: "error", signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      return response.status === 401 && response.headers.get(DAEMON_KEY_HEADER) === "rejected";
    } catch {
      return false;
    }
  }

  async function disconnected(code: number, checkKey: boolean) {
    if (closed) return;
    if (code === DAEMON_KEY_REVOKED || (checkKey && await keyRejected())) {
      if (closed) return;
      rejected = new Error(`Dashboard key rejected. Re-pair this computer with pitwall pair ${origin} and approve the new code.`);
      clearInterval(sync);
      for (const waiter of waiters) waiter.reject(rejected);
      waiters = [];
      onError(rejected);
      return;
    }
    if (!closed) retry = setTimeout(connect, backoffMs(attempt++));
  }

  function onAck(upTo: number) {
    ackedUpTo = Math.max(ackedUpTo, upTo);
    outbox.ack(ackedUpTo);
    const done = waiters.filter((w) => w.seq <= ackedUpTo);
    waiters = waiters.filter((w) => w.seq > ackedUpTo);
    for (const w of done) w.resolve();
  }

  function connect() {
    const ws = new WebSocket(url, { headers, perMessageDeflate: false });
    const commands = new AbortController();
    let wall = Date.now();
    let mono = performance.now();
    let lastResponse = mono;
    let firstAckAt: number | undefined;
    let pingAt: number | undefined;
    let sentUpTo: number | undefined;

    const flush = () => {
      if (sentUpTo === undefined) return;
      const room = IN_FLIGHT - (sentUpTo - ackedUpTo);
      if (room <= 0) return;
      for (const { seq, wire } of outbox.after(sentUpTo, room)) {
        ws.send(wire);
        sentUpTo = seq;
      }
    };

    const watchdog = setInterval(() => {
      const now = performance.now();
      const wallNow = Date.now();
      // Sleep can pause the monotonic clock or advance both clocks together.
      // Measure between ticks so a queued ACK cannot hide a long pause.
      const elapsed = now - mono;
      const skew = wallNow - wall - elapsed;
      wall = wallNow;
      mono = now;
      if (Math.abs(skew) >= CLOCK_JUMP_MS || elapsed >= CLOCK_JUMP_MS) return drop();

      if (sentUpTo === undefined) {
        if (now - lastResponse >= CONNECT_TIMEOUT_MS) drop();
      } else if (pingAt !== undefined) {
        if (now - pingAt >= PONG_TIMEOUT_MS) drop();
      } else if (now - lastResponse >= PING_AFTER_MS && ws.readyState === WebSocket.OPEN) {
        // The Durable Object auto-responds even while hibernating.
        pingAt = now;
        ws.send("ping");
      }
    }, 1000);

    const drop = (code = 1006, checkKey = false) => {
      if (socket !== self) return;
      socket = undefined;
      commands.abort();
      clearInterval(watchdog);
      // A close handshake can itself get stuck behind unsent data.
      ws.terminate();
      void disconnected(code, checkKey);
    };

    const self = { flush, drop };
    socket = self;

    ws.onmessage = ({ data }) => {
      if (socket !== self) return;
      if (data === "pong" && pingAt !== undefined) {
        attempt = 0;
        pingAt = undefined;
        lastResponse = performance.now();
        return;
      }
      const message = parseFrame(data);
      if (message && message.type !== "ack") {
        const send = (frame: Parameters<Parameters<CommandHandler>[1]>[0]) => {
          if (commands.signal.aborted || ws.readyState !== WebSocket.OPEN) return false;
          if (ws.bufferedAmount > 256 * 1024) { drop(); return false; }
          ws.send(JSON.stringify(frame)); return true;
        };
        void Promise.resolve(onCommand?.(message, send, commands.signal)).catch(() => onError(new Error("remote job command failed")));
        return;
      }
      if (message?.type !== "ack") return;
      lastResponse = performance.now();
      onAck(message.upTo);
      // An upgrade and initial ACK can succeed even in a tight reconnect loop.
      firstAckAt ??= lastResponse;
      if (lastResponse - firstAckAt >= STABLE_AFTER_MS) attempt = 0;
      sentUpTo = Math.max(sentUpTo ?? 0, ackedUpTo);
      flush();
    };
    ws.onclose = ({ code }) => drop(code);
    ws.onerror = () => drop(1006, sentUpTo === undefined);
  }

  outbox.enqueue({ type: "hello", daemonId: credentials.daemonId, version, workers: store.listWorkers(), capabilities: ["claude-browser-login"], features: [PUBLISH_FEATURE, DISMISS_UNTRACKED_FEATURE, AUTHORED_SKILLS_FEATURE] });
  // Outbox writes and the source checkpoint commit together. A crash can replay, but cannot skip a write.
  const source = store.sourceId;
  function syncStore() {
    db.exec("BEGIN IMMEDIATE");
    try {
      // A new pairing replays the store in batches. Keep the initial boundary
      // across restarts so later changes still trigger live notifications.
      const row = z.object({ cursor: z.number(), history_through: z.number() }).optional().parse(
        db.prepare("SELECT cursor, history_through FROM link_source_cursor WHERE source = ?").get(source),
      );
      const history = row?.history_through ?? store.latestCursor;
      const changes = store.changesAfter(row?.cursor ?? 0);
      for (const { cursor, message } of changes) {
        outbox.enqueue(cursor <= history && message.type === "job.upsert" ? { ...message, historical: true } : message);
      }
      if (!row || changes.length) {
        db.prepare(`INSERT INTO link_source_cursor (source, cursor, history_through) VALUES (?, ?, ?)
          ON CONFLICT(source) DO UPDATE SET cursor = excluded.cursor`).run(source, changes.at(-1)?.cursor ?? 0, history);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    socket?.flush();
  }
  try {
    if (followStore) syncStore();
    connect();
  } catch (error) {
    db.close();
    throw error;
  }
  const sync = followStore ? setInterval(() => { try { syncStore(); } catch (error) { onError(error); } }, 100) : undefined;

  return {
    enqueue(message) {
      if (rejected) throw rejected;
      const seq = outbox.enqueue(message);
      socket?.flush();
      return seq;
    },
    acked(seq) {
      if (seq <= ackedUpTo) return Promise.resolve();
      if (rejected) return Promise.reject(rejected);
      return new Promise((resolve, reject) => waiters.push({ seq, resolve, reject }));
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(retry);
      clearInterval(sync);
      socket?.drop();
      db.close();
    },
  };
}

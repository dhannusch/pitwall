import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentHooks, usageWarning, WebhookNotice } from "@pitwall/protocol";
import { z } from "zod";
import type { Store } from "../store/store.ts";

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}
export function signHubWebhook(secret: string, body: Uint8Array): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function verifyWebhook(secret: string, timestamp: string, body: string, signature: string, now = Date.now()): boolean {
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const webhookTables = `
  CREATE TABLE IF NOT EXISTS bridge_deliveries (
    id TEXT PRIMARY KEY, agent TEXT NOT NULL, payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS bridge_message_delivery AFTER INSERT ON messages
  WHEN json_type(NEW.data, '$.from.worker') IS NOT NULL AND NEW.data ->> '$.kind' IN ('question', 'note', 'result')
  BEGIN
    INSERT OR IGNORE INTO bridge_deliveries (id, agent, payload)
      SELECT NEW.id, jobs.data ->> '$.requestedBy',
        json_object('event', 'pitwall.message', 'id', NEW.id, 'job', NEW.data ->> '$.job',
          'agent', jobs.data ->> '$.requestedBy', 'kind', NEW.data ->> '$.kind', 'at', NEW.data ->> '$.at')
      FROM jobs WHERE jobs.id = NEW.data ->> '$.job' AND coalesce(jobs.data ->> '$.untracked', 0) = 0;
  END;
`;

const Delivery = z.object({ id: z.string(), agent: z.string(), payload: z.string(), attempts: z.number() });

/** Durable at-least-once wake-ups. The receiver deduplicates by the notice id. */
export function startWebhooks(store: Store, home: string, log: (line: string) => void): () => Promise<void> {
  const stop = new AbortController();
  let running: Promise<void> | undefined;
  const db = store.database;
  const path = join(home, "agents.json");
  const next = db.prepare(`
    SELECT id, agent, payload, attempts FROM bridge_deliveries
    WHERE delivered = 0 AND due <= ? AND agent IN (SELECT value FROM json_each(?))
    ORDER BY rowid LIMIT 1
  `);
  const record = db.prepare("UPDATE bridge_deliveries SET attempts = attempts + 1, due = ?, delivered = ? WHERE id = ? AND delivered = 0");
  async function deliver() {
    for (let i = 0; i < 20 && !stop.signal.aborted && existsSync(path); i++) {
      // Read under the same SQLite write lock used by hooks set/remove.
      const pending = store.transaction(() => {
        let hooks: AgentHooks;
        try { hooks = AgentHooks.parse(JSON.parse(readFileSync(path, "utf8"))); }
        catch { log("invalid agents.json; webhook delivery deferred"); return; }
        const raw = next.get(Date.now(), JSON.stringify(Object.keys(hooks)));
        if (!raw) return;
        const row = Delivery.parse(raw);
        const hook = hooks[row.agent];
        if (hook) return { row, hook };
      });
      if (!pending) return;
      const { row, hook } = pending;
      const notice = WebhookNotice.parse(JSON.parse(row.payload));
      const body = JSON.stringify({ ...notice, usage_warning: usageWarning(store.listWorkers(), new Date()) });
      const timestamp = String(Math.floor(Date.now() / 1000));
      let delivered = false;
      try {
        const bytes = Buffer.from(body);
        const response = await fetch(hook.url, { method: "POST", body: bytes, redirect: "error",
          headers: {
            "content-type": "application/json", "x-pitwall-timestamp": timestamp,
            "x-pitwall-signature": signWebhook(hook.secret, timestamp, body), "x-pitwall-id": row.id,
            "x-hub-signature-256": signHubWebhook(hook.secret, bytes),
          },
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
        });
        delivered = response.ok;
        await response.body?.cancel();
      } catch { /* An unacknowledged delivery stays queued, including after shutdown. */ }
      record.run(Date.now() + Math.min(60000, 500 * 2 ** Math.min(row.attempts, 7)), delivered ? 1 : 0, row.id);
    }
  }
  const tick = () => {
    if (!running) running = deliver().catch(() => log("webhook delivery deferred")).finally(() => { running = undefined; });
  };
  tick();
  const timer = setInterval(tick, 250);
  return async () => { clearInterval(timer); stop.abort(); await running; };
}

import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DaemonId } from "@pitwall/protocol";

// The daemon key and the outbox's seq counter share one file on purpose. The dashboard skips any
// seq it has already stored for a key, so a key that outlived its counter would see every new
// message dropped as a replay. Losing this file loses both, and pairing again starts both fresh.
const tables = `
  CREATE TABLE IF NOT EXISTS link_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    dashboard_url TEXT NOT NULL,
    daemon_id TEXT NOT NULL,
    key TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS link_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    body TEXT NOT NULL
  ) STRICT;
`;

export type Credentials = { dashboardUrl: string; daemonId: DaemonId; key: string };

const CredentialsRow = z.object({ dashboard_url: z.string(), daemon_id: DaemonId, key: z.string() });

/** Opens `<home>/link.db`, readable only by the owner because it holds the daemon key. */
export function openLinkDb(home: string): DatabaseSync {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, "link.db");
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(tables);
  return db;
}

export function readCredentials(db: DatabaseSync): Credentials | undefined {
  const row = db.prepare("SELECT dashboard_url, daemon_id, key FROM link_credentials").get();
  if (row === undefined) return undefined;
  const { dashboard_url, daemon_id, key } = CredentialsRow.parse(row);
  return { dashboardUrl: dashboard_url, daemonId: daemon_id, key };
}

export function writeCredentials(db: DatabaseSync, credentials: Credentials): void {
  db.prepare(
    `INSERT INTO link_credentials (id, dashboard_url, daemon_id, key) VALUES (1, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET dashboard_url = excluded.dashboard_url, daemon_id = excluded.daemon_id, key = excluded.key`,
  ).run(credentials.dashboardUrl, credentials.daemonId, credentials.key);
}

import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DaemonId } from "@pitwall/protocol";

// The daemon key and the outbox's seq counter share one file on purpose. The dashboard skips any
// seq it has already stored for a key, so a key that outlived its counter would see every new
// message dropped as a replay. Losing this file loses both, and pairing again starts both fresh.
const tables = `
  CREATE TABLE IF NOT EXISTS link_source_cursor (
    source TEXT PRIMARY KEY,
    cursor INTEGER NOT NULL,
    history_through INTEGER NOT NULL DEFAULT 0
  ) STRICT;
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
  if (!db.prepare("SELECT 1 FROM pragma_table_info('link_source_cursor') WHERE name = 'history_through'").get()) {
    db.exec("ALTER TABLE link_source_cursor ADD COLUMN history_through INTEGER NOT NULL DEFAULT 0");
  }
  return db;
}

export function readCredentials(db: DatabaseSync): Credentials | undefined {
  const row = db.prepare("SELECT dashboard_url, daemon_id, key FROM link_credentials").get();
  if (row === undefined) return undefined;
  const { dashboard_url, daemon_id, key } = CredentialsRow.parse(row);
  return { dashboardUrl: dashboard_url, daemonId: daemon_id, key };
}

export function writeCredentials(db: DatabaseSync, credentials: Credentials): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = readCredentials(db);
    if (old && (old.daemonId !== credentials.daemonId || old.dashboardUrl !== credentials.dashboardUrl || old.key !== credentials.key)) {
      db.exec("DELETE FROM link_outbox; DELETE FROM link_source_cursor;");
    }
    db.prepare(
      `INSERT INTO link_credentials (id, dashboard_url, daemon_id, key) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET dashboard_url = excluded.dashboard_url, daemon_id = excluded.daemon_id, key = excluded.key`,
    ).run(credentials.dashboardUrl, credentials.daemonId, credentials.key);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** The paired origin and identity only. Callers never need the daemon key. */
export function pairedDashboard(home: string): { url: string; id: string } | undefined {
  const db = openLinkDb(home);
  try {
    const row = db.prepare("SELECT dashboard_url, daemon_id FROM link_credentials WHERE id = 1").get();
    if (row === undefined) return undefined;
    const parsed = z.object({ dashboard_url: z.string().url(), daemon_id: DaemonId }).parse(row);
    return { url: parsed.dashboard_url, id: parsed.daemon_id };
  } finally {
    db.close();
  }
}

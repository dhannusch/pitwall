import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHooks, type AgentId } from "@pitwall/protocol";
import type { Paths } from "../config.ts";
import { PitwallError } from "./wire.ts";

export type HooksCommand = { kind: "hooks" } & (
  | { action: "list" }
  | { action: "remove"; agent: AgentId }
  | { action: "set"; agent: AgentId; url: string; source: { file: string } | { stdin: () => string } }
);

function readHooks(path: string): AgentHooks {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw new PitwallError("hooks_failed", "could not read agents.json");
  }
  try {
    return AgentHooks.parse(JSON.parse(contents));
  } catch {
    throw new PitwallError("bad_hooks_config", "agents.json is invalid. Correct it before managing hooks.");
  }
}

function readSecret(source: Extract<HooksCommand, { action: "set" }>["source"]): string {
  let secret: string;
  try {
    secret = ("file" in source ? readFileSync(source.file, "utf8") : source.stdin()).replace(/\r?\n$/, "");
  } catch {
    throw new PitwallError("hooks_failed", "could not read the webhook secret");
  }
  if (secret.length < 16) throw new PitwallError("bad_args", "the webhook secret must have at least 16 characters");
  return secret;
}

export function manageHooks(paths: Paths, command: HooksCommand) {
  const path = join(paths.home, "agents.json");
  if (command.action === "list") return Object.entries(readHooks(path)).map(([agent, { url }]) => ({ agent, url }));

  const secret = command.action === "set" ? readSecret(command.source) : undefined;
  const temp = join(paths.home, `.agents-${randomUUID()}.tmp`);
  let db: DatabaseSync | undefined;
  try {
    mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    db = new DatabaseSync(paths.store);
    db.exec("PRAGMA busy_timeout = 1000; BEGIN IMMEDIATE");
    const hooks = new Map(Object.entries(readHooks(path)));
    let skipped = 0;
    if (command.action === "set" && secret !== undefined) {
      hooks.set(command.agent, { url: command.url, secret });
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'bridge_deliveries'").get()) {
        skipped = Number(db.prepare("UPDATE bridge_deliveries SET delivered = 1 WHERE agent = ? AND delivered = 0").run(command.agent).changes);
      }
    } else if (!hooks.delete(command.agent)) {
      return { agent: command.agent, removed: false };
    }
    writeFileSync(temp, JSON.stringify(Object.fromEntries(hooks), null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
    db.exec("COMMIT");
    return command.action === "set" ? { agent: command.agent, url: command.url, skipped } : { agent: command.agent, removed: true };
  } catch (error) {
    if (error instanceof PitwallError) throw error;
    throw new PitwallError("hooks_failed", "could not save webhook settings or update the delivery queue");
  } finally {
    db?.close();
    rmSync(temp, { force: true });
  }
}

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { Event, EventId, JobId } from "@pitwall/protocol";
import { canonicalPath, loadConfig, rootFolder, type Paths } from "./config.ts";
import { PitwallError } from "./cli/wire.ts";
import type { Store } from "./store/store.ts";

// Root changes are daemon events, not worker activity. P8's event transport can replay them.
export const ROOT_EVENTS = JobId.parse("daemon");
const Document = z.object({ roots: z.array(z.string().min(1)).default([]), pendingRootEvent: Event.optional() }).passthrough();
type Document = z.infer<typeof Document>;

/** The pending event travels in the same atomic rename as its roots. Recovery appends it once. */
export class Roots {
  readonly paths: Paths;
  readonly store: Store;

  constructor(paths: Paths, store: Store) {
    this.paths = paths;
    this.store = store;
  }

  private read(): Document {
    if (!existsSync(this.paths.config)) return { roots: [] };
    try {
      return Document.parse(JSON.parse(readFileSync(this.paths.config, "utf8")));
    } catch (error) {
      throw new PitwallError("bad_config", `${this.paths.config}: ${String(error)}`);
    }
  }

  private write(document: Document): void {
    const temp = `${this.paths.config}.tmp`;
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.paths.config);
  }

  recover(): void {
    const document = this.read();
    if (!document.pendingRootEvent) return;
    this.store.appendEvent(document.pendingRootEvent);
    delete document.pendingRootEvent;
    this.write(document);
  }

  list(): { roots: string[] } {
    this.recover();
    return { roots: [...new Set(loadConfig(this.paths.config).roots.map(canonicalPath))].sort() };
  }

  change(op: "allow" | "disallow", path: string, agent: string): { roots: string[] } {
    const { roots } = this.list();
    // Removal must still work after a folder was deleted or became protected.
    const root = op === "allow" ? rootFolder(path, this.paths.home) : canonicalPath(path);
    const next = op === "allow" ? [...new Set([...roots, root])].sort() : roots.filter((entry) => entry !== root);
    if (JSON.stringify(roots) === JSON.stringify(next)) return { roots };
    const document = this.read();
    document.roots = next;
    document.pendingRootEvent = {
      id: EventId.parse(randomUUID()), job: ROOT_EVENTS, at: new Date(), kind: "message",
      line: JSON.stringify({ action: op, path: root, agent, roots: next }),
    };
    this.write(document);
    this.recover();
    return { roots: next };
  }
}

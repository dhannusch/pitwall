import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { skillFiles } from "@pitwall/protocol";
import type { DashboardMessage, ItemStatus, JobState, LoadoutSkill, LoadoutStatus, Resolution, Tool, ToolProbe } from "@pitwall/protocol";
import type { JobSetup } from "../drivers/driver.ts";
import type { Store } from "../store/store.ts";
import { Applier } from "./apply.ts";
import { downloadPackage, resolveSkill, type Fetch } from "./github.ts";
import { packageDigest, PackageError, type PackageFile } from "./package.ts";
import { probeTools, unknownProbe, type Probe } from "./probe.ts";
import type { ToolUpdateService } from "../tool-updates/service.ts";
import { pinSetup, readSetup } from "./setup.ts";

export type LoadoutOptions = {
  store: Store;
  /** The Pitwall home. The loadout lives in its `loadout/` folder. */
  home: string;
  jobsDir: string;
  fetch?: Fetch;
  probe?: Probe;
  log?: (line: string) => void;
  now?: () => Date;
  /** How often to look for hand edits between saves. */
  checkMs?: number;
  probeMs?: number;
};

const CLOSE_GRACE_MS = 2_000;

// A job in these states can still run, so the packages it links to stay.
const holding: readonly JobState[] = ["submitted", "working", "input-required", "completed"];

/** Verify both sources against the saved digest before staging files. */
async function fetchVerified(fetch: Fetch, skill: LoadoutSkill): Promise<PackageFile[]> {
  if ("content" in skill.source) {
    const files: PackageFile[] = skillFiles(skill.source).map(({ path, content }) => ({ path, kind: "file", data: Buffer.from(content) }));
    if (packageDigest(files) !== skill.digest) throw new PackageError("Skill digest mismatch.");
    return files;
  }
  const pkg = await downloadPackage(fetch, skill.source);
  if (pkg.digest !== skill.digest || pkg.name !== skill.name) {
    throw new PackageError(`The package at ${skill.source.commit.slice(0, 7)} is not the one shown when it was added.`);
  }
  return pkg.files;
}

/**
 * Keeps this computer matching the saved loadout. Applies, checks and probes run one at a time on one
 * queue. Every status goes to the dashboard through the store's change feed, so it survives a restart
 * and an offline link.
 */
export class LoadoutService {
  readonly #o: Required<Omit<LoadoutOptions, "log">> & { log: (line: string) => void };
  readonly #applier: Applier;
  readonly #root: string;
  readonly #timers: NodeJS.Timeout[] = [];
  readonly #stop = new AbortController();
  #queue: Promise<void> = Promise.resolve();
  #tools: Record<Tool, ToolProbe> = { claude: unknownProbe, codex: unknownProbe };
  updates?: ToolUpdateService;
  #progress: LoadoutStatus["progress"];
  #error: string | undefined;
  #sent = "";
  readonly #syncs = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();

  /** Fetch and apply the dashboard's current revision before starting the setup test. */
  async sync(): Promise<void> {
    const request = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.#syncs.set(request, { resolve, reject });
        timer = setTimeout(() => reject(new Error("The dashboard did not answer. Reconnect and run init again.")), 30000);
        this.#o.store.publish({ type: "loadout.request", request });
      });
      await this.idle();
    } finally { if (timer) clearTimeout(timer); this.#syncs.delete(request); }
  }

  constructor({ store, home, jobsDir, fetch = globalThis.fetch, probe = probeTools, log = () => {}, now = () => new Date(), checkMs = 15_000, probeMs = 3_600_000 }: LoadoutOptions) {
    this.#o = { store, home, jobsDir, fetch, probe, log, now, checkMs, probeMs };
    this.#root = join(home, "loadout");
    this.#applier = new Applier({ root: this.#root, db: store.database, fetchPackage: (skill) => fetchVerified(fetch, skill), held: () => this.#held() });
  }

  /** Applies the saved loadout once, then keeps checking for hand edits and CLI changes. */
  start(): void {
    this.#enqueue(() => this.#probe());
    this.#enqueue(() => this.#apply());
    this.#timers.push(setInterval(() => this.#enqueue(() => this.#check()), this.#o.checkMs).unref());
    this.#timers.push(setInterval(() => this.#enqueue(() => this.#probe()), this.#o.probeMs).unref());
  }

  /** Handles a loadout message from the dashboard. Returns false for any other message. */
  handle(message: DashboardMessage): boolean {
    if (message.type === "tool.update" && this.updates) {
      this.updates.command(message.command);
      return true;
    }
    if (message.type === "loadout.snapshot") {
      const pending = this.#syncs.get(message.request);
      if (pending) {
        if (message.loadout.revision < this.#applier.desired().loadout.revision) {
          pending.reject(new Error("The dashboard holds an older Loadout revision. Review the saved setup before continuing."));
          return true;
        }
        this.#enqueue(async () => {
          if (this.#applier.accept(message.loadout, [])) await this.#apply();
          pending.resolve();
        });
      }
      return true;
    }
    if (message.type === "loadout.apply") {
      this.#enqueue(async () => {
        if (this.#applier.accept(message.loadout, message.restore)) await this.#apply();
        // A stale revision changes nothing, but the dashboard still learns which revision this computer holds.
        else this.#publish(this.#applier.inspect(), true);
      });
      return true;
    }
    if (message.type === "loadout.resolve") {
      void this.#resolve(message.request, message.url);
      return true;
    }
    return false;
  }

  /** The setup a job gets, pinned in its folder on its first run. */
  setup(tool: Tool, jobDir: string): Promise<JobSetup> {
    return pinSetup(this.#root, jobDir, tool, this.#applier.desired().loadout);
  }

  /** Current setup without changing the desired revision or restoring edited files. */
  status(): LoadoutStatus {
    const desired = this.#applier.desired();
    return { revision: desired.loadout.revision, applied: desired.applied, tools: this.#tools, toolUpdates: this.updates?.status(),
      items: this.#applier.inspect(), checkedAt: this.#o.now(),
      ...(this.#error ? { error: this.#error } : {}), ...(this.#progress ? { progress: this.#progress } : {}) };
  }

  publishUpdates(): void {
    this.#check();
  }

  async refreshTools(tool: Tool): Promise<string | null> {
    this.#enqueue(() => this.#probe());
    await this.idle();
    return this.#tools[tool].version;
  }

  /** Resolves once everything queued so far has run. */
  idle(): Promise<void> {
    return this.#queue;
  }

  /** Stops checks and probes. An apply in flight gets a moment to finish; one cut short is finished by the next start. */
  async close(): Promise<void> {
    for (const timer of this.#timers) clearInterval(timer);
    this.#stop.abort();
    for (const pending of this.#syncs.values()) pending.reject(new Error("The daemon stopped during setup."));
    await Promise.race([this.#queue, sleep(CLOSE_GRACE_MS)]);
  }

  #enqueue(work: () => Promise<void> | void): void {
    if (this.#stop.signal.aborted) return;
    this.#queue = this.#queue.then(() => (this.#stop.signal.aborted ? undefined : work())).catch((error: unknown) => this.#o.log(`loadout: ${error instanceof Error ? error.stack : String(error)}`));
  }

  async #apply() {
    const { loadout } = this.#applier.desired();
    this.#error = undefined;
    const items = await this.#applier.apply((done, total, items) => {
      this.#progress = done < total ? { done, total } : undefined;
      this.#publish(items);
    });
    const failed = new Set(items.filter((item) => item.state === "failed").map((item) => item.item));
    this.#error = failed.size ? `${failed.size === 1 ? "One item" : `${failed.size} items`} could not be installed.` : undefined;
    this.#progress = undefined;
    this.#publish(items, true);
    this.#o.log(`loadout: applied revision ${loadout.revision}${failed.size ? ` with ${failed.size} failed` : ""}`);
  }

  #check() {
    this.#publish(this.#applier.inspect());
  }

  async #probe() {
    this.#tools = await this.#o.probe(this.#stop.signal);
    this.#publish(this.#applier.inspect());
  }

  /** Sends the status when it differs from the last one sent, or always when `force` is set. */
  #publish(items: ItemStatus[], force = false) {
    const desired = this.#applier.desired();
    const status = {
      revision: desired.loadout.revision,
      applied: desired.applied,
      ...(this.#progress ? { progress: this.#progress } : {}),
      ...(this.#error ? { error: this.#error } : {}),
      tools: this.#tools, toolUpdates: this.updates?.status(),
      items,
    };
    const key = JSON.stringify(status);
    if (key === this.#sent && !force) return;
    this.#sent = key;
    this.#o.store.publish({ type: "loadout.status", status: { ...status, checkedAt: this.#o.now() } });
  }

  async #resolve(request: string, url: string) {
    let result: Resolution;
    try {
      result = { ok: true, skill: await resolveSkill(this.#o.fetch, url) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, error: (error instanceof PackageError ? message : `Could not check that skill: ${message}`).slice(0, 500) };
    }
    this.#o.store.publish({ type: "loadout.resolved", request, result });
  }

  #held(): ReadonlySet<string> {
    const held = new Set<string>();
    for (const job of this.#o.store.listJobs()) {
      if (job.untracked || !holding.includes(job.state)) continue;
      try {
        for (const pkg of readSetup(join(this.#o.jobsDir, job.id))?.packages ?? []) held.add(pkg);
      } catch (error) {
        this.#o.log(`loadout: could not read the setup of ${job.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return held;
  }
}

import { ReleaseVersion, type Tool, type ToolUpdate, type ToolUpdateAction, type ToolUpdates } from "@pitwall/protocol";
import { tools } from "../jobs.ts";
import { version } from "../loadout/probe.ts";
import type { Store } from "../store/store.ts";
import { latestRelease, newer, pin, resolveInstall, runUpdate } from "./install.ts";

const REFRESH_MS = 12 * 3600_000;
const OFFLINE_RETRY_MS = 3600_000;
type Available = Extract<ToolUpdate, { state: "available" }>;
type Entry = {
  status?: ToolUpdate;
  pending?: "owner" | "automatic";
  release?: { latest: string; expires: number; source: string };
  checkAfter: number;
  identity?: string;
};
type Options = {
  store: Store;
  changed: () => void;
  log: (line: string) => void;
  reserve: (tool: Tool, work: () => Promise<void>) => Promise<void> | undefined;
  refresh: (tool: Tool) => Promise<string | null>;
  installed?: typeof version;
  resolve?: typeof resolveInstall;
  latest?: typeof latestRelease;
  execute?: typeof runUpdate;
  now?: () => number;
};

export class ToolUpdateService {
  readonly #stop = new AbortController();
  readonly #entries: Record<Tool, Entry> = { claude: { checkAfter: 0 }, codex: { checkAfter: 0 } };
  readonly #o: Required<Options>;
  #timer?: NodeJS.Timeout;
  #work?: Promise<void>;
  #automatic: boolean;

  constructor(options: Options) {
    this.#o = { installed: version, resolve: resolveInstall, latest: latestRelease, execute: runUpdate, now: Date.now, ...options };
    const db = options.store.database;
    db.exec("CREATE TABLE IF NOT EXISTS tool_update_settings (id INTEGER PRIMARY KEY CHECK (id = 1), automatic INTEGER NOT NULL CHECK (automatic IN (0, 1))) STRICT");
    this.#automatic = db.prepare("SELECT automatic FROM tool_update_settings WHERE id = 1").get()?.automatic === 1;
  }

  status(): ToolUpdates {
    const status: ToolUpdates = { automatic: this.#automatic, tools: {} };
    for (const tool of tools) {
      const entry = this.#entries[tool].status;
      if (entry) status.tools[tool] = entry;
    }
    return status;
  }

  start(): void {
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), 2000).unref();
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    this.#stop.abort();
    await this.#work;
  }

  command(command: ToolUpdateAction): void {
    if (this.#stop.signal.aborted) return;
    if (command.action === "automatic") {
      this.#o.store.database.prepare("INSERT INTO tool_update_settings VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET automatic = excluded.automatic").run(Number(command.enabled));
      this.#automatic = command.enabled;
      for (const tool of tools) {
        const entry = this.#entries[tool];
        if (!command.enabled && entry.pending === "automatic" && entry.status?.state === "queued") {
          entry.pending = undefined;
          entry.status = { ...entry.status, state: "available" };
        }
      }
    } else {
      const entry = this.#entries[command.tool];
      const status = entry.status;
      if (!status || status.state === "updated" || status.state === "updating" ||
          !status.canUpdate || status.current !== command.current || status.latest !== command.latest) return;
      entry.pending = "owner";
      entry.status = { ...status, state: "queued" };
    }
    this.#o.changed();
    void this.tick();
  }

  tick(): Promise<void> {
    if (this.#stop.signal.aborted) return Promise.resolve();
    this.#work ??= Promise.all(tools.map((tool) => this.#tickTool(tool))).then(() => {}).finally(() => { this.#work = undefined; });
    return this.#work;
  }

  async #tickTool(tool: Tool): Promise<void> {
    const entry = this.#entries[tool];
    try {
      if (!entry.pending && this.#o.now() >= entry.checkAfter) await this.#check(tool, entry);
      const status = entry.status;
      if (this.#stop.signal.aborted || !status) return;
      if (this.#automatic && status.state === "available" && status.method === "npm" && status.canUpdate) {
        entry.pending = "automatic";
        entry.status = { ...status, state: "queued" };
        this.#o.changed();
      }
      const queued = entry.status;
      if (entry.pending && queued?.state === "queued") {
        await this.#o.reserve(tool, () => this.#update(tool, entry, { ...queued, state: "available" }));
      }
    } catch {
      if (entry.status?.state === "updating") {
        entry.status = { ...entry.status, state: "failed", summary: "Pitwall could not verify the update." };
        this.#o.changed();
      }
    }
  }

  async #check(tool: Tool, entry: Entry): Promise<void> {
    const now = this.#o.now();
    entry.checkAfter = now + OFFLINE_RETRY_MS;
    const current = ReleaseVersion.safeParse(await this.#o.installed(tool, this.#stop.signal)).data;
    if (entry.pending || this.#stop.signal.aborted) return;
    if (!current) {
      entry.status = undefined;
      this.#o.changed();
      return;
    }
    const install = await this.#o.resolve(tool);
    const source = install.source.url;
    if (entry.release?.source !== source || entry.release.expires <= now) {
      const latest = await this.#o.latest(install.source, globalThis.fetch, this.#stop.signal).catch(() => undefined);
      if (latest) entry.release = { latest, source, expires: now + REFRESH_MS };
    }
    if (entry.pending || this.#stop.signal.aborted) return;
    const latest = entry.release?.source === source && entry.release.expires > now ? entry.release.latest : undefined;
    const previous = entry.status;
    entry.identity = JSON.stringify(install.invocation);
    const available: Available | undefined = latest && newer(latest, current) ? {
      state: "available", current, latest, method: install.method, canUpdate: Boolean(install.invocation),
      ...(install.command ? { command: pin(install.method, install.command, latest) } : {}),
    } : undefined;
    entry.status = available
      ? previous?.state === "failed" && previous.current === current && previous.latest === latest
        ? { ...available, state: "failed", summary: previous.summary } : available
      : previous?.state === "updated" && previous.current === current ? previous : undefined;
    this.#o.changed();
  }

  async #update(tool: Tool, entry: Entry, available: Available): Promise<void> {
    entry.pending = undefined;
    entry.status = { ...available, state: "updating" };
    this.#o.changed();
    const fail = (summary: string, canUpdate = available.canUpdate) => {
      entry.status = { ...available, state: "failed", canUpdate, summary };
    };
    try {
      const signal = this.#stop.signal;
      const current = ReleaseVersion.safeParse(await this.#o.installed(tool, signal)).data;
      const install = await this.#o.resolve(tool);
      if (signal.aborted) return;
      if (current && !newer(available.latest, current)) {
        const refreshed = await this.#o.refresh(tool);
        if (refreshed) entry.status = { state: "updated", current, summary: `Already on ${current}.` };
        else fail("The installed version could not be verified.");
      } else if (current !== available.current || install.method !== available.method || install.source.url !== entry.release?.source ||
          (install.invocation && JSON.stringify(install.invocation) !== entry.identity)) {
        fail("The installation changed. Pitwall will check it again.", false);
        entry.checkAfter = 0;
      } else if (!install.invocation) {
        fail("Run the update command on the computer.", false);
      } else {
        const error = await this.#o.execute({ ...install, invocation: install.invocation }, available.latest, signal, { tool, log: this.#o.log });
        if (signal.aborted) return;
        const installed = ReleaseVersion.safeParse(await this.#o.refresh(tool)).data;
        if (installed && newer(installed, current)) {
          entry.status = { state: "updated", current: installed, summary: `Updated from ${current} to ${installed}.` };
        } else {
          fail(error ?? "The updater finished without changing the installed version.");
        }
      }
    } finally {
      if (!this.#stop.signal.aborted) this.#o.changed();
    }
  }
}

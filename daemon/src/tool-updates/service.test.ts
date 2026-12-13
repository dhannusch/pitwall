import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Store } from "../store/store.ts";
import { ToolUpdateService } from "./service.ts";
import type { Install } from "./install.ts";

let store: Store;
beforeEach(() => { store = Store.open(":memory:"); });
afterEach(() => store.close());

const npm: Install = { method: "npm", source: { url: "https://example.test", format: "package" },
  command: "npm install -g @openai/codex@latest", invocation: { program: "npm", args: ["install"] } };
const manual = { action: "update", tool: "codex", current: "0.172.0", latest: "0.177.4" } as const;

function fixture(options: Partial<ConstructorParameters<typeof ToolUpdateService>[0]> = {}) {
  let current: string = manual.current;
  let busy = false;
  const latest = vi.fn(async () => "0.177.4");
  const execute = vi.fn(async () => { current = "0.177.4"; return undefined; });
  const refresh = vi.fn(async () => current);
  const service = new ToolUpdateService({
    store, latest, execute, refresh, log: () => {}, changed: () => {},
    installed: async (tool) => tool === "codex" ? current : null,
    resolve: async () => npm, reserve: (_tool, work) => busy ? undefined : work(),
    ...options,
  });
  return { service, latest, execute, refresh, busy: (value: boolean) => { busy = value; } };
}

it("checks once, quietly backs off offline and reuses fresh metadata", async () => {
  let now = 0;
  const f = fixture({ now: () => now });
  f.latest.mockRejectedValueOnce(new Error("offline"));
  await f.service.tick();
  expect(f.service.status()).toEqual({ automatic: false, tools: {} });
  await f.service.tick();
  expect(f.latest).toHaveBeenCalledTimes(1);
  now += 3600_000;
  await f.service.tick();
  now += 3600_000;
  await f.service.tick();
  expect(f.latest).toHaveBeenCalledTimes(2);
  expect(f.service.status().tools.codex).toMatchObject({ state: "available", current: "0.172.0", latest: "0.177.4" });
  expect(f.execute).not.toHaveBeenCalled();
});

it("reports the exact version it would install, never @latest", async () => {
  const f = fixture();
  await f.service.tick();
  expect(f.service.status().tools.codex).toMatchObject({ command: "npm install -g @openai/codex@0.177.4" });
  const brew = fixture({ resolve: async () => ({ method: "homebrew", source: npm.source, command: "brew upgrade --cask codex" }) });
  await brew.service.tick();
  expect(brew.service.status().tools.codex).toMatchObject({ command: "brew upgrade --cask codex", canUpdate: false });
  const unknown = fixture({ resolve: async () => ({ method: "unknown", source: npm.source }) });
  await unknown.service.tick();
  expect(unknown.service.status().tools.codex).not.toHaveProperty("command");
});

it("queues owner updates while busy, rejects stale targets, then verifies and refreshes once", async () => {
  const f = fixture();
  await f.service.tick();
  f.service.command({ ...manual, latest: "0.180.0" });
  expect(f.service.status().tools.codex?.state).toBe("available");
  f.busy(true);
  f.service.command(manual);
  f.service.command(manual);
  await f.service.tick();
  expect(f.service.status().tools.codex?.state).toBe("queued");
  expect(f.execute).not.toHaveBeenCalled();
  f.busy(false);
  await f.service.tick();
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.refresh).toHaveBeenCalledWith("codex");
  expect(f.service.status().tools.codex).toMatchObject({ state: "updated", current: "0.177.4" });
});

it("persists opt-in and drops an automatic queue when switched off", async () => {
  const f = fixture();
  f.busy(true);
  f.service.command({ action: "automatic", enabled: true });
  await f.service.tick();
  expect(f.service.status().tools.codex?.state).toBe("queued");
  expect(fixture().service.status().automatic).toBe(true);
  f.service.command({ action: "automatic", enabled: false });
  f.busy(false);
  await f.service.tick();
  expect(f.service.status().tools.codex?.state).toBe("available");
  expect(f.execute).not.toHaveBeenCalled();
  expect(fixture().service.status().automatic).toBe(false);
});

it("leaves native installs to their updater and reports npm failure without a retry loop", async () => {
  const native = fixture({ resolve: async () => ({ ...npm, method: "native" }) });
  native.service.command({ action: "automatic", enabled: true });
  await native.service.tick();
  expect(native.execute).not.toHaveBeenCalled();
  const f = fixture({ execute: async () => "The updater exited with code 1." });
  await f.service.tick();
  expect(f.service.status().tools.codex).toMatchObject({ state: "failed", summary: "The updater exited with code 1." });
  await f.service.tick();
  expect(f.refresh).toHaveBeenCalledTimes(1);
});

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventId } from "@pitwall/protocol";
import { allowedDir, pitwallPaths } from "./config.ts";
import { ROOT_EVENTS, Roots } from "./roots.ts";
import { Store } from "./store/store.ts";

let temp: string;
let store: Store;
let roots: Roots;
let paths: ReturnType<typeof pitwallPaths>;
let folder: string;
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), "pw-roots-")));
  paths = pitwallPaths({ PITWALL_HOME: join(temp, "data") });
  mkdirSync(paths.home);
  folder = join(temp, "repo");
  mkdirSync(folder);
  store = Store.open(paths.store);
  roots = new Roots(paths, store);
});
afterEach(() => {
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

describe("allowed root management", () => {
  it("adds, lists and removes canonical roots, with one audit event per change", () => {
    symlinkSync(folder, join(temp, "alias"));
    expect(roots.list()).toEqual({ roots: [] });
    expect(roots.change("allow", join(temp, "alias"), "grok")).toEqual({ roots: [folder] });
    expect(roots.change("allow", folder, "grok")).toEqual({ roots: [folder] });
    expect(store.listEvents(ROOT_EVENTS)).toHaveLength(1);
    expect(JSON.parse(store.listEvents(ROOT_EVENTS)[0]!.line)).toEqual({ action: "allow", path: folder, agent: "grok", roots: [folder] });
    expect(new Roots(paths, store).list()).toEqual({ roots: [folder] });
    expect(allowedDir(folder, roots.list().roots, paths.home)).toBe(folder);
    roots.change("disallow", folder, "grok");
    roots.change("disallow", folder, "grok");
    expect(roots.list()).toEqual({ roots: [] });
    expect(store.listEvents(ROOT_EVENTS)).toHaveLength(2);
    expect(() => allowedDir(folder, roots.list().roots, paths.home)).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
  });

  it("can remove a deleted folder and preserves other config fields", () => {
    writeFileSync(paths.config, JSON.stringify({ roots: [folder], future: { enabled: true } }));
    rmSync(folder, { recursive: true });
    expect(roots.change("disallow", folder, "grok")).toEqual({ roots: [] });
    expect(JSON.parse(readFileSync(paths.config, "utf8"))).toEqual({ roots: [], future: { enabled: true } });
  });

  it("refuses sensitive folders and their aliases, even under a broad manual root", () => {
    const sensitive = ["/", homedir(), paths.home, join(paths.home, "jobs"),
      ...[".ssh", ".claude", ".codex", ".pitwall", ".config", ".aws", ".gnupg"].map((s) => join(homedir(), s))];
    for (const path of sensitive) {
      expect(() => roots.change("allow", path, "grok")).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
    }
    symlinkSync(paths.home, join(temp, "alias"));
    expect(() => roots.change("allow", join(temp, "alias"), "grok")).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
    expect(() => allowedDir(paths.home, [temp], paths.home)).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
    expect(store.listEvents(ROOT_EVENTS)).toHaveLength(0);
  });

  it("refuses missing paths and files", () => {
    const file = join(temp, "file");
    writeFileSync(file, "x");
    for (const path of [join(temp, "missing"), file]) {
      expect(() => roots.change("allow", path, "grok")).toThrow(expect.objectContaining({ code: "dir_not_found" }));
    }
  });

  it("recovers a change interrupted before or after appending its event exactly once", () => {
    const event = { id: EventId.parse("root-change"), job: ROOT_EVENTS, at: new Date(), kind: "message" as const, line: "allowed folder" };
    for (const prewritten of [false, true]) {
      if (prewritten) store.appendEvent(event);
      writeFileSync(paths.config, JSON.stringify({ roots: [folder], pendingRootEvent: event }));
      expect(new Roots(paths, store).list()).toEqual({ roots: [folder] });
      expect(store.listEvents(ROOT_EVENTS)).toHaveLength(1);
      expect(JSON.parse(readFileSync(paths.config, "utf8"))).not.toHaveProperty("pendingRootEvent");
    }
  });

  it("never replaces an invalid config", () => {
    writeFileSync(paths.config, "invalid");
    expect(() => roots.change("allow", folder, "grok")).toThrow(expect.objectContaining({ code: "bad_config" }));
    expect(readFileSync(paths.config, "utf8")).toBe("invalid");
  });
});

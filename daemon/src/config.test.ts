import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowedDir, loadConfig, pitwallPaths } from "./config.ts";

let dir: string;
let root: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pitwall-config-")));
  root = join(dir, "code");
  mkdirSync(join(root, "app", "src"), { recursive: true });
  mkdirSync(join(dir, "code-other"));
  mkdirSync(join(dir, "secrets"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("allowedDir", () => {
  it("accepts a root and any folder inside it, as a real path", () => {
    expect(allowedDir(root, [root])).toBe(root);
    expect(allowedDir(join(root, "app", "src"), [join(dir, "nope"), root])).toBe(join(root, "app", "src"));
    expect(allowedDir(join(root, "app", "..", "app"), [root])).toBe(join(root, "app"));
  });

  const outside: [name: string, path: () => string][] = [
    ["the root's parent", () => dir],
    ["a sibling that shares the root's name as a prefix", () => join(dir, "code-other")],
    ["a symlink inside the root that points outside it", () => {
      symlinkSync(join(dir, "secrets"), join(root, "link"));
      return join(root, "link");
    }],
  ];
  it.each(outside)("refuses %s with dir_not_allowed", (_, path) => {
    expect(() => allowedDir(path(), [root])).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
  });

  it("refuses everything when no roots are set", () => {
    expect(() => allowedDir(root, [])).toThrow(expect.objectContaining({ code: "dir_not_allowed" }));
  });

  it("reports a missing folder as dir_not_found", () => {
    expect(() => allowedDir(join(root, "missing"), [root])).toThrow(expect.objectContaining({ code: "dir_not_found" }));
  });
});

describe("loadConfig", () => {
  it("accepts a positive stall timeout in seconds", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ stallTimeoutSeconds: 120 }));
    expect(loadConfig(path).stallTimeoutSeconds).toBe(120);
    writeFileSync(path, JSON.stringify({ stallTimeoutSeconds: 0 }));
    expect(() => loadConfig(path)).toThrow(expect.objectContaining({ code: "bad_config" }));
  });

  it("has no roots when the file is missing", () => {
    expect(loadConfig(join(dir, "config.json"))).toEqual({ roots: [] });
  });

  it("expands ~ in roots", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ roots: ["~/code", "/srv/repos"] }));
    expect(loadConfig(join(dir, "config.json"))).toEqual({ roots: [join(homedir(), "code"), "/srv/repos"] });
  });

  it.each([
    ["invalid JSON", "{ roots: "],
    ["roots that are not strings", JSON.stringify({ roots: [1] })],
  ])("reports %s as bad_config", (_, body) => {
    writeFileSync(join(dir, "config.json"), body);
    expect(() => loadConfig(join(dir, "config.json"))).toThrow(expect.objectContaining({ code: "bad_config" }));
  });
});

describe("pitwallPaths", () => {
  it("uses PITWALL_HOME, or ~/.pitwall", () => {
    expect(pitwallPaths({ PITWALL_HOME: "/x/pw" }).socket).toBe("/x/pw/pitwall.sock");
    expect(pitwallPaths({}).home).toBe(join(homedir(), ".pitwall"));
  });
});

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { PitwallError } from "./cli/wire.ts";

export type Paths = {
  home: string;
  socket: string;
  pid: string;
  lock: string;
  store: string;
  config: string;
  log: string;
  jobs: string;
};

/** Where Pitwall keeps its state: `$PITWALL_HOME`, or `~/.pitwall`. */
export function pitwallPaths(env: Readonly<Record<string, string | undefined>> = process.env): Paths {
  const home = resolve(expandHome(env.PITWALL_HOME || "~/.pitwall"));
  return {
    home,
    socket: join(home, "pitwall.sock"),
    pid: join(home, "daemon.pid"),
    lock: join(home, "daemon.lock"),
    store: join(home, "store.db"),
    config: join(home, "config.json"),
    log: join(home, "daemon.log"),
    jobs: join(home, "jobs"),
  };
}

export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

const ConfigFile = z.object({ roots: z.array(z.string().min(1)).default([]), askTimeoutSeconds: z.number().positive().max(540).optional(), generateTitles: z.boolean().optional() });
export type Config = { roots: string[]; askTimeoutSeconds?: number; generateTitles?: boolean };

/** Reads `config.json`. A missing file means no roots, so every `--dir` is refused until one is added with `pitwall allow`. */
export function loadConfig(path: string): Config {
  if (!existsSync(path)) return { roots: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new PitwallError("bad_config", `${path} is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = ConfigFile.safeParse(raw);
  if (!parsed.success) throw new PitwallError("bad_config", `${path}: ${z.prettifyError(parsed.error)}`);
  return { roots: parsed.data.roots.map((root) => resolve(expandHome(root))), ...(parsed.data.askTimeoutSeconds === undefined ? {} : { askTimeoutSeconds: parsed.data.askTimeoutSeconds }), ...(parsed.data.generateTitles === undefined ? {} : { generateTitles: parsed.data.generateTitles }) };
}

/** The real path of `dir` when it is one of `roots` or inside one. Symlinks are resolved on both sides first. */
export function allowedDir(dir: string, roots: readonly string[], home = pitwallPaths().home): string {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    throw new PitwallError("dir_not_found", `${dir} does not exist`);
  }
  assertSafeFolder(real, home);
  const inside = roots.some((root) => {
    if (!existsSync(root)) return false;
    const rel = relative(realpathSync(root), real);
    return rel === "" || (rel.split(sep)[0] !== ".." && !isAbsolute(rel));
  });
  if (!inside) {
    const list = roots.length === 0 ? "none are set" : roots.join(", ");
    throw new PitwallError("dir_not_allowed", `${real} is outside the allowed roots (${list}). Run pitwall allow <path>.`);
  }
  return real;
}

/** Resolve existing ancestors too, so aliases and missing protected folders cannot bypass the guard. */
export function canonicalPath(path: string): string {
  const absolute = resolve(expandHome(path));
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = resolve(absolute, "..");
  return parent === absolute ? absolute : join(canonicalPath(parent), absolute.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
}

export function assertSafeFolder(path: string, dataHome: string): void {
  const real = canonicalPath(path);
  const userHome = canonicalPath(homedir());
  const protectedPaths = [".ssh", ".claude", ".codex", ".pitwall", ".config", ".aws", ".gnupg"]
    .map((name) => canonicalPath(join(homedir(), name)));
  protectedPaths.push(canonicalPath(dataHome));
  if (real === resolve(sep) || real === userHome || protectedPaths.some((secret) => {
    const rel = relative(secret, real);
    return rel === "" || (!isAbsolute(rel) && rel.split(sep)[0] !== "..");
  })) throw new PitwallError("dir_not_allowed", `${path} is a protected folder`);
}

export function rootFolder(path: string, dataHome: string): string {
  const real = canonicalPath(path);
  assertSafeFolder(real, dataHome);
  if (!existsSync(real) || !statSync(real).isDirectory()) throw new PitwallError("dir_not_found", `${path} is not an existing folder`);
  return real;
}

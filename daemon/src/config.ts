import { existsSync, readFileSync, realpathSync } from "node:fs";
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

const ConfigFile = z.object({ roots: z.array(z.string().min(1)).default([]) });
export type Config = { roots: string[] };

/** Reads `config.json`. A missing file means no roots, so every `--dir` is refused until the owner adds one. */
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
  return { roots: parsed.data.roots.map((root) => resolve(expandHome(root))) };
}

/** The real path of `dir` when it is one of `roots` or inside one. Symlinks are resolved on both sides first. */
export function allowedDir(dir: string, roots: readonly string[]): string {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    throw new PitwallError("dir_not_found", `${dir} does not exist`);
  }
  const inside = roots.some((root) => {
    if (!existsSync(root)) return false;
    const rel = relative(realpathSync(root), real);
    return rel === "" || (rel.split(sep)[0] !== ".." && !isAbsolute(rel));
  });
  if (!inside) {
    const list = roots.length === 0 ? "none are set" : roots.join(", ");
    throw new PitwallError("dir_not_allowed", `${real} is outside the allowed roots (${list}). Add a root to "roots" in the Pitwall config.json.`);
  }
  return real;
}

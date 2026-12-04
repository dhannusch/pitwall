import { createHash } from "node:crypto";
import { posix } from "node:path";
import { SkillName } from "@pitwall/protocol";
import type { TarEntry } from "./tar.ts";

export const MAX_PACKAGE_BYTES = 5_000_000;
export const MAX_PACKAGE_FILES = 500;

/** One file of a skill package, by its path inside the package. A link keeps its target in `data`. */
export type PackageFile = { path: string; kind: "file" | "exec" | "link"; data: Buffer };
export type SkillPackage = { name: string; description: string; files: PackageFile[]; digest: string; bytes: number };

export class PackageError extends Error {}

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** The hash Pitwall records for one file, so a link and a file with the same bytes differ. */
export const fileHash = (file: Pick<PackageFile, "kind" | "data">) => sha256(Buffer.concat([Buffer.from(`${file.kind}\0`), file.data]));

/** One digest over every path, kind and content, in path order. */
export const packageDigest = (files: readonly PackageFile[]) =>
  sha256([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\0${fileHash(f)}\n`).join(""));

function cleanPath(path: string): string {
  const parts = path.split("/");
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new PackageError(`unsafe path ${JSON.stringify(path)} in the package`);
  }
  return path;
}

/** Frontmatter `name:` and `description:` from SKILL.md. Only those two plain lines are read. */
function frontmatter(text: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: { name?: string; description?: string } = {};
  for (const line of match?.[1]?.split(/\r?\n/) ?? []) {
    const field = /^(name|description):\s*(.*)$/.exec(line);
    if (field?.[1] && field[2] !== undefined) out[field[1] as "name" | "description"] = field[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/**
 * Turns the tar entries under one folder into a package. Rejects any path that leaves the folder,
 * any link whose target leaves it, anything written through a link, other entry types, a package
 * over the size or file limits, and a folder without SKILL.md. Nothing in the package runs.
 */
export function buildPackage(entries: readonly TarEntry[], prefix: string, folderName: string): SkillPackage {
  const files: PackageFile[] = [];
  let bytes = 0;
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const rel = entry.path.slice(prefix.length).replace(/\/$/, "");
    if (rel === "" || entry.type === "dir") continue;
    const path = cleanPath(rel);
    if (entry.type === "other") throw new PackageError(`${path} is not a file, folder or link`);
    if (entry.type === "symlink") {
      const target = entry.linkname;
      const resolved = posix.normalize(posix.join(posix.dirname(path), target));
      if (target.startsWith("/") || resolved === ".." || resolved.startsWith("../")) throw new PackageError(`link ${path} points outside the package`);
      files.push({ path, kind: "link", data: Buffer.from(target) });
    } else {
      files.push({ path, kind: entry.mode & 0o111 ? "exec" : "file", data: entry.data });
    }
    bytes += entry.data.length;
    if (bytes > MAX_PACKAGE_BYTES) throw new PackageError(`the package is over ${MAX_PACKAGE_BYTES / 1e6} MB`);
    if (files.length > MAX_PACKAGE_FILES) throw new PackageError(`the package has over ${MAX_PACKAGE_FILES} files`);
  }
  const links = files.filter((f) => f.kind === "link").map((f) => `${f.path}/`);
  const through = files.find((f) => links.some((link) => f.path.startsWith(link)));
  if (through) throw new PackageError(`${through.path} is inside a link`);
  const skill = files.find((f) => f.path === "SKILL.md");
  if (!skill || skill.kind === "link") throw new PackageError("the folder has no SKILL.md");
  const meta = frontmatter(skill.data.toString("utf8"));
  const name = SkillName.safeParse(meta.name ?? folderName.toLowerCase());
  if (!name.success) throw new PackageError(`the skill name ${JSON.stringify(meta.name ?? folderName)} is not lowercase letters, digits and dashes`);
  return { name: name.data, description: (meta.description ?? "").slice(0, 1024), files, digest: packageDigest(files), bytes };
}

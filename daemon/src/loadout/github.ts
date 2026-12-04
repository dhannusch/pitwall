import { posix } from "node:path";
import { SkillSource, type LoadoutSkill } from "@pitwall/protocol";
import { PackageError, buildPackage, type SkillPackage } from "./package.ts";
import { readTarGz } from "./tar.ts";

export type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const MAX_ARCHIVE_BYTES = 300_000_000;
const TIMEOUT_MS = 60_000;

/** A GitHub folder URL split into the repo and the segments after `tree/` or `blob/`. */
export function parseFolderUrl(url: string): { repo: string; rest: string[] } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new PackageError("Paste a GitHub folder URL, such as https://github.com/owner/repo/tree/main/skills/name.");
  }
  const segments = parsed.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [owner, name, kind, ...rest] = segments;
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.username || parsed.password || !owner || !name) {
    throw new PackageError("Only public https://github.com folder URLs are supported.");
  }
  if (kind !== undefined && kind !== "tree" && kind !== "blob") throw new PackageError("Use the URL of a folder: …/tree/<branch>/<path>.");
  if (kind === "blob" && rest.at(-1) === "SKILL.md") rest.pop();
  const repo = `${owner}/${name.replace(/\.git$/, "")}`;
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new PackageError("That is not a GitHub repo name.");
  return { repo, rest };
}

/** Refs from git's smart HTTP ref advertisement, with annotated tags peeled to their commits. */
export function parseRefs(body: string): { head?: string; refs: Map<string, string> } {
  const refs = new Map<string, string>();
  let head: string | undefined;
  for (const line of body.split("\n")) {
    const match = /^[0-9a-f]{4}([0-9a-f]{40}) ([^\0\s]+)/.exec(line.replace(/^0000/, ""));
    if (!match?.[1] || !match[2]) continue;
    const [, sha, name] = match;
    if (name.endsWith("^{}")) refs.set(name.slice(0, -3), sha);
    else if (!refs.has(name)) refs.set(name, sha);
    if (name === "HEAD") head = sha;
  }
  return { head, refs };
}

/** Picks the commit and folder from the segments after `tree/`, where a branch name may itself hold slashes. */
export function pickRef(rest: readonly string[], refs: { head?: string; refs: Map<string, string> }): { commit: string; path: string } {
  if (rest.length === 0) {
    if (!refs.head) throw new PackageError("The repo has no default branch.");
    return { commit: refs.head, path: "" };
  }
  if (/^[0-9a-f]{40}$/.test(rest[0]!)) return { commit: rest[0]!, path: rest.slice(1).join("/") };
  for (let take = rest.length; take > 0; take--) {
    const ref = rest.slice(0, take).join("/");
    const commit = refs.refs.get(`refs/heads/${ref}`) ?? refs.refs.get(`refs/tags/${ref}`);
    if (commit) return { commit, path: rest.slice(take).join("/") };
  }
  throw new PackageError(`No branch or tag named ${JSON.stringify(rest[0])} in that repo.`);
}

async function get(fetch: Fetch, url: string, what: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: Error) => {
    throw new PackageError(`Could not reach GitHub for ${what}: ${error.message}`);
  });
  if (response.status === 404 || response.status === 401) throw new PackageError("GitHub has no public repo at that URL.");
  if (!response.ok || !response.body) throw new PackageError(`GitHub answered ${response.status} for ${what}.`);
  return response;
}

/** Downloads one commit's tarball and builds the package from one folder, stopping once past it. */
export async function downloadPackage(fetch: Fetch, source: SkillSource): Promise<SkillPackage> {
  const response = await get(fetch, `https://codeload.github.com/${source.repo}/tar.gz/${source.commit}`, "the archive");
  let top: string | undefined;
  let seen = false;
  const prefix = () => `${top}${source.path ? `${source.path}/` : ""}`;
  const entries = await readTarGz(response.body!, (path) => {
    top ??= `${path.split("/")[0]}/`;
    if (path.startsWith(prefix())) { seen = true; return "keep"; }
    return seen ? "stop" : "skip";
  }, MAX_ARCHIVE_BYTES);
  if (!seen) throw new PackageError(`The commit has no folder ${source.path || "/"}.`);
  return buildPackage(entries, prefix(), posix.basename(source.path) || source.repo.split("/")[1]!);
}

/** Resolves a folder URL to a pinned commit and checks the package there, without writing anything. */
export async function resolveSkill(fetch: Fetch, url: string): Promise<LoadoutSkill> {
  const { repo, rest } = parseFolderUrl(url);
  const advert = await get(fetch, `https://github.com/${repo}.git/info/refs?service=git-upload-pack`, "the branches");
  const { commit, path } = pickRef(rest, parseRefs(await advert.text()));
  const source = SkillSource.parse({ repo, path, commit });
  const pkg = await downloadPackage(fetch, source);
  return { name: pkg.name, description: pkg.description, source, digest: pkg.digest, files: pkg.files.length, bytes: pkg.bytes };
}

import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { downloadPackage, parseFolderUrl, parseRefs, pickRef, resolveSkill, type Fetch } from "./github.ts";
import { MAX_PACKAGE_BYTES, PackageError, buildPackage } from "./package.ts";
import type { TarEntry } from "./tar.ts";

type Entry = { path: string; type?: "0" | "2" | "5" | "1"; body?: string | Buffer; link?: string; mode?: number };

/** A gzipped tar like GitHub's: a pax global header, then a top folder, with pax records for long paths. */
function tarball(entries: readonly Entry[]): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, flag: string, size: number, link = "", mode = 0o644) => {
    const block = Buffer.alloc(512);
    block.write(name.slice(0, 100), 0);
    block.write(`${mode.toString(8).padStart(7, "0")}\0`, 100);
    block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
    block.write(" ".repeat(8), 148);
    block.write(flag, 156);
    block.write(link, 157);
    block.write("ustar\0", 257);
    block.write("00", 263);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    return block;
  };
  const push = (name: string, flag: string, data: Buffer, link = "", mode?: number) => {
    blocks.push(header(name, flag, data.length, link, mode), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  push("pax_global_header", "g", Buffer.from("52 comment=0123456789012345678901234567890123456789\n"));
  for (const entry of entries) {
    const data = Buffer.from(entry.body ?? "");
    if (entry.path.length > 100) {
      const record = ` path=${entry.path}\n`;
      let length = record.length + 2;
      while (`${length}${record}`.length !== length) length++;
      push("PaxHeader", "x", Buffer.from(`${length}${record}`));
    }
    push(entry.path, entry.type ?? "0", entry.type === "2" || entry.type === "5" ? Buffer.alloc(0) : data, entry.link, entry.mode);
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const top = "acme-skills-0123456/";
const skillMd = "---\nname: release-checks\ndescription: Checks a release before handing it over.\n---\nRun the checks.\n";
const repo: Entry[] = [
  { path: top, type: "5" },
  { path: `${top}README.md`, body: "repo" },
  { path: `${top}skills/`, type: "5" },
  { path: `${top}skills/aaa/SKILL.md`, body: "---\nname: aaa\n---\n" },
  { path: `${top}skills/release-checks/`, type: "5" },
  { path: `${top}skills/release-checks/SKILL.md`, body: skillMd },
  { path: `${top}skills/release-checks/check.sh`, body: "echo ok\n", mode: 0o755 },
  { path: `${top}skills/release-checks/docs/${"long-name-".repeat(12)}.md`, body: "long" },
  { path: `${top}skills/release-checks/latest.md`, type: "2", link: "SKILL.md" },
  { path: `${top}skills/zzz/SKILL.md`, body: "after the folder" },
];

const commit = "f".repeat(40);
const advert = [
  "001e# service=git-upload-pack",
  `0000015b${commit} HEAD\0multi_ack side-band-64k symref=HEAD:refs/heads/main`,
  `003f${commit} refs/heads/main`,
  `0048${"e".repeat(40)} refs/heads/feature/new-skill`,
  `003f${"d".repeat(40)} refs/tags/v1`,
  `0042${"b".repeat(40)} refs/tags/v1^{}`,
  "0000",
].join("\n");

function fakeGithub(archive: Buffer): Fetch & { urls: string[] } {
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    if (url.includes("/info/refs")) return new Response(advert);
    if (url.startsWith("https://codeload.github.com/")) return new Response(new Uint8Array(archive));
    return new Response("not found", { status: 404 });
  };
  return Object.assign(fetch, { urls });
}

const entry = (path: string, extra: Partial<TarEntry> = {}): TarEntry => ({ path, type: "file", mode: 0o644, linkname: "", data: Buffer.from("x"), ...extra });
const withSkill = (...rest: TarEntry[]) => [entry("p/SKILL.md", { data: Buffer.from("---\nname: ok\n---\n") }), ...rest];
const reject = (entries: TarEntry[]) => expect(() => buildPackage(entries, "p/", "ok")).toThrow(PackageError);

describe("skill packages", () => {
  it("resolves a folder URL to a pinned commit and reads only that folder", async () => {
    const github = fakeGithub(tarball(repo));
    const skill = await resolveSkill(github, "https://github.com/acme/skills/tree/main/skills/release-checks");
    expect(skill).toMatchObject({
      name: "release-checks",
      description: "Checks a release before handing it over.",
      source: { repo: "acme/skills", path: "skills/release-checks", commit },
      files: 4,
    });
    expect(github.urls).toEqual([
      "https://github.com/acme/skills.git/info/refs?service=git-upload-pack",
      `https://codeload.github.com/acme/skills/tar.gz/${commit}`,
    ]);
    const pkg = await downloadPackage(github, skill.source);
    expect(pkg.digest).toBe(skill.digest);
    expect(pkg.files.map((f) => [f.path, f.kind])).toEqual([
      ["SKILL.md", "file"], ["check.sh", "exec"], [`docs/${"long-name-".repeat(12)}.md`, "file"], ["latest.md", "link"],
    ]);
  });

  it("picks branches with slashes, tags and commits, and rejects other hosts", () => {
    const refs = parseRefs(advert);
    expect(refs.head).toBe(commit);
    expect(pickRef(["feature", "new-skill", "skills", "x"], refs)).toEqual({ commit: "e".repeat(40), path: "skills/x" });
    expect(pickRef(["v1", "x"], refs)).toEqual({ commit: "b".repeat(40), path: "x" });
    expect(pickRef(["a".repeat(40), "x"], refs)).toEqual({ commit: "a".repeat(40), path: "x" });
    expect(pickRef([], refs)).toEqual({ commit, path: "" });
    expect(() => pickRef(["nope", "x"], refs)).toThrow(PackageError);
    expect(parseFolderUrl("https://github.com/acme/skills/blob/main/x/SKILL.md")).toEqual({ repo: "acme/skills", rest: ["main", "x"] });
    for (const url of ["http://github.com/a/b", "https://gitlab.com/a/b/tree/main", "https://user:pw@github.com/a/b", "https://github.com/a/b/pulls/1", "not a url"]) {
      expect(() => parseFolderUrl(url), url).toThrow(PackageError);
    }
  });

  it("rejects paths that leave the folder", () => {
    for (const path of ["p/../x", "p//x", "p/./x", "p/a\\b"]) reject(withSkill(entry(path)));
  });

  it("rejects links that point outside the folder, and files written through a link", () => {
    reject(withSkill(entry("p/escape", { type: "symlink", linkname: "../../etc/passwd" })));
    reject(withSkill(entry("p/abs", { type: "symlink", linkname: "/etc/passwd" })));
    reject(withSkill(entry("p/dir", { type: "symlink", linkname: "sub" }), entry("p/dir/file")));
    expect(buildPackage(withSkill(entry("p/a/inside", { type: "symlink", linkname: "../SKILL.md" })), "p/", "ok").files).toHaveLength(2);
  });

  it("rejects hard links and devices, oversized packages, too many files and a folder without SKILL.md", () => {
    reject(withSkill(entry("p/hard", { type: "other" })));
    reject(withSkill(entry("p/big", { data: Buffer.alloc(MAX_PACKAGE_BYTES) })));
    reject(withSkill(...Array.from({ length: 500 }, (_, i) => entry(`p/f${i}`))));
    reject([entry("p/README.md")]);
    expect(() => buildPackage([entry("p/SKILL.md", { data: Buffer.from("---\nname: Bad Name\n---\n") })], "p/", "x")).toThrow(/lowercase/);
  });

  it("refuses an archive that has no such folder", async () => {
    await expect(downloadPackage(fakeGithub(tarball(repo)), { repo: "acme/skills", path: "skills/missing", commit })).rejects.toThrow(/no folder/);
  });
});

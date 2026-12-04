import { describe, expect, it } from "vitest";
import { downloadPackage, parseFolderUrl, parseRefs, pickRef, resolveSkill } from "./github.ts";
import { MAX_PACKAGE_BYTES, PackageError, buildPackage } from "./package.ts";
import type { TarEntry } from "./tar.ts";
import { advert, commit, fakeGithub, repo, tarball } from "./fixtures/github.ts";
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

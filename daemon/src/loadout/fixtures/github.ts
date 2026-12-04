// A fake GitHub for tests: a git ref advertisement and gzipped tarballs shaped like codeload's.
import { gzipSync } from "node:zlib";
import type { Fetch } from "../github.ts";

export type Entry = { path: string; type?: "0" | "2" | "5" | "1"; body?: string | Buffer; link?: string; mode?: number };

/** A gzipped tar like GitHub's: a pax global header, then a top folder, with pax records for long paths. */
export function tarball(entries: readonly Entry[]): Buffer {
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

export const top = "acme-skills-0123456/";
export const skillMd = "---\nname: release-checks\ndescription: Checks a release before handing it over.\n---\nRun the checks.\n";
export const repo: Entry[] = [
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

export const commit = "f".repeat(40);
export const advert = [
  "001e# service=git-upload-pack",
  `0000015b${commit} HEAD\0multi_ack side-band-64k symref=HEAD:refs/heads/main`,
  `003f${commit} refs/heads/main`,
  `0048${"e".repeat(40)} refs/heads/feature/new-skill`,
  `003f${"d".repeat(40)} refs/tags/v1`,
  `0042${"b".repeat(40)} refs/tags/v1^{}`,
  "0000",
].join("\n");

export function fakeGithub(archive: Buffer): Fetch & { urls: string[] } {
  const urls: string[] = [];
  const fetch = async (url: string) => {
    urls.push(url);
    if (url.includes("/info/refs")) return new Response(advert);
    if (url.startsWith("https://codeload.github.com/")) return new Response(new Uint8Array(archive));
    return new Response("not found", { status: 404 });
  };
  return Object.assign(fetch, { urls });
}

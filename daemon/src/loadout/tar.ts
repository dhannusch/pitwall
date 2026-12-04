import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";

export type TarEntry = { path: string; type: "file" | "dir" | "symlink" | "other"; mode: number; linkname: string; data: Buffer };
/** What to do with an entry, decided from its path: keep its data, skip it, or end the read. */
export type Visit = "keep" | "skip" | "stop";

const BLOCK = 512;
const types: Record<string, TarEntry["type"]> = { "0": "file", "\0": "file", "5": "dir", "2": "symlink" };

const text = (block: Buffer, start: number, length: number) => {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
};
const octal = (block: Buffer, start: number, length: number) => parseInt(text(block, start, length).trim() || "0", 8);

/** Pax records: "<len> <key>=<value>\n". Only path and linkpath matter here. */
function pax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(32, at);
    const length = parseInt(data.subarray(at, space).toString(), 10);
    if (space === -1 || !(length > 0)) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * Reads a gzipped tar stream entry by entry, keeping data only for entries `visit` keeps. Reading
 * stops at the end of the archive, when `visit` says stop, or with an error past `maxBytes` read.
 */
export async function readTarGz(body: AsyncIterable<Uint8Array>, visit: (path: string) => Visit, maxBytes: number): Promise<TarEntry[]> {
  const gunzip = Readable.from(body).pipe(createGunzip());
  const kept: TarEntry[] = [];
  let pending = Buffer.alloc(0);
  let read = 0;
  let next: Record<string, string> = {};
  let longName: string | undefined;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      read += chunk.length;
      if (read > maxBytes) throw new Error(`the archive is larger than ${Math.round(maxBytes / 1e6)} MB`);
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (pending.length < BLOCK) break;
        const header = pending.subarray(0, BLOCK);
        if (header.every((byte) => byte === 0)) return kept;
        const size = octal(header, 124, 12);
        const padded = Math.ceil(size / BLOCK) * BLOCK;
        if (pending.length < BLOCK + padded) break;
        const data = pending.subarray(BLOCK, BLOCK + size);
        pending = pending.subarray(BLOCK + padded);
        const flag = String.fromCharCode(header[156] ?? 0);
        if (flag === "x") { next = pax(data); continue; }
        if (flag === "g") continue;
        if (flag === "L") { longName = text(data, 0, data.length); continue; }
        const prefix = text(header, 345, 155);
        const path = next.path ?? longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
        const linkname = next.linkpath ?? text(header, 157, 100);
        next = {};
        longName = undefined;
        const decision = visit(path);
        if (decision === "stop") return kept;
        if (decision === "keep") kept.push({ path, type: types[flag] ?? "other", mode: octal(header, 100, 8), linkname, data: Buffer.from(data) });
      }
    }
  } finally {
    gunzip.destroy();
  }
  return kept;
}

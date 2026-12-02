import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { DashboardMessage, TranscriptFrame } from "@pitwall/protocol";
import type { Jobs } from "./jobs.ts";
import type { Store } from "./store/store.ts";
import { defaultRoots, type TailerRoots } from "./tailer/tailer.ts";
import { formats } from "./tailer/formats.ts";
import { maskSecrets } from "./link/mask.ts";

const Block = z.object({ type: z.string(), text: z.string().optional(), content: z.unknown().optional(), name: z.string().optional(), input: z.unknown().optional(), output: z.unknown().optional() });
const LogLine = z.object({ type: z.string(), message: z.object({ role: z.string().optional(), content: z.unknown() }).optional(), payload: z.unknown().optional() });
const Payload = z.object({ type: z.string().optional(), role: z.string().optional(), message: z.string().optional(), content: z.unknown().optional(), arguments: z.string().optional(), input: z.string().optional(), output: z.union([z.string(), z.array(z.unknown())]).optional(), name: z.string().optional() });

function content(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!Array.isArray(raw)) return "";
  return raw.flatMap(item => {
    const block = Block.safeParse(item).data;
    if (!block) return [];
    if (block.type === "tool_use") return [`${block.name ?? "Tool"}\n${JSON.stringify(block.input ?? {})}`];
    if (block.type === "tool_result") return [content(block.content)];
    return block.text ?? [];
  }).join("\n");
}

/** Only conversation and tool content is projected, never session/config/auth metadata. */
export function transcriptText(raw: unknown, tool: "claude" | "codex"): string {
  const line = LogLine.safeParse(raw).data;
  if (!line) return "";
  if (tool === "claude") {
    if (!["user", "assistant"].includes(line.type) || !line.message) return "";
    const text = content(line.message.content);
    return text ? `${line.type === "user" ? "User / tool result" : "Claude Code"}\n${text}\n\n` : "";
  }
  // response_item is the full content. event_msg often repeats it, so leave those out.
  if (line.type !== "response_item") return "";
  const payload = Payload.safeParse(line.payload).data;
  if (!payload) return "";
  if (payload.type === "message" && ["user", "assistant"].includes(payload.role ?? "")) {
    const text = content(payload.content);
    return text ? `${payload.role === "user" ? "User" : "Codex"}\n${text}\n\n` : "";
  }
  if (payload.type === "function_call" || payload.type === "custom_tool_call") return `${payload.name ?? "Tool"}\n${payload.arguments ?? payload.input ?? ""}\n\n`;
  if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") return `Tool result\n${content(payload.output)}\n\n`;
  return "";
}

async function findLog(root: string, depth: number, tool: "claude" | "codex", session: string): Promise<string | undefined> {
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (entry.isSymbolicLink()) continue;
    const path = join(root, entry.name);
    if (entry.isFile() && formats[tool].sessionOf(path) === session) return path;
    if (entry.isDirectory() && depth > 1) {
      const found = await findLog(path, depth - 1, tool, session);
      if (found) return found;
    }
  }
}

export type CommandHandler = (message: DashboardMessage, send: (frame: TranscriptFrame | { type: "ack"; upTo: number }) => boolean, signal: AbortSignal) => void | Promise<void>;

/** Open readers exist only while a browser is subscribed to this connection. No transcript writes. */
export function remoteJobs({ store, jobs, roots = defaultRoots(), pollMs = 150 }: { store: Store; jobs: Pick<Jobs, "stop">; roots?: TailerRoots; pollMs?: number }): CommandHandler {
  const readers = new Map<string, AbortController>();
  return async (message, send, connection) => {
    if (message.type === "job.stop") {
      await jobs.stop(message.job);
      send({ type: "ack", upTo: message.seq });
      return;
    }
    if (message.type !== "transcript.open" && message.type !== "transcript.close") return;
    if (!message.stream) return;
    readers.get(message.stream)?.abort();
    readers.delete(message.stream);
    if (message.type === "transcript.close" || readers.size >= 16) return;
    const stream = message.stream;
    const control = new AbortController();
    readers.set(stream, control);
    const signal = AbortSignal.any([connection, control.signal]);
    const push = (text: string, done = false, error?: TranscriptFrame["error"]) => send({ type: "transcript.data", stream, job: message.job, text, done, ...(error ? { error } : {}) });
    try {
      let path: string | undefined;
      let tool: "claude" | "codex" | undefined;
      for (let i = 0; i < 100 && !signal.aborted; i++) {
        const job = store.getJob(message.job);
        tool = store.listWorkers().find(w => w.id === job?.worker)?.tool;
        if (job?.sessionId && /^[0-9a-f-]{36}$/i.test(job.sessionId) && tool && roots[tool]) path = await findLog(roots[tool]!, formats[tool].depth, tool, job.sessionId);
        if (path) break;
        if (!job) break;
        await sleep(pollMs, undefined, { signal });
      }
      if (!path || !tool) { if (!signal.aborted) push("", true, "unavailable"); return; }
      // A replaced leaf symlink cannot turn a known session path into an arbitrary file read.
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        let position = 0;
        let pending = Buffer.alloc(0);
        let total = 0;
        while (!signal.aborted) {
          const buffer = Buffer.alloc(64 * 1024);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
          if (bytesRead) {
            position += bytesRead;
            pending = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
            if (pending.length > 4 * 1024 * 1024) { push("", true, "too-large"); return; }
            let split: number;
            while ((split = pending.indexOf(10)) !== -1) {
              const line = pending.subarray(0, split).toString("utf8");
              pending = pending.subarray(split + 1);
              let raw: unknown;
              try { raw = JSON.parse(line); } catch { continue; }
              // Mask a whole entry before splitting network frames, including multi-line keys.
              const text = maskSecrets(transcriptText(raw, tool));
              total += text.length;
              if (total > 2 * 1024 * 1024) { push("", true, "too-large"); return; }
              for (let at = 0; at < text.length; at += 16_000) if (!push(text.slice(at, at + 16_000))) return;
            }
            continue;
          }
          // Stay attached while idle too, so a resumed session continues in the same viewer.
          await sleep(pollMs, undefined, { signal });
        }
      } finally { await file.close(); }
    } catch {
      if (!signal.aborted) push("", true, "unavailable");
    } finally {
      if (readers.get(stream) === control) readers.delete(stream);
    }
  };
}

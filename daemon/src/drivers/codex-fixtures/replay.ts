import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Plays a recorded app-server stdout back as `codex app-server`.
// Usage: node replay.ts <fixture.jsonl> <dir> app-server
// A fixture line is a server message as recorded, except a response is written as
// {"reply": <method>, "result" | "error"} and waits for the client's request for that method.
// {"exit": <code>} ends the process. "{{dir}}" in the fixture becomes <dir>.
// Every request the client sends is appended to <dir>/requests.jsonl, so a test can read what was sent.

type Line = { reply?: string; exit?: number; result?: unknown; error?: unknown };
type Request = { id: string | number; method: string };

const [fixture = "", dir = ""] = process.argv.slice(2);
const script = readFileSync(fixture, "utf8")
  .replaceAll("{{dir}}", JSON.stringify(dir).slice(1, -1))
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Line);

const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const requests: Request[] = [];
let cursor = 0;
let wake = () => {};

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line) as Partial<Request>;
    if (dir) appendFileSync(join(dir, "requests.jsonl"), `${line}\n`);
    if (message.id === undefined || message.method === undefined) return;
    if (!script.slice(cursor).some((l) => l.reply === message.method)) {
      write({ id: message.id, error: { code: -32601, message: `fixture has no reply for ${message.method}` } });
      return;
    }
    requests.push(message as Request);
    wake();
  })
  .on("close", () => process.exit(0));

async function take(method: string): Promise<Request> {
  for (;;) {
    const i = requests.findIndex((r) => r.method === method);
    if (i >= 0) return requests.splice(i, 1)[0]!;
    await new Promise<void>((resolve) => (wake = resolve));
  }
}

for (; cursor < script.length; cursor++) {
  const line = script[cursor]!;
  if (line.exit !== undefined) process.exit(line.exit);
  if (line.reply === undefined) {
    write(line);
    continue;
  }
  const { id } = await take(line.reply);
  write(line.error === undefined ? { id, result: line.result } : { id, error: line.error });
}

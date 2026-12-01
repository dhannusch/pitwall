import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentId, EventId, JobId, WorkerId, parseDaemonMessage, type Event } from "@pitwall/protocol";
import { openLinkDb } from "./db.ts";
import { Outbox, type Outgoing } from "./outbox.ts";

let home: string;
let db: DatabaseSync;
let outbox: Outbox;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
  db = openLinkDb(home);
  outbox = new Outbox(db);
});

afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const secret = `sk-ant-api03-${"x7Q".repeat(31)}`;
const job = JobId.parse("job-1");

const eventOf = (n: number, line = `Bash npm test #${n}`): Event => ({
  id: EventId.parse(`evt-${n}`),
  job,
  at: new Date("2026-11-30T19:00:00.000Z"),
  kind: "tool",
  line,
});
const event = (n: number, line?: string): Outgoing => ({ type: "event.append", event: eventOf(n, line) });

const sent = (after = 0) =>
  outbox.after(after, 100).map(({ seq, wire }) => {
    const parsed = parseDaemonMessage(JSON.parse(wire));
    if (!parsed.ok) throw new Error(`unparseable wire message ${wire}`);
    return { seq, message: parsed.message };
  });

describe("Outbox", () => {
  it("masks every string field before the message is stored", () => {
    outbox.enqueue({
      type: "job.upsert",
      job: {
        id: job,
        requestedBy: AgentId.parse("grok"),
        worker: WorkerId.parse("claude-max"),
        task: `use ${secret} to call the API`,
        dir: "/repo",
        state: "working",
      },
    });
    outbox.enqueue(event(1, `Bash curl -H "x-api-key: ${secret}"`));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    expect(sent().map(({ message }) => message)).toMatchObject([
      { type: "job.upsert", job: { task: "use [masked Anthropic key] to call the API" } },
      { type: "event.append", event: { line: 'Bash curl -H "x-api-key: [masked Anthropic key]"' } },
    ]);
    for (const file of readdirSync(home)) expect(readFileSync(join(home, file), "latin1")).not.toContain(secret);
  });

  it("hands out pending messages in order with their seq on the wire", () => {
    const seqs = [1, 2, 3].map((n) => outbox.enqueue(event(n)));
    outbox.ack(seqs[0]!);
    expect(sent()).toEqual([
      { seq: seqs[1], message: { type: "event.append", seq: seqs[1], event: eventOf(2) } },
      { seq: seqs[2], message: { type: "event.append", seq: seqs[2], event: eventOf(3) } },
    ]);
    expect(sent(seqs[1]).map(({ seq }) => seq)).toEqual([seqs[2]]);
  });

  it("keeps raising seqs after it drains and the database reopens", () => {
    const first = outbox.enqueue(event(1));
    const second = outbox.enqueue(event(2));
    outbox.ack(second);
    expect(sent()).toEqual([]);
    db.close();
    db = openLinkDb(home);
    outbox = new Outbox(db);
    const third = outbox.enqueue(event(3));
    expect([first, second, third]).toEqual([1, 2, 3]);
    expect(sent().map(({ seq }) => seq)).toEqual([3]);
  });

  it("keeps unacked messages across a reopen", () => {
    outbox.enqueue(event(1));
    outbox.enqueue(event(2));
    db.close();
    db = openLinkDb(home);
    outbox = new Outbox(db);
    expect(sent().map(({ seq }) => seq)).toEqual([1, 2]);
  });
});

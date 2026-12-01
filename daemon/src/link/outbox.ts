import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { DaemonMessage } from "@pitwall/protocol";
import { maskSecrets } from "./mask.ts";

type WithoutSeq<M> = M extends unknown ? Omit<M, "seq"> : never;

/** A daemon-to-dashboard message before the outbox gives it a seq. */
export type Outgoing = WithoutSeq<Exclude<DaemonMessage, { type: "ack" }>>;

export type Pending = { seq: number; wire: string };

const PendingRow = z.object({ seq: z.number(), wire: z.string() });
const SeqRow = z.object({ seq: z.number() });

const maskStrings = (_key: string, value: unknown) => (typeof value === "string" ? maskSecrets(value) : value);

/**
 * Messages the dashboard has not acknowledged yet, in the order they were enqueued.
 * Seqs come from AUTOINCREMENT, so they keep rising after the outbox drains or the daemon restarts.
 */
export class Outbox {
  readonly #insert;
  readonly #after;
  readonly #ack;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare("INSERT INTO link_outbox (body) VALUES (?) RETURNING seq");
    this.#after = db.prepare(
      "SELECT seq, json_set(body, '$.seq', seq) AS wire FROM link_outbox WHERE seq > ? ORDER BY seq LIMIT ?",
    );
    this.#ack = db.prepare("DELETE FROM link_outbox WHERE seq <= ?");
  }

  /** Masks every string field, stores the message, and returns its seq. */
  enqueue(message: Outgoing): number {
    return SeqRow.parse(this.#insert.get(JSON.stringify(message, maskStrings))).seq;
  }

  /** Up to `limit` messages after `seq`, each as the JSON text to send. */
  after(seq: number, limit: number): Pending[] {
    return this.#after.all(seq, limit).map((row) => PendingRow.parse(row));
  }

  ack(upTo: number): void {
    this.#ack.run(upTo);
  }
}

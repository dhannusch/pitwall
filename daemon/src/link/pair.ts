import { dashboardOrigin } from "./origin.ts";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { DaemonId } from "@pitwall/protocol";
import { openLinkDb, writeCredentials } from "./db.ts";

export type PairOptions = {
  home: string;
  dashboardUrl: string;
  /** Called once with the code the owner types on the dashboard's pairing page at `pairUrl`. */
  showCode: (code: string, pairUrl: string) => void;
  name?: string;
  pollMs?: number;
  /** A single-use invite from the dashboard's Pair page. It skips the public request limits. */
  invite?: string;
};

export class PairingFailed extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`pairing failed with ${status}: ${detail}`);
    this.status = status;
  }
}

const Started = z.object({ code: z.string(), claim: z.string() });
const Claimed = z.object({ daemonId: DaemonId, key: z.string() });

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Pairs this computer with the dashboard and saves the daemon key under `home`. */
export async function pair({ home, dashboardUrl, showCode, name = hostname(), pollMs = 2000, invite = process.env.PITWALL_PAIR_INVITE }: PairOptions): Promise<DaemonId> {
  const origin = dashboardOrigin(dashboardUrl);
  const start = await post(`${origin}/pair/start`, invite ? { name, invite } : { name });
  if (start.status !== 201) throw new PairingFailed(start.status, await start.text());
  const { code, claim } = Started.parse(await start.json());
  showCode(code, `${origin}/pair`);
  for (;;) {
    const res = await post(`${origin}/pair/claim`, { claim });
    if (res.status === 200) {
      const { daemonId, key } = Claimed.parse(await res.json());
      const db = openLinkDb(home);
      try {
        writeCredentials(db, { dashboardUrl: origin, daemonId, key });
      } finally {
        db.close();
      }
      return daemonId;
    }
    if (res.status !== 202) throw new PairingFailed(res.status, await res.text());
    await sleep(pollMs);
  }
}

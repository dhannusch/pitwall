import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import { DaemonId } from "@pitwall/protocol";
import { openLinkDb, writeCredentials } from "./db.ts";
import { pair } from "./pair.ts";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store } from "../store/store.ts";
import { backoffMs, NotPaired, startLink } from "./link.ts";

describe("backoffMs", () => {
  it("doubles its cap with each attempt up to 10 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((attempt) => backoffMs(attempt, () => 1))).toEqual([
      500, 1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
  });

  it("spreads retries anywhere below the cap", () => {
    expect(backoffMs(3, () => 0)).toBe(0);
    expect(backoffMs(3, () => 0.25)).toBe(1000);
  });
});

describe("link heartbeat", () => {
  async function connected(cleanup: (fn: () => void) => void) {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const dashboardUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = mkdtempSync(join(tmpdir(), "pitwall-heartbeat-"));
    const store = Store.open(join(home, "store.db"));
    const db = openLinkDb(home);
    writeCredentials(db, { dashboardUrl, daemonId: DaemonId.parse(crypto.randomUUID()), key: "test-key" });
    db.close();

    vi.useFakeTimers({ toFake: ["Date", "performance", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const sends = vi.spyOn(WebSocket.prototype, "send");
    const link = startLink({ store, home, dashboardUrl });
    cleanup(() => {
      link.close();
      for (const client of server.clients) client.terminate();
      server.close();
      vi.restoreAllMocks();
      vi.useRealTimers();
      store.close();
      rmSync(home, { recursive: true, force: true });
    });
    const accept = async () => {
      const [peer] = await once(server, "connection") as [WebSocket];
      peer.send(JSON.stringify({ type: "ack", upTo: 0 }));
      const [hello] = await once(peer, "message");
      expect(JSON.parse(hello.toString())).toMatchObject({ type: "hello", seq: 1 });
      // The hello was sent by the daemon. Keep both ends to control close ordering.
      const client = sends.mock.contexts.at(-1) as WebSocket;
      return { peer, client };
    };
    return { ...(await accept()), link, accept, server };
  }

  it("backs off across repeated ACKs followed by immediate closes", async ({ onTestFinished }) => {
    const { accept, peer, client } = await connected(onTestFinished);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    let connection = { peer, client };
    async function reconnectAfter(delay: number) {
      const closed = once(connection.client, "close");
      connection.peer.close();
      await closed;
      const start = performance.now();
      vi.advanceTimersToNextTimer();
      expect(performance.now() - start).toBe(delay);
      connection = await accept();
    }
    for (const delay of [250, 500, 1000, 2000]) await reconnectAfter(delay);

    const ping = once(connection.peer, "message");
    vi.advanceTimersByTime(10_000);
    expect((await ping)[0].toString()).toBe("ping");
    connection.peer.send("pong");
    await reconnectAfter(250);

    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(8000);
      const received = once(connection.client, "message");
      connection.peer.send(JSON.stringify({ type: "ack", upTo: 0 }));
      await received;
    }
    await reconnectAfter(250);
  });

  it("ignores a stale close after the replacement connects", async ({ onTestFinished }) => {
    const { client, link, accept } = await connected(onTestFinished);
    vi.spyOn(client, "terminate").mockImplementationOnce(() => {});
    const replacement = accept();
    vi.advanceTimersByTime(20_500);
    const { peer } = await replacement;
    const closed = once(client, "close");
    client.terminate();
    await closed;
    const received = once(peer, "message");
    const seq = link.enqueue({ type: "loadout.request", request: crypto.randomUUID() });
    expect(JSON.parse((await received)[0].toString())).toMatchObject({ seq });
  });

  it("cancels a pending reconnect on shutdown", async ({ onTestFinished }) => {
    const { peer, client, link } = await connected(onTestFinished);
    const closed = once(client, "close");
    peer.terminate();
    await closed;
    expect(vi.getTimerCount()).toBe(1);
    link.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces the socket on the first tick after both clocks jump despite a queued ACK", async ({ onTestFinished }) => {
    const { peer, client, link, server } = await connected(onTestFinished);
    const gap = 22 * 60_000;
    const now = performance.now.bind(performance);
    vi.setSystemTime(Date.now() + gap);
    vi.spyOn(performance, "now").mockImplementation(() => now() + gap);

    // Deliver the pre-suspend ACK before the watchdog gets its first turn.
    peer.send(JSON.stringify({ type: "ack", upTo: 1 }));
    await link.acked(1);
    const replacement = once(server, "connection");
    vi.advanceTimersByTime(1000);
    expect(client.readyState).not.toBe(WebSocket.OPEN);
    vi.advanceTimersByTime(500);
    const [next] = await replacement as [WebSocket];
    next.send(JSON.stringify({ type: "ack", upTo: 1 }));
    const received = once(next, "message");
    const seq = link.enqueue({ type: "loadout.request", request: crypto.randomUUID() });
    expect(JSON.parse((await received)[0].toString())).toMatchObject({ seq });
  });

  it("terminates an unresponsive socket and replays the unacked hello on a fresh one", async ({ onTestFinished }) => {
    const { peer, accept } = await connected(onTestFinished);
    const ping = once(peer, "message");
    vi.advanceTimersByTime(10_000);
    expect((await ping)[0].toString()).toBe("ping");
    const closed = once(peer, "close");
    const replacement = accept();
    vi.advanceTimersByTime(10_500);
    expect((await closed)[0]).toBe(1006);
    await replacement;
  });

  it("reconnects on the first watchdog tick after a wall clock jump", async ({ onTestFinished }) => {
    const { accept } = await connected(onTestFinished);
    const replacement = accept();
    vi.setSystemTime(Date.now() + 22 * 60_000);
    vi.advanceTimersByTime(1500);
    await replacement;
  });

  it("keeps the same connection through idle pongs and regular acknowledgments", async ({ onTestFinished }) => {
    const { peer, link } = await connected(onTestFinished);
    const ping = once(peer, "message");
    vi.advanceTimersByTime(10_000);
    expect((await ping)[0].toString()).toBe("ping");
    peer.send("pong");
    peer.send(JSON.stringify({ type: "ack", upTo: 1 }));
    await link.acked(1);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(8000);
      const received = once(peer, "message");
      const seq = link.enqueue({ type: "loadout.request", request: crypto.randomUUID() });
      expect(JSON.parse((await received)[0].toString())).toMatchObject({ seq });
      peer.send(JSON.stringify({ type: "ack", upTo: seq }));
      await link.acked(seq);
    }
  });
});

describe("startLink", () => {
  it.each(["network failure", "401 without Pitwall-Key"])("retries after a HEAD /link %s", async failure => {
    let checked = false;
    let retried = false;
    const server = createServer((request, response) => {
      if (request.method === "HEAD") {
        checked = true;
        if (failure === "network failure") return request.socket.destroy();
      } else if (checked && request.headers.upgrade === "websocket") {
        retried = true;
      }
      response.writeHead(401).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    const dashboardUrl = `http://127.0.0.1:${address.port}`;
    const home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
    const store = Store.open(join(home, "store.db"));
    const db = openLinkDb(home);
    writeCredentials(db, { dashboardUrl, daemonId: DaemonId.parse(crypto.randomUUID()), key: "test-key" });
    db.close();
    const onError = vi.fn();
    const link = startLink({ store, home, dashboardUrl, onError });
    try {
      await vi.waitFor(() => expect(retried).toBe(true), { timeout: 3000 });
      expect(onError).not.toHaveBeenCalled();
    } finally {
      link.close();
      server.close();
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects remote HTTP before pairing or loading saved credentials", async () => {
    const home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
    const store = Store.open(join(home, "store.db"));
    const dashboardUrl = "http://dashboard.example";
    try {
      await expect(pair({ home, dashboardUrl, showCode: () => {} })).rejects.toThrow(/HTTPS/);
      expect(() => startLink({ store, home, dashboardUrl })).toThrow(/HTTPS/);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses to start before this computer is paired", () => {
    const home = mkdtempSync(join(tmpdir(), "pitwall-link-"));
    const store = Store.open(join(home, "store.db"));
    try {
      expect(() => startLink({ store, home, dashboardUrl: "https://pitwall.example.workers.dev" })).toThrow(NotPaired);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("pair", () => {
  it("sends an owner invite only in the start request body", async () => {
    const seen: { path: string; body: unknown }[] = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      req.on("end", () => {
        seen.push({ path: req.url ?? "", body: JSON.parse(raw) as unknown });
        res.writeHead(req.url === "/pair/start" ? 201 : 410, { "content-type": "application/json" });
        res.end(JSON.stringify(req.url === "/pair/start" ? { code: "ABCD-EFGH", claim: "claim-secret" } : { error: "gone" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const home = mkdtempSync(join(tmpdir(), "pitwall-pair-"));
    try {
      const dashboardUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const invite = "i".repeat(32);
      await expect(pair({ home, dashboardUrl, name: "box", invite, showCode: () => {} })).rejects.toThrow(/410/);
      expect(seen[0]).toEqual({ path: "/pair/start", body: { name: "box", invite } });
      expect(seen[1]).toEqual({ path: "/pair/claim", body: { claim: "claim-secret" } });
      seen.length = 0;
      await expect(pair({ home, dashboardUrl, name: "box", invite: "", showCode: () => {} })).rejects.toThrow(/410/);
      expect(seen[0]).toEqual({ path: "/pair/start", body: { name: "box" } });
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const dashboardDir = fileURLToPath(new URL("..", import.meta.url));
const wranglerBin = fileURLToPath(new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url));

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export type Dev = { origin: string; stop(): Promise<void>; logs: string[] };

/** Runs `wrangler dev` for `config` on a free local port and waits until it answers. `entry` replaces the config's main module. */
export async function wranglerDev(config: string, persistTo: string, vars: Record<string, string> = {}, entry?: string): Promise<Dev> {
  const port = await freePort();
  const args = [wranglerBin, "dev", ...(entry === undefined ? [] : [entry]), "--config", config, "--ip", "127.0.0.1", "--port", String(port)];
  args.push("--inspector-port", String(await freePort()), "--persist-to", persistTo, "--show-interactive-dev-session=false");
  for (const [name, value] of Object.entries(vars)) args.push("--var", `${name}:${value}`);
  const child: ChildProcess = spawn(process.execPath, args, { cwd: dashboardDir, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const logs: string[] = [];
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => logs.push(chunk.toString()));
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited:\n${logs.join("")}`);
    const up = await fetch(`${origin}/health`).then((r) => r.status < 500, () => false);
    if (up) break;
    if (i > 600) throw new Error(`wrangler dev did not answer:\n${logs.join("")}`);
    await sleep(100);
  }
  return {
    origin,
    logs,
    async stop() {
      if (child.pid !== undefined && child.exitCode === null) process.kill(-child.pid, "SIGTERM");
      await new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once("exit", resolve)));
    },
  };
}

export type CutMode = "block" | "reset";
export type Proxy = { origin: string; cut(mode: CutMode): void; restore(): void; close(): void };

/**
 * A TCP proxy to `target` that can cut the network. A "block" cut is silent: bytes stop flowing
 * both ways and new connections hang, with no FIN or RST, the way a dropped Wi-Fi link looks, and
 * restoring resets the stuck connections as a real peer would once packets flow again. A "reset"
 * cut kills every connection at once and refuses new ones until restored.
 */
export async function startProxy(target: URL): Promise<Proxy> {
  let cut: CutMode | undefined;
  const stuck = new Set<Socket>();
  const live = new Set<[Socket, Socket]>();
  const server = createServer((client) => {
    client.on("error", () => {});
    if (cut === "reset") {
      client.resetAndDestroy();
      return;
    }
    if (cut === "block") {
      client.pause();
      stuck.add(client);
      return;
    }
    const upstream = connect(Number(target.port), target.hostname);
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    const pair: [Socket, Socket] = [client, upstream];
    live.add(pair);
    client.pipe(upstream);
    upstream.pipe(client);
    const forget = () => live.delete(pair);
    client.on("close", forget);
    upstream.on("close", forget);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    cut(mode) {
      cut = mode;
      for (const [client, upstream] of live) {
        if (mode === "reset") {
          client.resetAndDestroy();
          upstream.destroy();
          continue;
        }
        client.unpipe(upstream);
        upstream.unpipe(client);
        client.pause();
        upstream.pause();
        stuck.add(client).add(upstream);
      }
      live.clear();
    },
    restore() {
      cut = undefined;
      for (const socket of stuck) socket.destroy();
      stuck.clear();
    },
    close() {
      for (const [client, upstream] of live) client.destroy(), upstream.destroy();
      for (const socket of stuck) socket.destroy();
      server.close();
    },
  };
}

/** Signs in as the owner and returns the session cookie. */
export async function signIn(origin: string, adminKey: string): Promise<string> {
  const made = await fetch(`${origin}/api/sign-in-link`, { method: "POST", headers: { authorization: `Bearer ${adminKey}` } });
  const { url } = (await made.json()) as { url: string };
  // The page takes the secret from the fragment and posts it to /auth.
  const res = await fetch(`${origin}/auth`, { method: "POST", headers: { origin }, body: new URLSearchParams({ token: new URL(url).hash.slice(1) }), redirect: "manual" });
  const cookie = res.headers.getSetCookie()[0]?.split(";")[0];
  if (cookie === undefined) throw new Error(`sign-in failed with ${res.status}`);
  return cookie;
}

export async function approve(origin: string, cookie: string, code: string): Promise<void> {
  const res = await fetch(`${origin}/pair`, { method: "POST", headers: { origin, cookie }, body: new URLSearchParams({ code }) });
  if (res.status !== 200) throw new Error(`approving ${code} failed with ${res.status}`);
}

export function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

/** A signed-in owner, rather than the retired installation key, grants another browser access. */
export async function ownerLink(origin: string, cookie: string): Promise<{url:string}> {
  const result=await fetch(origin+'/api/access/link',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({request:crypto.randomUUID()})});
  if(!result.ok)throw new Error('Could not create owner review link');
  return await result.json() as {url:string};
}

/**
 * Writes a one-use sign-in link to a new private file and returns its path, so the link never
 * reaches a terminal or a log. The directory and file are readable only by this user.
 */
export function privateLinkFile(url: string): string {
  const umask = process.umask(0o077);
  try {
    const file = join(mkdtempSync(join(tmpdir(), "pitwall-sign-in-")), "sign-in-link.txt");
    writeFileSync(file, `${url}\n`, { mode: 0o600 });
    return file;
  } finally {
    process.umask(umask);
  }
}

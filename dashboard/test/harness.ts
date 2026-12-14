import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { createTestHarness, type TestHarness } from "wrangler";

export const ADMIN_KEY = "test-admin-key-0123456789abcdef";

export type Dashboard = { server: TestHarness; origin: string };

/** The real Worker and Durable Object in workerd, on a local port. */
export async function startDashboard(): Promise<Dashboard> {
  const server = createTestHarness({
    root: fileURLToPath(new URL("..", import.meta.url)),
    workers: [{ configPath: "./wrangler.jsonc", secrets: { PITWALL_ADMIN_KEY: ADMIN_KEY } }],
  });
  const { url } = await server.listen();
  return { server, origin: url.origin };
}

export const ownerStorage = (dashboard: Dashboard) =>
  dashboard.server.getWorker().getDurableObjectStorage("OWNER", { name: "owner" });

const sessions = new Map<string,string>();

/** Signs in the way a browser does and returns the session cookie. */
export async function signIn(origin: string): Promise<string> {
  const existing=sessions.get(origin);
  const made = existing
    ? await fetch(`${origin}/api/access/link`, {method:'POST',headers:{origin,cookie:existing,'content-type':'application/json'},body:JSON.stringify({request:crypto.randomUUID()})})
    : await fetch(`${origin}/api/sign-in-link`, { method: "POST", headers: { authorization: `Bearer ${ADMIN_KEY}` } });
  const { url } = (await made.json()) as { url: string };
  const res = await pressLink(url, { origin });
  const cookie = res.headers.getSetCookie()[0]?.split(";")[0];
  if (res.status !== 303 || cookie === undefined) throw new Error(`sign-in failed with ${res.status}`);
  if(!existing)sessions.set(origin,cookie);
  return cookie;
}

/** What the sign-in page does: take the secret from the fragment and POST it to /auth. */
export const pressLink = (url: string, headers: Record<string, string> = {}) => {
  const link = new URL(url);
  return fetch(`${link.origin}/auth`, { method: "POST", headers, body: new URLSearchParams({ token: link.hash.slice(1) }), redirect: "manual" });
};

export const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function startPairing(origin: string): Promise<{ code: string; claim: string }> {
  const res = await postJson(`${origin}/pair/start`, { name: "build-box" });
  if (res.status !== 201) throw new Error(`pair/start answered ${res.status}`);
  return (await res.json()) as { code: string; claim: string };
}

/** The owner types `code` on the pairing page. */
export const approve = (origin: string, cookie: string, code: string) =>
  fetch(`${origin}/pair`, { method: "POST", headers: { origin, cookie }, body: new URLSearchParams({ code }) });

export const claim = (origin: string, secret: string) => postJson(`${origin}/pair/claim`, { claim: secret });

/** The owner makes a single-use invite on the Pair page and returns it. */
export async function makeInvite(origin: string, cookie: string): Promise<string> {
  const page = await (await fetch(`${origin}/pair/invite`, { method: "POST", headers: { origin, cookie } })).text();
  const invite = /PITWALL_PAIR_INVITE=([A-Za-z0-9_-]+)/.exec(page)?.[1];
  if (invite === undefined) throw new Error("no pairing invite on the page");
  return invite;
}

/** Pairs through an owner invite, so a test file can pair many computers without the public limits. */
export async function pairDaemon(origin: string, cookie: string): Promise<{ daemonId: string; key: string }> {
  const res = await postJson(`${origin}/pair/start`, { name: "build-box", invite: await makeInvite(origin, cookie) });
  if (res.status !== 201) throw new Error(`pair/start answered ${res.status}`);
  const pairing = (await res.json()) as { code: string; claim: string };
  await approve(origin, cookie, pairing.code);
  return (await (await claim(origin, pairing.claim)).json()) as { daemonId: string; key: string };
}

/** The HTTP status of a WebSocket upgrade to /link: 101 when the dashboard accepts it. */
export function upgradeStatus(origin: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}/link`, {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

export type LinkSocket = { closed: Promise<number>; send(message: unknown): void; next(): Promise<unknown>; close(): Promise<void> };

/** A raw daemon WebSocket that hands out the frames it receives in order. */
export async function openLink(origin: string, key: string): Promise<LinkSocket> {
  const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/link`, { headers: { authorization: `Bearer ${key}` } });
  const closed = new Promise<number>(resolve => { ws.onclose = event => resolve(event.code); });
  const frames: unknown[] = [];
  const waiting: ((frame: unknown) => void)[] = [];
  ws.onmessage = ({ data }) => {
    const frame: unknown = JSON.parse(String(data));
    const take = waiting.shift();
    if (take) take(frame);
    else frames.push(frame);
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("the link WebSocket did not open"));
  });
  return {
    closed,
    send: (message) => ws.send(JSON.stringify(message)),
    next: () => (frames.length > 0 ? Promise.resolve(frames.shift()) : new Promise((resolve) => waiting.push(resolve))),
    async close() {
      ws.close();
      await closed;
    },
  };
}

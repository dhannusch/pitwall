import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { Job, PushEndpoint, Worker, type PushSubscription } from "@pitwall/protocol";
import { authorization, decode, encode, encrypt, generateSigningKey } from "../src/push/crypto.ts";
import { PushStore, type PushSql } from "../src/push/store.ts";
import { signIn, startDashboard, type Dashboard } from "./harness.ts";

const defaults = { completed: true, failed: true, login: true, usage: true };
const uaPublic = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const asPublic = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const subscription: PushSubscription = { endpoint: "https://web.push.apple.com/test", keys: { p256dh: uaPublic, auth: "BTBZMqHH6r4Tts7J_aSIgg" } };
const now = Date.now();
const job = (id: string, state: string) => Job.parse({ id, requestedBy: "test", worker: "codex", task: "Private task text", dir: "/private/repo", state });
const worker = (login: string, usedPercent: number, resetsAt = new Date(now + 3600_000).toISOString()) => Worker.parse({ id: "codex", tool: "codex", login, plan: "Pro", limits: [{ window: "5h", usedPercent, resetsAt }] });

function memory() {
  const db = new DatabaseSync(":memory:");
  const sql: PushSql = { exec<T extends Record<string, string | number | ArrayBuffer | null>>(query: string, ...bindings: (string | number | null)[]) {
    let rows: unknown[] = [];
    if (query.trim().startsWith("CREATE TABLE")) db.exec(query);
    else { const statement = db.prepare(query); if (statement.columns().length) rows = statement.all(...bindings); else statement.run(...bindings); }
    return { toArray: () => rows as T[] };
  } };
  return { db, store: new PushStore(sql), sql };
}

describe("Web Push protocol", () => {
  it("matches the complete RFC 8291 ciphertext vector", async () => {
    const sender = decode(asPublic);
    const privateKey = { kty: "EC", crv: "P-256", x: encode(sender.slice(1,33)), y: encode(sender.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", ext: true };
    const body = await encrypt("When I grow up, I want to be a watermelon", subscription, { publicKey: sender, privateKey, salt: decode("DGv6ra1nlYgDCS1FRnbzlw") });
    expect(encode(body)).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });
  it("signs a valid endpoint-bound VAPID JWT without exposing its private key", async () => {
    const key = await generateSigningKey();
    const header = await authorization(subscription.endpoint, key, "https://pitwall.example", now);
    const token = /t=([^,]+)/.exec(header)![1]!;
    const [h,p,s] = token.split(".");
    const claims = JSON.parse(new TextDecoder().decode(decode(p!)));
    expect(claims).toMatchObject({ aud: "https://web.push.apple.com", sub: "https://pitwall.example" });
    expect(claims.exp).toBe(Math.floor(now / 1000) + 3600);
    const publicKey = await crypto.subtle.importKey("raw", decode(key.publicKey).buffer, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, decode(s!).buffer, new TextEncoder().encode(h + "." + p))).toBe(true);
    expect(header).not.toContain(key.privateKey.d);
  });
  it("rejects arbitrary endpoints, embedded credentials and non-HTTPS delivery", () => {
    for (const endpoint of ["http://web.push.apple.com/a", "https://localhost/a", "https://evil.test/a", "https://127.0.0.1@web.push.apple.com/a", "https://web.push.apple.com:8443/a", "https://web.push.apple.com.evil.test/a"]) expect(PushEndpoint.safeParse(endpoint).success).toBe(false);
  });
});

describe("notification state and delivery", () => {
  it("queues all four transitions once and preserves state over restart", async () => {
    const { store, sql, db } = memory();
    try {
      store.job("computer", job("done", "working"), 1, "Studio Mac");
      store.job("computer", job("failed", "working"), 2, "Studio Mac");
      store.worker("computer", worker("ok", 79), 3, "Studio Mac", now);
      await store.register({ subscription, preferences: defaults }, "https://pitwall.example");
      store.job("computer", job("done", "completed"), 4, "Studio Mac");
      store.job("computer", job("failed", "failed"), 5, "Studio Mac");
      store.worker("computer", worker("expired", 81), 6, "Studio Mac", now);
      const restarted = new PushStore(sql);
      restarted.worker("computer", worker("expired", 81), 7, "Studio Mac", now);
      restarted.job("computer", job("done", "completed"), 8, "Studio Mac");
      const rows = db.prepare("SELECT data FROM push_deliveries").all().map(r => JSON.parse(String(r.data)));
      expect(rows.map(r => r.category).sort()).toEqual(["completed", "failed", "login", "usage"]);
      expect(JSON.stringify(rows)).not.toContain("Private task text");
      expect(JSON.stringify(rows)).not.toContain("/private/repo");
      expect(rows.find(r => r.category === "completed").notification.url).toContain("/job?daemon=computer&job=done");
      await restarted.register({ subscription, preferences: { ...defaults, usage: false } }, "https://pitwall.example");
      expect(db.prepare("SELECT count(*) AS n FROM push_deliveries").get()?.n).toBe(3);
      await restarted.remove(subscription.endpoint);
      expect(restarted.next()).toBeUndefined();
    } finally { db.close(); }
  });
  it("does not backfill history, alert at exactly 80%, invent Claude percentages, or repeat on reconnect", async () => {
    const { store, db } = memory();
    try {
      await store.register({ subscription, preferences: defaults }, "https://pitwall.example");
      store.job("computer", job("old", "completed"), 1, "Studio Mac");
      store.worker("computer", worker("expired", 99), 2, "Studio Mac", now);
      store.worker("computer", worker("expired", 99), 3, "Studio Mac", now);
      store.worker("computer", worker("ok", 80), 4, "Studio Mac", now);
      const claude = { ...worker("ok", 10), id: "claude", tool: "claude" };
      store.worker("computer", Worker.parse(JSON.parse(JSON.stringify(claude))), 5, "Studio Mac", now);
      store.worker("computer", Worker.parse({ ...claude, limits: [{ window: "5h", usedPercent: 99, resetsAt: new Date(now + 3600_000).toISOString() }] }), 6, "Studio Mac", now);
      expect(store.next()).toBeUndefined();
      store.worker("computer", worker("ok", 81), 7, "Studio Mac", now);
      expect(db.prepare("SELECT count(*) AS n FROM push_deliveries").get()?.n).toBe(1);
      store.worker("computer", worker("ok", 85, new Date(now - 1000).toISOString()), 8, "Studio Mac", now);
      expect(db.prepare("SELECT count(*) AS n FROM push_deliveries").get()?.n).toBe(1);
    } finally { db.close(); }
  });
  it("retries temporary delivery failures and removes expired subscriptions", async () => {
    const { store, db } = memory();
    try {
      await store.register({ subscription, preferences: defaults }, "https://pitwall.example");
      await store.test(subscription.endpoint);
      const time = Date.now();
      let sent: Request | undefined;
      await store.deliver(async request => { sent = request as Request; return new Response(null, { status: 503 }); }, time);
      expect(store.health().devices[0]).toMatchObject({ last_status: 503, stage: "rejected", error: null });
      expect(JSON.stringify(store.health())).not.toContain(subscription.endpoint);
      expect(JSON.stringify(store.health())).not.toContain(subscription.keys.auth);
      expect(sent?.headers.get("content-encoding")).toBe("aes128gcm");
      expect(sent?.headers.get("authorization")).toMatch(/^vapid /);
      expect(store.next()).toBeGreaterThan(time);
      await store.deliver(async () => new Response(null, { status: 201 }), time + 2000);
      expect(store.next()).toBeUndefined();
      await store.test(subscription.endpoint);
      await store.deliver(async () => new Response(null, { status: 410 }), time + 3000);
      expect(await store.status(subscription.endpoint)).toEqual({ enabled: false });
      expect(store.next()).toBeUndefined();
    } finally { db.close(); }
  });
});

let dashboard: Dashboard;
beforeAll(async () => { dashboard = await startDashboard(); });
afterAll(() => dashboard?.server.close());
it("serves install assets publicly but protects subscriptions and private notification settings", async () => {
  const { origin } = dashboard;
  expect((await fetch(origin + "/manifest.webmanifest")).status).toBe(200);
  const manifest = await (await fetch(origin + "/manifest.webmanifest")).json() as { display: string; icons: unknown[] };
  expect(manifest.display).toBe("standalone"); expect(manifest.icons).toHaveLength(2);
  expect((await fetch(origin + "/icons/180.png")).headers.get("content-type")).toBe("image/png");
  const sw = await (await fetch(origin + "/sw.js")).text();
  expect(sw).not.toContain("addEventListener('fetch'");
  expect(sw).not.toContain("caches.");
  expect((await fetch(origin + "/notifications")).status).toBe(401);
  expect((await fetch(origin + "/api/push/key")).status).toBe(401);
  expect((await fetch(origin + "/api/push/health")).status).toBe(401);
  const cookie = await signIn(origin);
  const key = await (await fetch(origin + "/api/push/key", { headers: { cookie } })).json() as { publicKey: string };
  expect(key.publicKey).toHaveLength(87);
  expect(Object.keys(key)).toEqual(["publicKey"]);
  const post = (path: string, body: unknown, from?: string) => fetch(origin + "/api/push/" + path, { method: "POST", headers: { cookie, "content-type": "application/json", ...(from ? { origin: from } : {}) }, body: JSON.stringify(body) });
  expect((await post("subscribe", { subscription, preferences: defaults })).status).toBe(403);
  expect((await post("subscribe", { subscription, preferences: defaults }, origin)).status).toBe(200);
  expect(await (await post("status", { endpoint: subscription.endpoint }, origin)).json()).toMatchObject({ enabled: true });
  expect((await post("unsubscribe", { endpoint: subscription.endpoint }, origin)).status).toBe(200);
  expect(await (await post("status", { endpoint: subscription.endpoint }, origin)).json()).toEqual({ enabled: false });
});


it("builds encrypted push requests in the actual Workers runtime without following redirects", async () => {
  const server = createTestHarness({ root: fileURLToPath(new URL("./fixtures", import.meta.url)), workers: [{ configPath: "./push-crypto.wrangler.jsonc" }] });
  try {
    const { url } = await server.listen();
    const response = await fetch(url);
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    expect(result).toMatchObject({ stage: "ok", authorization: true, redirect: "manual" });
  } finally { await server.close(); }
});

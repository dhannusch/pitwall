import { DatabaseSync } from "node:sqlite";
import {
  beforeEach,
  afterEach,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AccessStore, DAY, HARD, IDLE, LINK } from "../src/access/store.ts";
import { PushStore, type PushSql } from "../src/push/store.ts";
import { sha256Hex } from "../src/util.ts";
import {
  ADMIN_KEY,
  ownerStorage,
  signIn,
  startDashboard,
  type Dashboard,
} from "./harness.ts";

function memory() {
  const db = new DatabaseSync(":memory:");
  const sql: PushSql = {
    exec<T extends Record<string, string | number | ArrayBuffer | null>>(
      query: string,
      ...args: (string | number | null)[]
    ) {
      let rows: unknown[] = [];
      if (query.trim().startsWith("CREATE TABLE")) db.exec(query);
      else {
        const stmt = db.prepare(query);
        if (stmt.columns().length) rows = stmt.all(...args);
        else stmt.run(...args);
      }
      return { toArray: () => rows as T[] };
    },
  };
  db.exec(
    "CREATE TABLE sessions (id_hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);CREATE TABLE sign_in_links(token_hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL,used_at INTEGER);",
  );
  new PushStore(sql);
  const transaction = <T>(fn: () => T): T => {
    db.exec("BEGIN");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { db, sql, transaction };
}
const initial = "initial-installation-key-0123456789";
const epoch = Date.UTC(2026, 11, 5, 12);

describe("owner access state machine", () => {
  let m: ReturnType<typeof memory>, store: AccessStore;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(epoch);
    m = memory();
    store = new AccessStore(m.sql, m.transaction, await sha256Hex(initial));
  });
  afterEach(() => {
    m.db.close();
    vi.useRealTimers();
  });
  async function first() {
    const token = await store.bootstrap(initial);
    return (await store.redeem(token!, "Mac · Safari"))!;
  }
  async function another(owner: string, name = "iPhone · Home Screen app") {
    const req = await store.start(crypto.randomUUID(), name, null);
    await store.approve(owner, req!.code, false);
    const r = await store.claim(req!.claim, null);
    if (r.state !== "done" || !r.session) throw Error("no session");
    return r.session;
  }
  it("retires the installer key on the first sign-in and cancels all other bootstrap links", async () => {
    const a = await store.bootstrap(initial),
      b = await store.bootstrap(initial);
    expect(a).toBeTruthy();
    await store.redeem(a!, "Mac");
    expect(await store.bootstrap(initial)).toBeNull();
    expect(store.linkLive(await sha256Hex(b!))).toBe(false);
    store.revokeAll();
    expect(await store.bootstrap(initial)).toBeNull();
    const reloaded = new AccessStore(
      m.sql,
      m.transaction,
      await sha256Hex(initial),
    );
    expect(await reloaded.bootstrap(initial)).toBeNull();
  });
  it("expires displayed links after five minutes and makes GET checks non-consuming", async () => {
    const a = await store.bootstrap(initial),
      hash = await sha256Hex(a!);
    expect(store.linkLive(hash)).toBe(true);
    expect(store.linkLive(hash)).toBe(true);
    vi.setSystemTime(epoch + LINK);
    expect(await store.redeem(a!, "late")).toBeNull();
  });
  it("serializes simultaneous link redemption to exactly one session", async () => {
    const a = await store.bootstrap(initial);
    const results = await Promise.all([
      store.redeem(a!, "one"),
      store.redeem(a!, "two"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
  it("requires approval plus the private claim and supports safe lost-response retries", async () => {
    const owner = await first(),
      id = crypto.randomUUID(),
      r = await store.start(id, "iPhone", null);
    expect(await store.start(id, "iPhone", null)).toEqual(r);
    expect(await store.claim(r!.claim, null)).toEqual({ state: "waiting" });
    expect(await store.claim(r!.code, null)).toEqual({ state: "gone" });
    expect(await store.approve(owner, r!.code, false)).toBe(true);
    expect(await store.approve(owner, r!.code, false)).toBe(false);
    const result = await store.claim(r!.claim, null);
    expect(result.state).toBe("done");
    expect(await store.claim(r!.claim, null)).toEqual(result);
    expect(store.devices("")).toHaveLength(2);
  });
  it("keeps denial and expiration terminal", async () => {
    const owner = await first(),
      r = await store.start(crypto.randomUUID(), "phone", null);
    await store.approve(owner, r!.code, true);
    expect(await store.claim(r!.claim, null)).toEqual({ state: "gone" });
    expect(await store.approve(owner, r!.code, false)).toBe(false);
    const late = await store.start(crypto.randomUUID(), "phone", null);
    vi.setSystemTime(epoch + LINK);
    expect(await store.approve(owner, late!.code, false)).toBe(false);
  });
  it("staggeres same-day hard deadlines and never exceeds 180 days", async () => {
    const owner = await first();
    await another(owner);
    await another(owner, "Linux");
    const devices = store.devices("");
    expect(new Set(devices.map((d) => Math.floor(d.hardAt / DAY))).size).toBe(
      3,
    );
    expect(devices.every((d) => d.hardAt <= epoch + HARD)).toBe(true);
  });
  it("extends idle on use, never validation, and never beyond the hard deadline", async () => {
    const owner = await first(),
      hash = await sha256Hex(owner);
    vi.setSystemTime(epoch + 20 * DAY);
    expect(store.live(hash)?.expires_at).toBe(epoch + IDLE);
    expect(store.touch(hash)).toBe(epoch + 50 * DAY);
    m.sql.exec("UPDATE sessions SET absolute_at = ?", epoch + 25 * DAY);
    expect(store.touch(hash)).toBe(epoch + 25 * DAY);
    vi.setSystemTime(epoch + 25 * DAY);
    expect(store.touch(hash)).toBeNull();
  });
  it("renews before expiry only with a different live device and restarts the hard period", async () => {
    const owner = await first(),
      phone = await another(owner),
      ph = await sha256Hex(phone);
    vi.setSystemTime(epoch + 166 * DAY);
    m.sql.exec("UPDATE sessions SET expires_at = ?", epoch + 175 * DAY);
    const r = await store.start(crypto.randomUUID(), "iPhone", phone);
    expect(await store.review(phone, r!.code)).toBeNull();
    expect(await store.approve(phone, r!.code, false)).toBe(false);
    expect(await store.approve(owner, r!.code, false)).toBe(true);
    expect(await store.claim(r!.claim, owner)).toEqual({ state: "gone" });
    expect((await store.claim(r!.claim, phone)).state).toBe("done");
    expect(store.live(ph)?.absolute_at).toBe(epoch + 166 * DAY + HARD);
    expect((await store.claim(r!.claim, phone)).state).toBe("done");
    expect(store.live(ph)?.cycle).toBe(1);
  });
  it("requires the approver to remain signed in until claim", async () => {
    const owner = await first(),
      r = await store.start(crypto.randomUUID(), "phone", null);
    await store.approve(owner, r!.code, false);
    store.revoke(await sha256Hex(owner));
    expect(await store.claim(r!.claim, null)).toEqual({ state: "gone" });
  });
  it("warns two weeks before hard expiry and three days before idle expiry, once per cycle", async () => {
    const owner = await first(),
      hash = await sha256Hex(owner);
    m.sql.exec(
      "UPDATE sessions SET absolute_at = ?,expires_at = ?",
      epoch + 14 * DAY,
      epoch + 3 * DAY,
    );
    store.warnings();
    store.warnings();
    const notices = store.notices(hash);
    expect(notices.filter((n) => n.id.startsWith("hard:"))).toHaveLength(1);
    expect(notices.filter((n) => n.id.startsWith("idle:"))).toHaveLength(1);
    expect(store.next()).toBe(epoch + 3 * DAY);
    store.touch(hash);
    expect(store.notices(hash).some((n) => n.id.startsWith("idle:"))).toBe(
      false,
    );
  });
  it("does not describe a hard deadline as idle expiry or requeue idle warnings on active use", async () => {
    const owner = await first(),
      hash = await sha256Hex(owner);
    m.sql.exec("UPDATE sessions SET absolute_at = ?", epoch + 2 * DAY);
    store.touch(hash);
    store.warnings();
    store.touch(hash);
    store.warnings();
    expect(
      store.notices(hash).filter((n) => n.id.startsWith("idle:")),
    ).toHaveLength(0);
    expect(
      store.notices(hash).filter((n) => n.id.startsWith("hard:")),
    ).toHaveLength(1);
  });
  it("queues new-device notice for other devices without exposing a credential", async () => {
    const owner = await first(),
      phone = await another(owner);
    const notices = store.notices(await sha256Hex(owner));
    expect(notices.some((n) => n.title === "New device signed in")).toBe(true);
    const phoneHash = await sha256Hex(phone);
    expect(store.notices(phoneHash).some((n) => n.exclude === phoneHash)).toBe(
      false,
    );
    expect(JSON.stringify(notices)).not.toContain(phone);
  });
  it("consumes each new recovery key once, returns the same retry link and revokes everything", async () => {
    const owner = await first(),
      r = await store.start(crypto.randomUUID(), "phone", null),
      link = await store.makeLink(owner, crypto.randomUUID());
    expect(await store.recover(initial, crypto.randomUUID())).toBeNull();
    const key = "new-cloudflare-key-0123456789012345",
      id = crypto.randomUUID(),
      recovered = await store.recover(key, id);
    expect(store.live(await sha256Hex(owner))).toBeUndefined();
    expect(await store.claim(r!.claim, null)).toEqual({ state: "gone" });
    expect(store.linkLive(await sha256Hex(link!))).toBe(false);
    expect(await store.recover(key, id)).toBe(recovered);
    expect(await store.recover(key, crypto.randomUUID())).toBeNull();
    await store.redeem(recovered!, "recovered");
    expect(await store.recover(key, id)).toBeNull();
    expect(await store.bootstrap(initial)).toBeNull();
    expect(
      await store.recover(
        "another-new-cloudflare-key-0123456789",
        crypto.randomUUID(),
      ),
    ).toBeTruthy();
  });
  it("removes session-bound subscriptions and queued delivery on revocation and idle expiry", async () => {
    const owner = await first(),
      hash = await sha256Hex(owner);
    m.sql.exec(
      "INSERT INTO push_subscriptions (id,data,preferences) VALUES (?,?,?)",
      "push",
      "{}",
      "{}",
    );
    m.sql.exec("INSERT INTO access_push VALUES (?,?)", "push", hash);
    m.sql.exec(
      "INSERT INTO push_deliveries (id,subscription,data,next_at,expires_at) VALUES (?,?,?,?,?)",
      "delivery",
      "push",
      "{}",
      epoch,
      epoch + DAY,
    );
    vi.setSystemTime(epoch + IDLE);
    store.warnings();
    expect(
      store.one<{ n: number }>("SELECT count(*) n FROM push_subscriptions")!.n,
    ).toBe(0);
    expect(
      store.one<{ n: number }>("SELECT count(*) n FROM push_deliveries")!.n,
    ).toBe(0);
  });
  it("migrates old sessions without reopening installer access", async () => {
    const legacy = memory();
    legacy.sql.exec(
      "INSERT INTO sessions VALUES (?,?)",
      await sha256Hex("legacy"),
      epoch + 90 * DAY,
    );
    const migrated = new AccessStore(
      legacy.sql,
      legacy.transaction,
      await sha256Hex(initial),
    );
    expect(await migrated.bootstrap(initial)).toBeNull();
    expect(migrated.live(await sha256Hex("legacy"))?.expires_at).toBe(
      epoch + IDLE,
    );
    legacy.db.close();
  });
  it("limits public requests in durable storage", () => {
    for (let i = 0; i < 10; i++) expect(store.limit("ip", 10)).toBe(true);
    expect(store.limit("ip", 10)).toBe(false);
    vi.setSystemTime(epoch + 60001);
    expect(store.limit("ip", 10)).toBe(true);
  });
});

describe("owner access HTTP boundary", () => {
  let dashboard: Dashboard, origin: string, cookie: string;
  beforeAll(async () => {
    dashboard = await startDashboard();
    origin = dashboard.origin;
    cookie = await signIn(origin);
  });
  afterAll(() => dashboard?.server.close());
  const post = (path: string, body: unknown, auth = cookie, source = origin) =>
    fetch(origin + "/api/access/" + path, {
      method: "POST",
      headers: {
        origin: source,
        cookie: auth,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  it("uses the shell and rail for Devices, single cards for signed-out recovery", async () => {
    const html = await fetch(origin + "/devices", { headers: { cookie } }).then(
      (r) => r.text(),
    );
    expect(html).toContain('aria-label="Settings"');
    expect(html).toContain('class="rail"');
    expect(html).not.toContain("border-left:3px");
    const settings=await fetch(origin+'/settings',{headers:{cookie}}).then(r=>r.text());
    expect(settings).toContain('href="/devices"');
    expect(settings).toContain('href="/notifications"');
    expect(settings).toContain('id="theme"');
    expect((settings.match(/data-primary-nav/g)??[])).toHaveLength(3);
    const recover = await fetch(origin + "/recover").then((r) => r.text());
    expect(recover).toContain("Runtime variables and secrets");
    expect(recover).toContain("getRandomValues");
    expect(recover).toContain("Copy key");
    expect(recover).not.toContain('class="rail"');
  });
  it("disables bootstrap and refuses CSRF, malformed input and unauthenticated owner actions", async () => {
    expect(
      (
        await fetch(origin + "/api/sign-in-link", {
          method: "POST",
          headers: { authorization: "Bearer " + ADMIN_KEY },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          "link",
          { request: crypto.randomUUID() },
          cookie,
          "https://evil.example",
        )
      ).status,
    ).toBe(403);
    expect((await post("link", {})).status).toBe(400);
    expect(
      (await post("link", { request: crypto.randomUUID() }, "")).status,
    ).toBe(401);
    expect(
      (
        await post(
          "recover",
          { key: ADMIN_KEY, request: crypto.randomUUID() },
          "",
        )
      ).status,
    ).toBe(403);
  });
  it("signs in a Home Screen app only after approval and a private claim", async () => {
    const start = await post(
      "start",
      { request: "a".repeat(64), standalone: true },
      "",
    );
    expect(start.status).toBe(201);
    const data = (await start.json()) as { code: string; claim: string };
    expect(
      (
        (await post("claim", { claim: data.claim }, "").then((r) =>
          r.json(),
        )) as { state: string }
      ).state,
    ).toBe("waiting");
    expect((await post("approve", { code: data.code.replace("-", "") })).status).toBe(200);
    const done = await post("claim", { claim: data.claim }, "");
    expect(done.headers.get("set-cookie")).toContain("HttpOnly");
    const phone = done.headers.get("set-cookie")!.split(";")[0]!;
    const state = (await fetch(origin + "/api/access/state", {
      headers: { cookie: phone },
    }).then((r) => r.json())) as {
      devices: { current: boolean; name: string }[];
    };
    expect(state.devices.find((d) => d.current)?.name).toContain(
      "Home Screen app",
    );
  });
  it("shows last-device recovery warning only when appropriate and codes only in app context on expired screens", async () => {
    const out = await fetch(origin + "/sign-out", { headers: { cookie } }).then(
      (r) => r.text(),
    );
    expect(out).not.toContain("This is your last signed-in device");
    const expired = await fetch(origin + "/sign-in-expired").then((r) =>
      r.text(),
    );
    expect(expired).toContain("data-app-only hidden");
    expect(expired).toContain("display-mode: standalone");
  });
  it("finishes recovery on Devices with a clear success message", async () => {
    const request=crypto.randomUUID();
    const response=await post('link',{request});
    const link=await response.json() as {url:string};
    const storage=await ownerStorage(dashboard);
    await storage.exec("UPDATE access_links SET kind = 'recovery' WHERE request = ?",request);
    const signed=await fetch(link.url,{method:'POST',headers:{origin},redirect:'manual'});
    expect(signed.headers.get('location')).toBe('/devices?recovered=1');
    const fresh=signed.headers.getSetCookie()[0]!.split(';')[0]!;
    const html=await fetch(origin+'/devices?recovered=1',{headers:{cookie:fresh}}).then(r=>r.text());
    expect(html).toContain('Recovery complete');
    expect(html).toContain('re-enable notifications');
  });
  it("refreshes the cookie only for explicit use and guards hard expiry for data requests", async () => {
    const passive = await fetch(origin + "/api/access/state", {
      headers: { cookie },
    });
    expect(passive.headers.get("set-cookie")).toBeNull();
    expect((await post("touch", {})).headers.get("set-cookie")).toContain(
      "Max-Age=2592000",
    );
    const storage = await ownerStorage(dashboard);
    await storage.exec("UPDATE sessions SET absolute_at = ?", Date.now() - 1);
    expect(
      (await fetch(origin + "/api/state", { headers: { cookie } })).status,
    ).toBe(401);
  });
});

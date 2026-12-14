import { existsSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { takeLinkSecret } from "../src/ui/access/index.ts";
import { ADMIN_KEY, ownerStorage, pressLink, startDashboard, type Dashboard } from "./harness.ts";

let dashboard: Dashboard;
let origin: string;
let cookie: string;
let firstUrl: string;

beforeAll(async () => {
  dashboard = await startDashboard();
  origin = dashboard.origin;
  const made = await fetch(`${origin}/api/sign-in-link`, { method: "POST", headers: { authorization: `Bearer ${ADMIN_KEY}` } });
  firstUrl = ((await made.json()) as { url: string }).url;
  const signed = await pressLink(firstUrl, { origin });
  cookie = signed.headers.getSetCookie()[0]!.split(";")[0]!;
});

afterAll(() => dashboard?.server.close());

const ownerLink = async () => {
  const made = await fetch(`${origin}/api/access/link`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ request: crypto.randomUUID() }),
  });
  return (await made.json()) as { url: string; qr: string };
};

/** Runs the sign-in page's first script against a stand-in for the browser. */
function openPage(href: string) {
  const location = new URL(href);
  const fields: Record<string, { value?: string; hidden?: boolean }> = {
    "link-token": { value: "" }, "sign-in-ready": { hidden: true }, "no-link": { hidden: false },
  };
  let parsed = false;
  const windowEvents = new Map<string, () => void>();
  const documentEvents = new Map<string, () => void>();
  const replaceState = vi.fn((_state: unknown, _title: string, path: string) => {
    const next = new URL(path, location);
    location.hash = next.hash;
    location.pathname = next.pathname;
  });
  const document = {
    // The script runs in <head>, before the form exists.
    getElementById: (id: string) => (parsed ? fields[id] : null),
    addEventListener: (name: string, handler: () => void) => documentEvents.set(name, handler),
  };
  runInNewContext(takeLinkSecret, {
    location, history: { replaceState }, document,
    addEventListener: (name: string, handler: () => void) => windowEvents.set(name, handler),
  });
  const ready = () => { parsed = true; documentEvents.get("DOMContentLoaded")?.(); };
  /** The browser follows a new link in the same tab: only the fragment changes. */
  const follow = (hash: string) => { location.hash = hash; windowEvents.get("hashchange")?.(); };
  return { location, replaceState, fields, ready, follow };
}

describe("sign-in links", () => {
  it("carry the secret only in the fragment", async () => {
    for (const url of [firstUrl, (await ownerLink()).url]) {
      const link = new URL(url);
      expect(link.origin).toBe(origin);
      expect(link.pathname).toBe("/auth");
      expect(link.search).toBe("");
      expect(link.hash).toMatch(/^#[A-Za-z0-9_-]{20,}$/);
    }
  });

  it("serve one page that posts the secret to /auth", async () => {
    const page = await fetch(`${origin}/auth`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("strict-origin");
    const html = await page.text();
    expect(html).toContain('<section id="sign-in-ready" hidden>');
    expect(html).toContain('<form method="post" action="/auth" id="sign-in-form">');
    expect(html).toContain('<input type="hidden" name="token" id="link-token">');
    expect(html).toContain("history.replaceState");
    expect(html).toContain("addEventListener('hashchange'");
  });

  it("removes the secret from the address and history before the page is parsed", () => {
    // Covers every character a link secret may use.
    const secret = "Az09_-".repeat(6);
    const { location, replaceState, fields, ready } = openPage(`${origin}/auth#${secret}`);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/auth");
    expect(location.href).toBe(`${origin}/auth`);
    expect(fields["link-token"]!.value).toBe("");
    ready();
    expect(fields["link-token"]!.value).toBe(secret);
    expect(fields["sign-in-ready"]!.hidden).toBe(false);
    expect(fields["no-link"]!.hidden).toBe(true);
  });

  it("asks for the full link when the fragment is missing or malformed", () => {
    for (const href of [`${origin}/auth`, `${origin}/auth#short`, `${origin}/auth#${"a".repeat(30)}%20`]) {
      const { replaceState, fields, ready } = openPage(href);
      ready();
      expect(replaceState).toHaveBeenCalledWith(null, "", "/auth");
      expect(fields["link-token"]!.value).toBe("");
      expect(fields["sign-in-ready"]!.hidden).toBe(true);
      expect(fields["no-link"]!.hidden).toBe(false);
    }
  });

  it("takes a new link opened in the same tab and drops the earlier one", () => {
    const first = "f".repeat(32);
    const second = "s".repeat(32);
    const { location, replaceState, fields, ready, follow } = openPage(`${origin}/auth#${first}`);
    ready();
    follow(`#${second}`);
    expect(replaceState).toHaveBeenCalledTimes(2);
    expect(location.href).toBe(`${origin}/auth`);
    expect(fields["link-token"]!.value).toBe(second);
    expect(fields["sign-in-ready"]!.hidden).toBe(false);
    follow("#not-a-link");
    expect(location.href).toBe(`${origin}/auth`);
    expect(fields["link-token"]!.value).toBe("");
    expect(fields["sign-in-ready"]!.hidden).toBe(true);
    expect(fields["no-link"]!.hidden).toBe(false);
  });

  it("runs the fragment script before every other script on the page", async () => {
    const html = await (await fetch(`${origin}/auth`)).text();
    const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts[0]).toBe(takeLinkSecret);
    expect(html.indexOf("<script")).toBeLessThan(html.indexOf("</head>"));
    expect(html.indexOf("<script")).toBeLessThan(html.indexOf("<link"));
  });

  it("sign in end to end with a same-origin POST, once", async () => {
    const { url } = await ownerLink();
    const { fields, ready } = openPage(url);
    ready();
    const token = fields["link-token"]!.value!;
    expect(token).toBe(new URL(url).hash.slice(1));
    const press = (headers: Record<string, string>) =>
      fetch(`${origin}/auth`, { method: "POST", headers, body: new URLSearchParams({ token }), redirect: "manual" });

    expect((await press({})).status).toBe(403);
    expect((await press({ origin: "https://evil.example" })).status).toBe(403);
    const signed = await press({ origin });
    expect(signed.status).toBe(303);
    expect(signed.headers.get("cache-control")).toBe("no-store");
    expect(signed.headers.get("location")).toBe("/");
    const session = signed.headers.getSetCookie()[0]!.split(";")[0]!;
    expect((await fetch(`${origin}/api/state`, { headers: { cookie: session } })).status).toBe(200);
    expect((await press({ origin })).status).toBe(410);
  });

  it("refuse a missing, malformed or expired secret", async () => {
    const post = (body: URLSearchParams) => fetch(`${origin}/auth`, { method: "POST", headers: { origin }, body, redirect: "manual" });
    expect((await post(new URLSearchParams())).status).toBe(410);
    expect((await post(new URLSearchParams({ token: "not a token" }))).status).toBe(410);
    expect((await post(new URLSearchParams({ token: "x".repeat(2000) }))).status).toBe(410);

    const { url } = await ownerLink();
    const storage = await ownerStorage(dashboard);
    await storage.exec("UPDATE sign_in_links SET expires_at = ? WHERE used_at IS NULL", Date.now() - 1);
    const refused = await pressLink(url, { origin });
    expect(refused.status).toBe(410);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    // The expired page keeps the fragment script and the form, so a fresh link still works in this tab.
    const html = await refused.text();
    expect(html).toContain("This sign-in has expired.");
    expect(html).toContain(`>${takeLinkSecret}</script>`);
    expect(html).toContain('<form method="post" action="/auth" id="sign-in-form">');
  });

  it("answer old path links with a request for a new link and never spend them", async () => {
    const { url } = await ownerLink();
    const token = new URL(url).hash.slice(1);
    for (const method of ["GET", "POST"]) {
      const old = await fetch(`${origin}/auth/${token}`, { method, headers: { origin }, redirect: "manual" });
      expect(old.status).toBe(410);
      expect(old.headers.get("cache-control")).toBe("no-store");
      expect(await old.text()).toContain("Request a new sign-in link.");
    }
    expect((await pressLink(url, { origin })).status).toBe(303);
  });

  it("never print a link secret", async () => {
    const { url } = await ownerLink();
    const token = new URL(url).hash.slice(1);
    await pressLink(url, { origin });
    await pressLink(url, { origin });
    await fetch(`${origin}/auth/${token}`, { method: "POST", headers: { origin } });
    // The runtime's own log of everything the Worker printed in this file.
    const printed = JSON.stringify(dashboard.server.getLogs());
    expect(printed).not.toContain(token);
    expect(printed).not.toContain(new URL(firstUrl).hash.slice(1));
  });
});

// A real browser, when this machine has Playwright's Chromium. CI may not install it.
const chromiumPath = (() => { try { return chromium.executablePath(); } catch { return ""; } })();
describe.skipIf(!existsSync(chromiumPath))("sign-in links in a browser", () => {
  it("sign in from a second link opened in the same tab", async () => {
    // Earlier tests used this session's allowance of five links a minute.
    await (await ownerStorage(dashboard)).exec("DELETE FROM access_limits WHERE id LIKE 'links:%'");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on("request", (r) => requests.push(`${r.method()} ${r.url()}`));
      const first = (await ownerLink()).url;
      await page.goto(first);
      expect(page.url()).toBe(`${origin}/auth`);
      expect(await page.isVisible("#sign-in-form button")).toBe(true);

      // The first link is spent elsewhere. A fresh link opened in this tab only changes the fragment.
      expect((await pressLink(first, { origin })).status).toBe(303);
      const second = (await ownerLink()).url;
      await page.goto(second);
      await page.waitForFunction("location.hash === ''");
      expect(page.url()).toBe(`${origin}/auth`);
      expect(await page.inputValue("#link-token")).toBe(new URL(second).hash.slice(1));
      expect(await page.isVisible("#sign-in-form button")).toBe(true);

      await page.click("#sign-in-form button");
      await page.waitForURL(`${origin}/`);
      expect(await page.title()).toContain("Job monitor");
      for (const url of [first, second]) {
        const secret = new URL(url).hash.slice(1);
        expect(requests.some((r) => r.includes(secret))).toBe(false);
      }
    } finally {
      await browser.close();
    }
  });

  it("sign in from a fresh link opened in the same tab as an expired one", async () => {
    await (await ownerStorage(dashboard)).exec("DELETE FROM access_limits WHERE id LIKE 'links:%'");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on("request", (r) => requests.push(`${r.method()} ${r.url()}`));
      const spent = (await ownerLink()).url;
      expect((await pressLink(spent, { origin })).status).toBe(303);

      // Pressing Sign in on a spent link lands on the expired page, still at /auth.
      await page.goto(spent);
      await page.click("#sign-in-form button");
      await page.waitForSelector("text=This sign-in has expired.");
      expect(page.url()).toBe(`${origin}/auth`);
      expect(await page.isVisible("#sign-in-form button")).toBe(false);

      // A fresh link in the same tab only changes the fragment.
      const fresh = (await ownerLink()).url;
      await page.goto(fresh);
      await page.waitForFunction("location.hash === ''");
      expect(page.url()).toBe(`${origin}/auth`);
      expect(await page.inputValue("#link-token")).toBe(new URL(fresh).hash.slice(1));
      expect(await page.isVisible("#sign-in-form button")).toBe(true);
      expect(await page.isVisible("text=This sign-in has expired.")).toBe(false);

      await page.click("#sign-in-form button");
      await page.waitForURL(`${origin}/`);
      expect(await page.title()).toContain("Job monitor");
      for (const url of [spent, fresh]) {
        const secret = new URL(url).hash.slice(1);
        expect(requests.some((r) => r.includes(secret))).toBe(false);
      }
    } finally {
      await browser.close();
    }
  });
});

import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { connectReturn } from "../src/access/connect-return.ts";
import { pairDaemon, signIn, startDashboard, type Dashboard } from "./harness.ts";

let dashboard: Dashboard;
let origin: string;

beforeAll(async () => {
  dashboard = await startDashboard();
  origin = dashboard.origin;
});
afterAll(() => dashboard?.server.close());

function access(action: string, body: unknown, cookie?: string) {
  return fetch(origin + "/api/access/" + action, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

function approvalDestination(html: string): string {
  const expression = /if\(result.state==='done'\)\{active=false;location.href=(.*?);return\}/s.exec(html)?.[1];
  if (!expression) throw new Error("Missing post-approval navigation");
  return expression;
}

function navigateAfterApproval(html: string): unknown {
  return runInNewContext(approvalDestination(html), { URL, location: { origin } });
}

const deviceUrl = (target: string) => "/device-sign-in?return=" + encodeURIComponent(target);

it("resumes the original OAuth request after a device approves sign-in", async () => {
  const ownerCookie = await signIn(origin);
  await pairDaemon(origin, ownerCookie);
  const callback = "https://client.example/callback";
  const registration = await fetch(origin + "/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test connector", redirect_uris: [callback] }),
  });
  expect(registration.status).toBe(201);
  const { client_id } = z.object({ client_id: z.string() }).parse(await registration.json());
  const target = "/oauth/authorize?" + new URLSearchParams({
    client_id,
    redirect_uri: callback,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: "a".repeat(43),
    resource: origin + "/mcp",
    state: "client state + % & </script>",
  });

  const signedOut = await fetch(origin + target);
  expect(signedOut.status).toBe(401);
  const html = await signedOut.text();
  const href = /href="([^"]+)">Sign in with a device<\/a>/.exec(html)?.[1];
  expect(href).toBe(deviceUrl(target));
  expect(html).toContain("Pitwall sign-in link");
  const page = await fetch(origin + href);
  expect(page.status).toBe(200);
  const devicePage = await page.text();
  expect(navigateAfterApproval(devicePage)).toBe(target);

  const started = await access("start", { request: "a".repeat(64), standalone: false, renew: false });
  expect(started.status).toBe(201);
  const { code, claim } = z.object({ code: z.string(), claim: z.string() }).parse(await started.json());
  expect(await (await access("claim", { claim })).json()).toEqual({ state: "waiting" });
  expect((await access("approve", { code, deny: false }, ownerCookie)).status).toBe(200);
  const claimed = await access("claim", { claim });
  expect(await claimed.json()).toMatchObject({ state: "done" });
  const cookie = claimed.headers.getSetCookie()[0]?.split(";")[0];
  expect(cookie).toBeTruthy();
  const consent = await fetch(origin + navigateAfterApproval(devicePage), { headers: { cookie: cookie ?? "" } });
  expect(consent.status).toBe(200);
  const consentPage = await consent.text();
  expect(consentPage).toContain("<h1>Connect Test connector</h1>");
  expect(consentPage).toContain('name="consent"');
  expect(consentPage).toContain('name="decision" value="allow"');
});

it.each([
  ["absolute URL", "https://evil.example/"],
  ["absolute same-origin URL", () => origin + "/oauth/authorize"],
  ["network path", "//evil.example"],
  ["backslash after slash", "/\\evil.example"],
  ["scheme", "javascript:alert(1)"],
  ["other path", "/connectors"],
  ["encoded network path", "%2F%2Fevil.example"],
  ["encoded slash in pathname", "/oauth%2Fauthorize"],
  ["normalized path", "/elsewhere/../oauth/authorize"],
  ["embedded backslash", "/oauth/authorize?state=a\\b"],
  ["control character", "/oauth/authorize?state=a\u0000b"],
  ["tab in pathname", "/oauth/author\tize"],
  ["oversized path", "/oauth/authorize?state=" + "x".repeat(17_000)],
])("rejects a return target with %s on the server and in the browser", async (_label, input) => {
  const target = typeof input === "function" ? input() : input;
  const response = await fetch(origin + deviceUrl(target));
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(approvalDestination(html)).toBe('"/notifications"');

  const validTarget = "/oauth/authorize?state=valid";
  const validPage = await (await fetch(origin + deviceUrl(validTarget))).text();
  const browserCheck = approvalDestination(validPage).replace(JSON.stringify(validTarget), () => JSON.stringify(target));
  expect(runInNewContext(browserCheck, { URL, location: { origin } })).toBe("/notifications");
  expect(connectReturn(target, origin)).toBeNull();
});

it("escapes script markup in the return query and preserves existing destinations", async () => {
  const target = "/oauth/authorize?state=</script><script>";
  const page = await (await fetch(origin + deviceUrl(target))).text();
  expect(approvalDestination(page)).toContain("\\u003c/script>");
  expect(navigateAfterApproval(page)).toBe(target);
  expect(navigateAfterApproval(await (await fetch(origin + "/device-sign-in")).text())).toBe("/notifications");

  const cookie = await signIn(origin);
  const renew = await fetch(origin + "/renew?return=" + encodeURIComponent(target), { headers: { cookie } });
  expect(renew.status).toBe(200);
  expect(navigateAfterApproval(await renew.text())).toBe("/devices");
});

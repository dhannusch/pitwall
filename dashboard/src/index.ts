import { z } from "zod";
import { PushLookup, PushRegistration } from "@pitwall/protocol";
import { notificationPage, pwaAsset } from "./ui/pwa/index.ts";
import { fontAsset } from "./ui/material/shell.ts";
import { Owner, type Approval, type Env } from "./owner.ts";
import { expiredLinkPage, messagePage, pairPage, signInPage, signedOutPage } from "./pages.ts";
import { bearer, json, safeEqual } from "./util.ts";
import { jobResponse } from "./ui/job/index.ts";
import { floorResponse } from "./ui/floor/index.ts";
import { loadoutPage } from "./ui/loadout/index.ts";

export { Owner };

const PairStart = z.object({ name: z.string().trim().min(1).transform((name) => name.slice(0, 60)) });
const PairClaim = z.object({ claim: z.string().min(1).max(100) });

const approvalNotice: Record<Extract<Approval, { ok: false }>["reason"], string> = {
  unknown: "No computer is waiting with that code. Check it and try again.",
  expired: "That code has expired. Start pairing again on the computer.",
  used: "That code was already used.",
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.PITWALL_ADMIN_KEY || env.PITWALL_ADMIN_KEY.length < 24) {
      return messagePage(
        "Pitwall isn't set up yet",
        "The PITWALL_ADMIN_KEY secret is missing or shorter than 24 characters. Ask your agent to finish the install.",
        503,
      );
    }
    return route(request, env, env.PITWALL_ADMIN_KEY);
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, adminKey: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const owner = env.OWNER.getByName("owner");

  if (path === "/health") return json({ ok: true });

  if (method === "GET") {
    const asset = pwaAsset(path) ?? fontAsset(path);
    if (asset) return asset;
  }

  // The daemon: pairing, then one WebSocket authenticated by its key.
  if (path === "/link") {
    if (request.headers.get("upgrade") !== "websocket") return json({ error: "Expected a WebSocket upgrade." }, 426);
    if (bearer(request) === null) return json({ error: "Send the daemon key as Authorization: Bearer <key>." }, 401);
    return owner.fetch(request);
  }
  if (path === "/pair/start" && method === "POST") {
    const body = PairStart.safeParse(await request.json().catch(() => null));
    if (!body.success) return json({ error: "Send {name}, the name of this computer." }, 400);
    const pairing = await owner.startPairing(body.data.name);
    if (pairing === null) return json({ error: "Too many computers are waiting to pair. Try again in 10 minutes." }, 429);
    return json(pairing, 201);
  }
  if (path === "/pair/claim" && method === "POST") {
    const body = PairClaim.safeParse(await request.json().catch(() => null));
    if (!body.success) return json({ error: "Send {claim}." }, 400);
    const claim = await owner.claimPairing(body.data.claim);
    switch (claim.status) {
      case "waiting":
        return json({ status: "waiting" }, 202);
      case "paired":
        return json({ daemonId: claim.daemonId, key: claim.key });
      case "gone":
        return json({ error: "This pairing expired or was already used. Start pairing again." }, 410);
    }
  }

  // The installing agent makes sign-in links with the admin key.
  if (path === "/api/sign-in-link" && method === "POST") {
    const key = bearer(request);
    if (key === null || !safeEqual(key, adminKey)) return json({ error: "Send the admin key as Authorization: Bearer <key>." }, 401);
    const token = await owner.createSignInLink();
    return json({ url: `${url.origin}/auth/${token}`, expiresInMinutes: 30 });
  }

  // Sign-in: GET shows a button, and only the POST spends the link.
  const link = path.match(/^\/auth\/([A-Za-z0-9_-]{20,})$/);
  if (link?.[1] !== undefined && method === "GET") {
    return (await owner.signInLinkLive(link[1])) ? signInPage() : expiredLinkPage();
  }
  if (link?.[1] !== undefined && method === "POST") {
    if (!sameOrigin(request)) return messagePage("This request didn't come from Pitwall", "Open your sign-in link again and press Sign in.", 403);
    const session = await owner.redeemSignInLink(link[1]);
    if (session === null) return expiredLinkPage();
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": sessionCookie(url, session), "cache-control": "no-store" } });
  }
  if (path === "/auth/sign-out" && method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
    const session = readSession(request, url);
    if (session !== null) await owner.endSession(session);
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": clearCookie(url) } });
  }

  // Everything below is the owner's.
  const session = readSession(request, url);
  const signedIn = session !== null && (await owner.sessionValid(session));

  if (path === "/api/state" && method === "GET") {
    return signedIn ? json(await owner.state()) : json({ error: "Sign in first." }, 401);
  }
  if ((path === "/" || path === "/api/floor") && method === "GET") {
    if (!signedIn) return path === "/" ? signedOutPage() : json({ error: "Sign in first." }, 401);
    return floorResponse(await owner.floorState(), path === "/api/floor");
  }
  if (["/job", "/api/job/view", "/api/job/stop", "/api/job/transcript"].includes(path)) {
    if (!signedIn || session === null) return path === "/job" ? signedOutPage() : json({ error: "Sign in first." }, 401);
    const daemon = url.searchParams.get("daemon");
    const job = url.searchParams.get("job");
    if (!daemon || !job) return json({ error: "Pass daemon and job." }, 400);
    if (path === "/api/job/stop" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
      const result = await owner.stopJob(daemon, job);
      return json(result.error ? { error: result.error } : { ok: true }, result.status);
    }
    if (path === "/api/job/transcript" && method === "GET") {
      if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
      return owner.fetch(request);
    }
    if ((path === "/job" || path === "/api/job/view") && method === "GET") {
      const view = await owner.jobView(daemon, job);
      if (!view) return messagePage("Job not found", "This computer has no job with that id.", 404);
      return jobResponse(view, path !== "/job");
    }
    return json({ error: "Method not allowed" }, 405);
  }
  if (path === "/notifications" && method === "GET") return signedIn ? notificationPage() : signedOutPage();
  if (path === "/loadout" && method === "GET") return signedIn ? loadoutPage() : signedOutPage();
  if (path.startsWith("/api/push/")) {
    if (!signedIn) return json({ error: "Sign in first." }, 401);
    if (path === "/api/push/health" && method === "GET") return json(await owner.pushHealth());
    if (path === "/api/push/key" && method === "GET") return json(await owner.pushKey(url.origin));
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
    if (Number(request.headers.get("content-length")) > 8192) return json({ error: "Request too large" }, 413);
    const raw: unknown = await request.json().catch(() => undefined);
    if (path === "/api/push/subscribe") {
      const parsed = PushRegistration.safeParse(raw);
      if (!parsed.success) return json({ error: "Send a valid browser notification subscription and preferences." }, 400);
      try { await owner.pushRegister(parsed.data, url.origin); } catch { return json({ error: "Could not save this device. Its subscription may have expired or the device limit was reached." }, 400); }
      return json({ ok: true });
    }
    const parsed = PushLookup.safeParse(raw);
    if (!parsed.success) return json({ error: "Send a browser notification endpoint." }, 400);
    if (path === "/api/push/status") return json(await owner.pushStatus(parsed.data.endpoint));
    if (path === "/api/push/unsubscribe") { await owner.pushRemove(parsed.data.endpoint); return json({ ok: true }); }
    if (path === "/api/push/test") return await owner.pushTest(parsed.data.endpoint) ? json({ ok: true }, 202) : json({ error: "Enable notifications on this device first." }, 404);
    return json({ error: "Not found" }, 404);
  }
  if (path === "/api/events" && method === "GET") {
    if (!signedIn) return json({ error: "Sign in first." }, 401);
    const daemon = url.searchParams.get("daemon");
    const job = url.searchParams.get("job");
    if (!daemon || !job) return json({ error: "Pass daemon and job." }, 400);
    return json(await owner.events(daemon, job));
  }
  if (path === "/pair" && method === "GET") return signedIn ? pairPage() : signedOutPage();
  if (path === "/pair" && method === "POST") {
    if (!signedIn) return signedOutPage();
    if (!sameOrigin(request)) return messagePage("This request didn't come from Pitwall", "Type the code again.", 403);
    const code = String((await request.formData().catch(() => null))?.get("code") ?? "");
    const approval = await owner.approvePairing(code);
    return approval.ok
      ? pairPage(`Paired ${approval.name}. It connects within a few seconds.`)
      : pairPage(approvalNotice[approval.reason], 400);
  }
  return messagePage("Not found", "There's nothing here.", 404);
}

// ---- owner session --------------------------------------------------------------

const cookieName = (url: URL) => (url.protocol === "https:" ? "__Host-pitwall" : "pitwall_session");

const sessionCookie = (url: URL, session: string) =>
  `${cookieName(url)}=${session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90 * 86400}${url.protocol === "https:" ? "; Secure" : ""}`;

const clearCookie = (url: URL) =>
  `${cookieName(url)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${url.protocol === "https:" ? "; Secure" : ""}`;

function readSession(request: Request, url: URL): string | null {
  const name = cookieName(url);
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=", 2);
    if (key === name && value !== undefined && /^[A-Za-z0-9_-]+$/.test(value)) return value;
  }
  return null;
}

/** State-changing owner requests must come from a Pitwall page. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}

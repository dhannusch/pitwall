import { settingsPage } from './ui/material/settings.ts';
import { ClaudeCompletion, AccessStart, AccessClaim, AccessReview, AccessApprove, AccessRecover, AccessLink, AccessRevoke } from '@pitwall/protocol';
import * as accessUi from './ui/access/index.ts';
import { IDLE } from './access/store.ts';
import { loginPage, loginFragment, LoginCommand } from "./ui/logins/index.ts";
import { z } from "zod";
import { DaemonId, PushLookup, PushRegistration, Resolution, ToolUpdateAction } from "@pitwall/protocol";
import { notificationPage, pwaAsset } from "./ui/pwa/index.ts";
import { fontAsset } from "./ui/material/shell.ts";
import { Owner, type Approval, type Env } from "./owner.ts";
import { messagePage, pairPage } from "./pages.ts";
import { bearer, json, safeEqual } from "./util.ts";
import { jobResponse } from "./ui/job/index.ts";
import { floorResponse } from "./ui/floor/index.ts";
import { loadoutFragment, loadoutPage } from "./ui/loadout/index.ts";
import { ResolveRequest, SaveRequest, ViewRequest } from "./ui/loadout/model.ts";

export { Owner };

const PairStart = z.object({
  name: z.string().trim().min(1).transform((name) => name.slice(0, 60)),
  invite: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/).optional(),
});
const PairingId = z.string().regex(/^[0-9a-f-]{32,36}$/);
const PairClaim = z.object({ claim: z.string().min(1).max(100) });

const approvalNotice: Record<Extract<Approval, { ok: false }>["reason"], string> = {
  unknown: "No worker computer is waiting with that code. For a phone or browser sign-in, open Devices → Approve a device.",
  expired: "That code has expired. Start pairing again on the computer.",
  used: "That code was already used.",
};

const pairRefusal: Record<"limited" | "full" | "invite", string> = {
  limited: "Too many pairing requests. Try again in 10 minutes, or ask the owner for a pairing invite.",
  full: "Too many computers are waiting to pair. Ask the owner to cancel stale requests on the Pair page or create a pairing invite.",
  invite: "This pairing invite is not valid. It works once and expires after 10 minutes. Ask the owner for a new one.",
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

  if (path === "/mcp" || path === "/connectors" || path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-") || path === "/.well-known/openid-configuration") return owner.fetch(request);
  if (path === "/health") return json({ ok: true });

  if (method === "GET") {
    const asset = pwaAsset(path) ?? fontAsset(path);
    if (asset) return asset;
  }

  // The daemon: pairing, then one WebSocket authenticated by its key.
  if (path === "/link") {
    if (method !== "HEAD" && request.headers.get("upgrade") !== "websocket") return json({ error: "Expected a WebSocket upgrade." }, 426);
    if (bearer(request) === null) return json({ error: "Send the daemon key as Authorization: Bearer <key>." }, 401);
    return owner.fetch(request);
  }
  if (path === "/pair/start" && method === "POST") {
    const body = PairStart.safeParse(await request.json().catch(() => null));
    if (!body.success) return json({ error: "Send {name}, the name of this computer." }, 400);
    const { name, invite } = body.data;
    // CF-Connecting-IP is set by Cloudflare. Local callers share one source.
    const started = await owner.startPairing(name, invite === undefined
      ? { kind: "public", address: request.headers.get("cf-connecting-ip") ?? "local" }
      : { kind: "owner", invite });
    if (started.ok) return json(started.pairing, 201);
    return json({ error: pairRefusal[started.reason] }, started.reason === "invite" ? 403 : 429, started.reason === "invite" ? {} : { "retry-after": "600" });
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
    if(!token)return json({error:'Installation access is disabled. Use Devices or /recover.',code:'bootstrap-disabled'},403);
    return json({ url: signInUrl(url, token), expiresInMinutes: 5 });
  }

  // Sign-in: the secret rides in the fragment, so it never reaches a request line. The page
  // drops it from history and sends it in a POST body. Only that POST spends the link.
  if (path === "/auth" && method === "GET") return accessUi.signIn();
  if (path === "/auth" && method === "POST") {
    if (!sameOrigin(request)) return messagePage("This request didn't come from Pitwall", "Open your sign-in link again and press Sign in.", 403);
    const token = await readSignInToken(request);
    if (token === null) return accessUi.signIn("expired");
    const signed = await owner.redeemSignInLink(token, deviceName(request));
    if (signed === null) return accessUi.signIn("expired");
    return new Response(null, { status: 303, headers: { location: signed.recovered ? "/devices?recovered=1" : "/", "set-cookie": sessionCookie(url, signed.session), "cache-control": "no-store" } });
  }
  // Links made before the fragment form carried the secret in the path. They are never redeemed.
  if (path.startsWith("/auth/") && path !== "/auth/sign-out") return accessUi.oldLink();
  if (method === 'GET' && path === '/recover') return accessUi.recoveryPage();
  if (method === 'GET' && path === '/device-sign-in') return accessUi.deviceSignIn(false, url);
  if (method === 'GET' && path === '/sign-in-expired') return accessUi.expired();
  if (path.startsWith('/api/access/')) return accessApi(request,url,owner,adminKey);
  if (path === "/auth/sign-out" && method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
    const session = readSession(request, url);
    if (session !== null) await owner.endSession(session);
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": clearCookie(url) } });
  }

  // Everything below is the owner's.
  const session = readSession(request, url);
  const signedIn = session !== null && (await owner.sessionValid(session));

  if (path === '/settings' && method === 'GET') return signedIn ? settingsPage() : accessUi.signedOut();
  if (method === 'GET' && ['/devices','/devices/approve','/renew','/sign-out'].includes(path)) {
    if(!signedIn||!session)return accessUi.signedOut();
    const state=await owner.accessState(session);if(!state)return accessUi.signedOut();
    if(path==='/devices')return accessUi.devices(state,url.searchParams.get('recovered')==='1');
    if(path==='/devices/approve')return accessUi.approvePage();
    if(path==='/renew')return accessUi.deviceSignIn(true);
    return accessUi.signOutPage(state.devices.length===1);
  }
  if (path === "/api/state" && method === "GET") {
    return signedIn ? json(await owner.state()) : json({ error: "Sign in first." }, 401);
  }
  if ((path === "/" || path === "/api/floor") && method === "GET") {
    if (!signedIn) return path === "/" ? accessUi.signedOut() : json({ error: "Sign in first." }, 401);
    return floorResponse(await owner.floorState(), path === "/api/floor");
  }
  if (["/job", "/api/job/view", "/api/job/stop", "/api/job/publish", "/api/job/transcript"].includes(path)) {
    if (!signedIn || session === null) return path === "/job" ? accessUi.signedOut() : json({ error: "Sign in first." }, 401);
    const daemon = url.searchParams.get("daemon");
    const job = url.searchParams.get("job");
    if (!daemon || !job) return json({ error: "Pass daemon and job." }, 400);
    if (path === "/api/job/stop" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
      const result = await owner.stopJob(daemon, job);
      return json(result.error ? { error: result.error } : { ok: true }, result.status);
    }
    if (path === "/api/job/publish" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
      const result = await owner.publishJob(daemon, job);
      return json(result.error ? { error: result.error } : { ok: true, ...(result.pr ? { pr: result.pr } : {}) }, result.status);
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
  if ((path === "/logins" || path === "/api/logins/view") && method === "GET") {
    if (!signedIn) return path === "/logins" ? accessUi.signedOut() : json({ error: "Sign in first." }, 401);
    const state = await owner.loginState(url.searchParams.get("daemon"));
    if (!state) return json({ error: "Computer not found." }, 404);
    return path === "/logins" ? loginPage(state) : loginFragment(state);
  }
  if (path === "/api/logins/command") {
    if (!signedIn) return json({ error: "Sign in first." }, 401);
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
    const body = await readJson(request, 2048);
    if ("refused" in body) return body.refused;
    const parsed = LoginCommand.safeParse(body.raw);
    if (!parsed.success) return json({ error: "Invalid sign-in request." }, 400);
    const { daemon, tool, action, flow } = parsed.data;
    const result = await owner.loginCommand(daemon, tool, action, flow);
    return json(result.error ? { error: result.error } : { ok: true }, result.status);
  }
  if (path === "/api/logins/claude/complete") {
    if (!signedIn || !session) return json({error:"Sign in first."},401);
    if (method !== "POST") return json({error:"Method not allowed"},405);
    if (!sameOrigin(request)) return json({error:"Bad origin"},403);
    const body = await readJson(request,8192);
    if ("refused" in body) return body.refused;
    const parsed = ClaudeCompletion.safeParse(body.raw);
    if (!parsed.success) return json({error:"Send only an encrypted sign-in code."},400);
    const {daemon,flow,envelope} = parsed.data;
    const result = await owner.completeClaude(daemon,flow,envelope,session);
    return json(result.error ? {error:result.error} : {ok:true},result.status);
  }
  if (path === "/notifications" && method === "GET") return signedIn ? notificationPage() : accessUi.signedOut();
  if (path === "/loadout" && method === "GET") {
    if (!signedIn) return accessUi.signedOut();
    const state = await owner.loadoutState(url.searchParams.get("daemon"));
    return state ? loadoutPage(state) : messagePage("Computer not found", "No paired computer has that id.", 404);
  }
  if (path.startsWith("/api/loadout/")) return signedIn ? loadoutApi(request, url, owner) : json({ error: "Sign in first." }, 401);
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
      try { await owner.pushRegister(parsed.data, url.origin, session!); } catch { return json({ error: "Could not save this device. Its subscription may have expired or the device limit was reached." }, 400); }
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
  if (path === "/pair/revoke" && method === "POST") {
    if (!signedIn) return accessUi.signedOut();
    if (!sameOrigin(request)) return messagePage("Bad origin", "Open Worker computers and try again.", 403);
    const form = await request.formData().catch(() => null);
    const daemon = DaemonId.safeParse(form?.get("daemon"));
    if (!daemon.success || form?.get("confirm") !== "revoke") {
      return messagePage("Confirmation required", "Choose a computer and confirm revocation.", 400);
    }
    if (!await owner.revokeComputer(daemon.data)) return messagePage("Computer not found", "Check the computer and try again.", 404);
    return pairPage({ computers: await owner.pairedComputers(), pending: await owner.pendingPairings(), notice: `Key revoked. To reconnect, run pitwall pair ${url.origin} on the computer and approve its new code here.` });
  }
  if (path === "/pair" || path === "/pair/invite" || path === "/pair/cancel") {
    if (!signedIn) return accessUi.signedOut();
    const view = async (notice?: string, status = 200, invite?: { invite: string; expiresAt: number }) =>
      pairPage({ computers: await owner.pairedComputers(), notice, status, pending: await owner.pendingPairings(), invite: invite && { ...invite, origin: url.origin } });
    if (method === "GET" && path === "/pair") return view();
    if (method !== "POST") return messagePage("Not found", "There's nothing here.", 404);
    if (!sameOrigin(request)) return messagePage("This request didn't come from Pitwall", "Open the Pair page and try again.", 403);
    const form = await request.formData().catch(() => null);
    if (path === "/pair/invite") {
      const invite = await owner.createPairingInvite();
      return invite ? view(undefined, 200, invite) : view("Five pairing invites are already open. Use one or wait for them to expire.", 429);
    }
    if (path === "/pair/cancel") {
      const id = PairingId.safeParse(form?.get("id"));
      if (!id.success && form?.get("all") !== "1") return view("Choose a request to cancel.", 400);
      const ended = await owner.cancelPairings(id.success ? id.data : null);
      return view(ended === 0 ? "That request already ended." : `Canceled ${ended === 1 ? "1 pairing request" : `${ended} pairing requests`}.`);
    }
    const approval = await owner.approvePairing(String(form?.get("code") ?? ""));
    return approval.ok
      ? view(`Paired ${approval.name}. It connects within a few seconds.`)
      : view(approvalNotice[approval.reason], 400);
  }
  return messagePage("Not found", "There's nothing here.", 404);
}

// ---- loadout --------------------------------------------------------------------

const LOADOUT_BODY_LIMIT = 256 * 1024;
const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "That request isn't valid.";

async function loadoutApi(request: Request, url: URL, owner: DurableObjectStub<Owner>): Promise<Response> {
  const path = url.pathname;
  if (path === "/api/loadout/resolution" && request.method === "GET") {
    const daemon = url.searchParams.get("daemon");
    const id = url.searchParams.get("request");
    if (!daemon || !id) return json({ error: "Pass daemon and request." }, 400);
    const state = await owner.resolution(daemon, id);
    return state ? json(state) : json({ error: "No such request. It may have expired." }, 404);
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
  const body = await readJson(request, LOADOUT_BODY_LIMIT);
  if ("refused" in body) return body.refused;
  if (path === "/api/loadout/tool-update") {
    const parsed = z.strictObject({ daemon: DaemonId, command: ToolUpdateAction }).safeParse(body.raw);
    if (!parsed.success) return json({ error: "Invalid tool update request." }, 400);
    const result = await owner.toolUpdate(parsed.data.daemon, parsed.data.command);
    return json(result.error ? { error: result.error } : { ok: true }, result.status);
  }
  if (path === "/api/loadout/view") {
    const parsed = ViewRequest.safeParse(body.raw);
    if (!parsed.success) return json({ error: firstIssue(parsed.error) }, 400);
    const { daemon, draft, edit } = parsed.data;
    const state = await owner.loadoutState(daemon);
    if (!state) return json({ error: "No computer with that id." }, 404);
    if (edit?.op !== "add-skill") return loadoutFragment(state, draft, edit);
    const found = await owner.resolution(daemon, edit.request);
    const result = found?.state === "done" ? Resolution.safeParse(found.result) : undefined;
    if (!result?.success || !result.data.ok) return json({ error: "That skill isn't pinned yet. Try again." }, 422);
    return loadoutFragment(state, draft, edit, result.data.skill);
  }
  if (path === "/api/loadout/save") {
    const parsed = SaveRequest.safeParse(body.raw);
    if (!parsed.success) return json({ error: firstIssue(parsed.error) }, 400);
    const { daemon, base, loadout, restore } = parsed.data;
    const saved = await owner.saveLoadout(daemon, base, loadout, restore);
    return saved.status === 200 ? json({ revision: saved.revision }) : json({ error: saved.error }, saved.status);
  }
  if (path === "/api/loadout/resolve") {
    const parsed = ResolveRequest.safeParse(body.raw);
    if (!parsed.success) return json({ error: firstIssue(parsed.error) }, 400);
    const started = await owner.resolveSkill(parsed.data.daemon, parsed.data.url);
    return started.status === 202 ? json({ request: started.request }, 202) : json({ error: started.error }, started.status);
  }
  return json({ error: "Not found" }, 404);
}

/** A JSON body of at most `limit` bytes, or the response that refuses it. */
async function readJson(request: Request, limit: number): Promise<{ raw: unknown } | { refused: Response }> {
  const tooLarge = { refused: json({ error: "Request too large" }, 413) };
  if (Number(request.headers.get("content-length")) > limit) return tooLarge;
  const reader=request.body?.getReader();
  const parts: Uint8Array[]=[];let size=0;
  if(reader)try {while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();return tooLarge}parts.push(value)}}catch{return {raw:undefined}}
  const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
  try {
    return { raw: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return { raw: undefined };
  }
}

// ---- sign-in links -------------------------------------------------------------

const SignInToken = z.string().regex(/^[A-Za-z0-9_-]{20,128}$/);

/** The fragment never leaves the browser, so servers and history see only `/auth`. */
const signInUrl = (url: URL, token: string) => `${url.origin}/auth#${token}`;

/** The link secret from the sign-in form body, or null when it is missing or malformed. */
async function readSignInToken(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > 1024) return null;
  const form = await request.formData().catch(() => null);
  const parsed = SignInToken.safeParse(form?.get("token"));
  return parsed.success ? parsed.data : null;
}

// ---- owner session --------------------------------------------------------------

const cookieName = (url: URL) => (url.protocol === "https:" ? "__Host-pitwall" : "pitwall_session");

const sessionCookie = (url: URL, session: string) =>
  `${cookieName(url)}=${session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${IDLE / 1000}${url.protocol === "https:" ? "; Secure" : ""}`;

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

function deviceName(request: Request, standalone=false): string {
  const ua=request.headers.get('user-agent')??'';
  const platform=/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/.test(ua)?'Android':/Macintosh/.test(ua)?'Mac':/Windows/.test(ua)?'Windows':'Linux / other';
  const browser=standalone?'Home Screen app':/Edg\//.test(ua)?'Edge':/Firefox\//.test(ua)?'Firefox':/Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'Browser';
  return `${platform} · ${browser}`;
}
async function accessApi(request: Request,url: URL,owner: DurableObjectStub<Owner>,adminKey: string): Promise<Response> {
  const session=readSession(request,url), signedIn=session!==null&&await owner.sessionValid(session);
  const path=url.pathname.slice('/api/access/'.length);
  if(path==='state'&&request.method==='GET')return signedIn?json(await owner.accessState(session!)):json({error:'Sign in first.'},401);
  if(request.method!=='POST')return json({error:'Method not allowed'},405);
  if(!sameOrigin(request))return json({error:'Bad origin'},403);
  const body=await readJson(request,2048);if('refused' in body)return body.refused;
  if(['start','claim','recover'].includes(path)){
    const { sha256Hex }=await import('./util.ts');
    // CF-Connecting-IP is set by Cloudflare. Local callers share a bounded test bucket.
    if(!await owner.accessLimit(path+':'+await sha256Hex(request.headers.get('cf-connecting-ip')??'local')))return json({error:'Too many attempts. Try again in a minute.'},429);
  }
  if(path==='recover'){
    const parsed=AccessRecover.safeParse(body.raw);
    if(!parsed.success||!safeEqual(parsed.data.key,adminKey))return json({error:'Recovery was not authorized. Deploy a newly generated key and try again.'},403);
    const token=await owner.accessRecover(parsed.data.key,parsed.data.request);
    return token?json({url:signInUrl(url,token.token),expiresAt:token.expiresAt}):json({error:'Recovery was not authorized. Deploy a newly generated key and try again.'},403);
  }
  if(path==='start'){
    const parsed=AccessStart.safeParse(body.raw);if(!parsed.success)return json({error:'Invalid device request.'},400);
    if(parsed.data.renew&&!signedIn)return json({error:'Sign in before renewing.'},401);
    const result=await owner.accessStart(parsed.data.request,deviceName(request,parsed.data.standalone),parsed.data.renew?session:null);
    return result?json(result,201):json({error:'Start a new request or try again in a minute.'},429);
  }
  if(path==='claim'){
    const parsed=AccessClaim.safeParse(body.raw);if(!parsed.success)return json({error:'Invalid claim.'},400);
    const result=await owner.accessClaim(parsed.data.claim,session);
    const headers: Record<string,string>=result.state==='done'&&result.session?{'set-cookie':sessionCookie(url,result.session)}:{};
    return json({state:result.state,...(result.state==='done'?{renewed:result.renewed}:{})},200,headers);
  }
  if(!signedIn||!session)return json({error:'Sign in first.'},401);
  if(path==='touch'){
    const until=await owner.accessTouch(session);return until?json({ok:true},200,{'set-cookie':sessionCookie(url,session)}):json({error:'Sign in again.'},401);
  }
  if(path==='link'){
    const parsed=AccessLink.safeParse(body.raw);if(!parsed.success)return json({error:'Invalid request.'},400);
    const token=await owner.accessLink(session,parsed.data.request);if(!token)return json({error:'Create a new link or try again in a minute.'},429);
    const target=signInUrl(url,token.token);return json({url:target,qr:accessUi.qrSvg(target),expiresAt:token.expiresAt});
  }
  if(path==='review'){
    const parsed=AccessReview.safeParse(body.raw);if(!parsed.success)return json({error:'Enter a valid code.'},400);
    const result=await owner.accessReview(session,parsed.data.code);return result?json(result):json({error:'No matching request. Check the code, expiry, and use a different signed-in device for renewal.'},400);
  }
  if(path==='approve'){
    const parsed=AccessApprove.safeParse(body.raw);if(!parsed.success)return json({error:'Invalid request.'},400);
    return await owner.accessApprove(session,parsed.data.code,parsed.data.deny)?json({ok:true}):json({error:'This request cannot be approved. Start again.'},409);
  }
  if(path==='revoke'){
    const parsed=AccessRevoke.safeParse(body.raw);if(!parsed.success)return json({error:'Invalid device.'},400);
    await owner.accessRevoke(session,parsed.data.id);return json({ok:true});
  }
  if(path==='everywhere'){await owner.accessRevokeAll(session);return json({ok:true},200,{'set-cookie':clearCookie(url)});}
  return json({error:'Not found'},404);
}

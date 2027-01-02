import type { Owner } from "../owner.ts";
import { type Loadout, MAX_SKILLS, SkillSummary, LoadoutSkill, REMOTE_RETENTION_MS } from "@pitwall/protocol";
import { z } from "zod";
import { json, randomToken, sha256Hex } from "../util.ts";
import { page } from "../ui/material/shell.ts";
import { esc } from "../ui/floor/html.ts";

const redirect = z.string().url().max(2000).refine(value => {
  const url = new URL(value);
  return !/[\s;']/.test(url.origin) && !url.hash && !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
});
const Registration = z.object({ client_name: z.string().min(1).max(100), redirect_uris: z.array(redirect).min(1).max(10), token_endpoint_auth_method: z.literal("none").default("none"), grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).default(["authorization_code", "refresh_token"]), response_types: z.array(z.literal("code")).default(["code"]) });
const Authorize = z.object({ client_id: z.string().min(1).max(100), redirect_uri: redirect, response_type: z.literal("code"), code_challenge_method: z.literal("S256"), code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), state: z.string().max(2000).optional(), resource: z.string().url().max(2000), scope: z.string().max(200).default("pitwall:read pitwall:jobs") });
const permissions = new Map([
  ["pitwall:read", "Read job results, threads, usage, allowed folders and Loadout skills"],
  ["pitwall:jobs", "Start jobs, answer workers and stop jobs"],
  ["pitwall:folders", "Change which folders workers may access"],
  ["pitwall:loadout", "Change the skills workers get"],
]);
const scopes = (value: string) => value.split(/\s+/).filter(Boolean);
const unknownScope = (scope: string) => !permissions.has(scope);
const error = (name: string, description: string, status = 400) => json({ error: name, error_description: description }, status);
export type Grant = { id: string; client: string; daemon: string; scope: string; resource: string; revoked: number };
type Options = {
  loadout: (daemon: string) => Loadout;
  saveLoadout: Owner["saveLoadout"];
  sql: SqlStorage; session: (request: Request) => Promise<string | null>; computers: () => { id: string; name: string; connected: boolean }[] };
const schema = `
CREATE TABLE IF NOT EXISTS mcp_registration_limits (key TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS mcp_clients (id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS mcp_consents (hash TEXT PRIMARY KEY, session TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS mcp_grants (id TEXT PRIMARY KEY, client TEXT NOT NULL, daemon TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS mcp_codes (hash TEXT PRIMARY KEY, data TEXT NOT NULL, grant_id TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS mcp_tokens (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;
`;
export class OAuth {
  readonly sql: SqlStorage; readonly options: Options;
  constructor(options: Options) { this.sql = options.sql; this.options = options; this.sql.exec(schema); }
  one<T>(query: string, ...args: unknown[]): T | null { return this.sql.exec(query, ...args).toArray()[0] as T ?? null; }
  grant(id: string): Grant | null { return this.one<Grant>("SELECT * FROM mcp_grants WHERE id = ? AND revoked = 0", id); }
  async access(token: string, resource: string): Promise<Grant | null> {
    const row = this.one<{ grant_id: string }>("SELECT grant_id FROM mcp_tokens WHERE hash = ? AND kind = 'access' AND expires > ?", await sha256Hex(token), Date.now());
    const grant = row && this.grant(row.grant_id);
    return grant?.resource === resource ? grant : null;
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url), origin = url.origin, path = url.pathname;
    this.sql.exec('DELETE FROM mcp_codes WHERE expires <= ?',Date.now());
    this.sql.exec('DELETE FROM mcp_tokens WHERE expires <= ?',Date.now());
    if (path.startsWith('/.well-known/')) return this.metadata(url);
    if (path === '/oauth/register' && request.method === 'POST') {
      const rateKey = await sha256Hex(request.headers.get('cf-connecting-ip') ?? 'local');
      const hour = Math.floor(Date.now()/3600_000);
      this.sql.exec('DELETE FROM mcp_registration_limits WHERE start < ?',hour);
      this.sql.exec('INSERT INTO mcp_registration_limits VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1',rateKey,hour);
      if ((this.one<{count:number}>('SELECT count FROM mcp_registration_limits WHERE key = ?',rateKey)?.count ?? 0) > 30) return error('temporarily_unavailable','Too many registration requests. Try again later.',429);
      const raw = await this.body(request, true); if (raw instanceof Response) return raw;
      const parsed = Registration.safeParse(raw); if (!parsed.success) return error('invalid_client_metadata', 'Use public-client registration with exact HTTPS or loopback redirect URLs.');
      if ((this.one<{ n: number }>('SELECT count(*) AS n FROM mcp_clients')?.n ?? 0) >= 1000) return error('temporarily_unavailable', 'Client registration limit reached.', 429);
      const id = randomToken(24); this.sql.exec('INSERT INTO mcp_clients VALUES (?, ?, ?)', id, JSON.stringify(parsed.data), Date.now());
      return json({ ...parsed.data, client_id: id, client_id_issued_at: Math.floor(Date.now()/1000) }, 201);
    }
    if (path === '/oauth/authorize') return this.authorize(request);
    if (path === '/oauth/token' && request.method === 'POST') return this.token(request);
    if (path === '/oauth/revoke' && request.method === 'POST') {
      const raw = await this.body(request); if (raw instanceof Response) return raw;
      const parsed = z.object({ token: z.string().max(200), client_id: z.string().max(100) }).safeParse(raw);
      if (!parsed.success) return error('invalid_request', 'Pass token and client_id.');
      const row = this.one<{ grant_id: string }>('SELECT grant_id FROM mcp_tokens WHERE hash = ?', await sha256Hex(parsed.data.token));
      if (row && this.grant(row.grant_id)?.client === parsed.data.client_id) this.sql.exec('UPDATE mcp_grants SET revoked = 1 WHERE id = ?', row.grant_id);
      return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
    }
    if (path === '/connectors') return this.connections(request);
    return error('invalid_request', 'Unknown OAuth endpoint.', 404);
  }
  metadata(url: URL): Response {
    const origin = url.origin;
    if (['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'].includes(url.pathname)) return json({ resource: origin+'/mcp', authorization_servers: [origin], scopes_supported: [...permissions.keys()], bearer_methods_supported:['header'], resource_name:'Pitwall' });
    if (['/.well-known/oauth-authorization-server','/.well-known/openid-configuration'].includes(url.pathname)) return json({ issuer: origin, authorization_endpoint:origin+'/oauth/authorize', token_endpoint:origin+'/oauth/token', registration_endpoint:origin+'/oauth/register', revocation_endpoint:origin+'/oauth/revoke', response_types_supported:['code'], grant_types_supported:['authorization_code','refresh_token'], token_endpoint_auth_methods_supported:['none'], code_challenge_methods_supported:['S256'], scopes_supported:[...permissions.keys()], client_id_metadata_document_supported:false });
    return error('invalid_request','Unknown metadata endpoint.',404);
  }
  async body(request: Request, isJson = false): Promise<unknown | Response> {
    if (Number(request.headers.get('content-length') ?? 0) > 16_384) return error('invalid_request','Request too large.',413);
    const reader = request.body?.getReader(); let text = ''; let bytes = 0;
    if (!reader) return {};
    const decoder = new TextDecoder();
    while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > 16_384) { await reader.cancel(); return error('invalid_request','Request too large.',413); } text += decoder.decode(part.value,{stream:true}); }
    text += decoder.decode();
    try { return isJson ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)); } catch { return error('invalid_request','Unreadable request.'); }
  }
  async authorize(request: Request): Promise<Response> {
    const url = new URL(request.url), origin = url.origin;
    const session = await this.options.session(request);
    if (!session) {
      const signIn = '/device-sign-in?return=' + encodeURIComponent(url.pathname + url.search);
      return page({
        title: 'Sign in to connect',
        status: 401,
        body: `<h1>Sign in to Pitwall</h1><p><a class="button primary" href="${esc(signIn)}">Sign in with a device</a></p><p>Or open your Pitwall sign-in link in this browser, then return to the connector and try Connect again.</p>`,
      });
    }
    this.sql.exec('DELETE FROM mcp_consents WHERE expires <= ?', Date.now());
    if (request.method === 'GET') {
      const parsed = Authorize.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) return error('invalid_request','Use an authorization code request with PKCE S256 and the Pitwall MCP resource.');
      const input = parsed.data;
      const client = this.one<{data:string}>('SELECT data FROM mcp_clients WHERE id = ?',input.client_id);
      if (!client) return error('invalid_client','Register this connector first.');
      const metadata = Registration.parse(JSON.parse(client.data));
      if (!metadata.redirect_uris.includes(input.redirect_uri)) return error('invalid_request','Redirect URI does not match the registered client.');
      if (input.resource !== origin+'/mcp') return error('invalid_target','This authorization is only for this Pitwall MCP endpoint.');
      const requested = scopes(input.scope);
      if (!requested.includes('pitwall:read')) return error('invalid_scope','Connector requests must include pitwall:read.');
      if (requested.some(unknownScope)) return error('invalid_scope','Unknown connector permission.');
      const csrf = randomToken(32);
      this.sql.exec('INSERT INTO mcp_consents VALUES (?, ?, ?, ?)',await sha256Hex(csrf),await sha256Hex(session),JSON.stringify(input),Date.now()+600_000);
      const computers = this.options.computers().toSorted((a,b)=>Number(b.connected)-Number(a.connected));
      const checkboxes = [...permissions].map(([scope, label]) => {
        const required = scope === 'pitwall:read';
        const checked = required || (scope === 'pitwall:jobs' && requested.includes(scope));
        return `<label style="display:block;margin:16px 0"><input type="checkbox" name="${scope}" value="yes"${checked?' checked':''}${required?' required':''}> ${label}</label>`;
      }).join('');
      return page({title:'Connect to Pitwall',formActionOrigins:[new URL(input.redirect_uri).origin],body:`<h1>Connect ${esc(metadata.client_name)}</h1><p>This connector will act on the computer you choose.</p><p>Client callback: <code>${esc(new URL(input.redirect_uri).origin)}</code></p><form method="post"><input type="hidden" name="consent" value="${csrf}"><label>Computer<select name="daemon" required>${computers.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}${d.connected?'':' · Offline'}</option>`).join('')}</select></label><p>Allow this connector to:</p>${checkboxes}<p>The connector can read the data returned by these tools. Tool logins stay on your computer.</p><p style="margin:20px 0">${computers.length?'<button name="decision" value="allow">Connect</button> ':''}<button name="decision" value="deny">Cancel</button></p></form>`});
    }
    if (request.method !== 'POST' || request.headers.get('origin') !== origin) return error('invalid_request','Submit consent from Pitwall.',403);
    const raw = await this.body(request); if (raw instanceof Response) return raw;
    const parsed = z.object({consent:z.string().max(100),daemon:z.string().max(100).optional(),decision:z.enum(['allow','deny'])}).passthrough().safeParse(raw);
    if (!parsed.success) return error('invalid_request','Invalid consent.');
    const {daemon, consent, decision, ...choices} = parsed.data;
    const hash = await sha256Hex(consent), sessionHash = await sha256Hex(session);
    const held = this.one<{data:string}>('SELECT data FROM mcp_consents WHERE hash = ? AND session = ? AND expires > ?',hash,sessionHash,Date.now());
    if (!held) return error('invalid_request','Consent expired. Reconnect to start again.');
    const input = Authorize.parse(JSON.parse(held.data));
    const callback = new URL(input.redirect_uri);
    if (input.state !== undefined) callback.searchParams.set('state',input.state);
    callback.searchParams.set('iss',origin);
    if (decision === 'deny') { this.sql.exec('DELETE FROM mcp_consents WHERE hash = ?',hash); callback.searchParams.set('error','access_denied'); return this.redirect(callback); }
    if (Object.keys(choices).some(unknownScope)) return error('invalid_scope','Unknown connector permission.');
    const granted = [...permissions.keys()].filter(scope => choices[scope] === 'yes');
    if (!granted.includes('pitwall:read')) return error('invalid_scope','Read access is required. Select it or cancel this connection.');
    const code = randomToken(32), codeHash = await sha256Hex(code), grant = crypto.randomUUID();
    if (!this.options.computers().some(d=>d.id===daemon)) return error('invalid_request','Choose a paired computer.');
    // No await between consuming consent and storing the code.
    if (this.sql.exec('DELETE FROM mcp_consents WHERE hash = ? RETURNING hash',hash).toArray().length !== 1) return error('invalid_request','Consent already used.');
    this.sql.exec('INSERT INTO mcp_grants (id,client,daemon,scope,resource) VALUES (?, ?, ?, ?, ?)',grant,input.client_id,daemon,granted.join(' '),input.resource);
    this.sql.exec('INSERT INTO mcp_codes VALUES (?, ?, ?, ?)',codeHash,JSON.stringify(input),grant,Date.now()+120_000);
    callback.searchParams.set('code',code); return this.redirect(callback);
  }
  redirect(url: URL): Response { return new Response(null,{status:303,headers:{location:url.href,'cache-control':'no-store','referrer-policy':'no-referrer'}}); }
  async token(request: Request): Promise<Response> {
    const raw = await this.body(request); if (raw instanceof Response) return raw;
    const input = z.object({grant_type:z.enum(['authorization_code','refresh_token']),client_id:z.string().max(100),resource:z.string().max(2000),code:z.string().max(200).optional(),redirect_uri:z.string().max(2000).optional(),code_verifier:z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/).optional(),refresh_token:z.string().max(200).optional(),scope:z.string().max(200).optional()}).safeParse(raw);
    if (!input.success) return error('invalid_request','Invalid token request.');
    const data = input.data; let grant: Grant | null = null; let consume: () => boolean;
    // Clients may repeat their original scopes. Only the owner's grant determines token permissions.
    if (data.scope && scopes(data.scope).some(unknownScope)) return error('invalid_scope','Unknown connector permission.');
    if (data.grant_type === 'authorization_code') {
      if (!data.code || !data.code_verifier) return error('invalid_grant','Pass the code and PKCE verifier.');
      const hash = await sha256Hex(data.code);
      const row = this.one<{data:string;grant_id:string}>('SELECT data,grant_id FROM mcp_codes WHERE hash = ? AND expires > ?',hash,Date.now());
      if (!row) return error('invalid_grant','Code expired or already used.');
      const code = Authorize.parse(JSON.parse(row.data));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data.code_verifier)));
      const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
      if (code.code_challenge !== challenge || code.client_id !== data.client_id || code.redirect_uri !== data.redirect_uri || code.resource !== data.resource) return error('invalid_grant','Code binding or PKCE verification failed.');
      grant = this.grant(row.grant_id);
      consume = () => this.sql.exec('DELETE FROM mcp_codes WHERE hash = ? RETURNING hash',hash).toArray().length === 1;
    } else {
      if (!data.refresh_token) return error('invalid_grant','Pass a refresh token.');
      const hash = await sha256Hex(data.refresh_token);
      const row = this.one<{grant_id:string;expires:number;kind:string}>("SELECT grant_id, expires, kind FROM mcp_tokens WHERE hash = ?",hash);
      if (row?.kind === 'used-refresh') {
        const reused = this.grant(row.grant_id);
        if (reused?.client === data.client_id && reused.resource === data.resource) this.sql.exec('UPDATE mcp_grants SET revoked = 1 WHERE id = ?',reused.id);
        return error('invalid_grant','Refresh token was already used. Connect again.');
      }
      grant = row?.kind === 'refresh' && row.expires > Date.now() ? this.grant(row.grant_id) : null;
      consume = () => this.sql.exec("UPDATE mcp_tokens SET kind = 'used-refresh' WHERE hash = ? AND kind = 'refresh' RETURNING hash",hash).toArray().length === 1;
    }
    if (!grant || grant.client !== data.client_id || grant.resource !== data.resource || data.resource !== new URL(request.url).origin+'/mcp') return error('invalid_grant','Grant not valid for this client and resource.');
    const access = randomToken(32), refresh = randomToken(32);
    const [accessHash,refreshHash] = await Promise.all([sha256Hex(access),sha256Hex(refresh)]);
    if (!consume()) return error('invalid_grant','Credential already used.');
    this.sql.exec('INSERT INTO mcp_tokens VALUES (?, ?, ?, ?)',accessHash,grant.id,'access',Date.now()+3600_000);
    this.sql.exec('INSERT INTO mcp_tokens VALUES (?, ?, ?, ?)',refreshHash,grant.id,'refresh',Date.now()+30*86400_000);
    return json({access_token:access,token_type:'Bearer',expires_in:3600,refresh_token:refresh,scope:grant.scope},200,{'pragma':'no-cache'});
  }
  private skillChanges(): string {
    const changes = this.sql.exec<{
      daemon:string; client:string; agent:string; op:string; revision:number; skill:string; created:number; previous:string|null;
    }>(`SELECT r.daemon, r.created, p.delivery AS previous, c.data ->> '$.client_name' AS client, coalesce(r.command ->> '$.agent', r.agent) AS agent,
              r.command ->> '$.op' AS op, r.result ->> '$.result.revision' AS revision, r.result ->> '$.result.skill' AS skill
         FROM mcp_requests r JOIN mcp_grants g ON g.id = r.grant_id JOIN mcp_clients c ON c.id = g.client
         LEFT JOIN loadout_previous p ON p.delivery = r.delivery
         WHERE r.created > ? AND r.command ->> '$.op' IN ('add_skill', 'create_skill', 'remove_skill') AND r.result ->> '$.ok' = 1
         ORDER BY r.created DESC LIMIT 25`, Date.now() - REMOTE_RETENTION_MS).toArray();
    if (!changes.length) return '';
    const computers = this.options.computers();
    const rows = changes.map(change => {
      const {name, source, digest} = SkillSummary.parse(JSON.parse(change.skill));
      const computer = computers.find(d => d.id === change.daemon)?.name ?? change.daemon;
      const folder = "repo" in source ? `https://github.com/${source.repo}/tree/${source.commit}/${source.path.split('/').map(encodeURIComponent).join('/')}` : `SHA-256 ${digest}`;
      const action = change.op === "remove_skill" ? "removed" : change.op === "add_skill" ? "added" : change.previous ? "updated" : "created";
      const restore = change.previous ? `<form method="post"><button name="restore" value="${esc(change.previous)}">Restore previous version</button></form>` : "";
      return `<li style="margin-top:16px">${esc(change.client)} (${esc(change.agent)}) ${action} <strong>${esc(name)}</strong>
        on ${esc(computer)} · <a href="/loadout?daemon=${encodeURIComponent(change.daemon)}">Loadout</a> revision ${esc(change.revision)}
        · ${new Date(change.created).toISOString()}<br><code>${esc(folder)}</code>${restore}</li>`;
    });
    return `<section class="well" style="padding:24px;margin-top:20px;overflow-wrap:anywhere"><h2>Recent skill changes</h2>
      <p>Up to 25 changes from the last seven days. To restore a GitHub skill, paste its pinned URL into Add skill in Loadout.</p>
      <ul>${rows.join('')}</ul></section>`;
  }
  private restoreSkill(delivery: string): Response {
    const row = this.one<{daemon:string; skill:string; op:string; after:string}>(`
      SELECT daemon, skill, command ->> '$.op' AS op, result ->> '$.result.skill' AS after
      FROM loadout_previous JOIN mcp_requests USING (delivery)
      WHERE delivery = ? AND created > ?`, delivery, Date.now() - REMOTE_RETENTION_MS);
    if (!row) return error("invalid_request", "Version expired.", 404);
    const previous = LoadoutSkill.parse(JSON.parse(row.skill));
    const {revision, ...body} = this.options.loadout(row.daemon);
    const current = body.skills.find(s => s.name === previous.name);
    const after = SkillSummary.parse(JSON.parse(row.after));
    const unchanged = row.op === "remove_skill" ? !current :
      current && current.digest === after.digest && "grant" in current.source && "grant" in after.source &&
      current.source.grant === after.source.grant && current.source.updated === after.source.updated;
    if (!unchanged) return error("invalid_request", "This skill has changed since this action.", 409);
    const skills = current ? body.skills.map(s => s === current ? previous : s) : [...body.skills, previous];
    if (skills.length > MAX_SKILLS) return error("invalid_request", "Loadout is full.", 409);
    const saved = this.options.saveLoadout(row.daemon, revision, {...body, skills}, []);
    if (saved.status !== 200) return error("invalid_request", saved.error, saved.status);
    return new Response(null, {status:303, headers:{location:"/loadout?daemon=" + encodeURIComponent(row.daemon)}});
  }

  async connections(request: Request): Promise<Response> {
    const session = await this.options.session(request);
    if (!session) return page({title:'Sign in',status:401,body:'<h1>Sign in to manage connectors</h1>'});
    if (request.method === 'POST') {
      if (request.headers.get('origin') !== new URL(request.url).origin) return error('invalid_request','Bad origin.',403);
      const raw = await this.body(request); if (raw instanceof Response) return raw;
      const restore = z.object({restore:z.uuid()}).safeParse(raw);
      if (restore.success) return this.restoreSkill(restore.data.restore);
      const parsed = z.object({grant:z.uuid()}).safeParse(raw);
      if (!parsed.success) return error('invalid_request','Invalid connection.');
      this.sql.exec('UPDATE mcp_grants SET revoked = 1 WHERE id = ?',parsed.data.grant);
    } else if (request.method !== 'GET') return error('invalid_request','Method not allowed.',405);
    const grants = this.sql.exec<Grant>('SELECT * FROM mcp_grants WHERE revoked = 0').toArray();
    return page({title:'Connectors',current:'connectors',body:`<h1>Connectors</h1><p>Add this server URL in your agent’s custom connector:</p><p style="margin:16px 0;overflow-wrap:anywhere"><code>${esc(new URL(request.url).origin+'/mcp')}</code></p><p>You choose the computer and permissions when connecting.</p><p>Revoking a connection blocks new requests. Requests already accepted may finish, and running jobs keep working.</p>${grants.map(grant=>{const client=this.one<{data:string}>('SELECT data FROM mcp_clients WHERE id = ?',grant.client);const name=client?Registration.parse(JSON.parse(client.data)).client_name:'Connector';return `<section class="well" style="padding:24px;margin-top:20px"><h2>${esc(name)}</h2><p>${esc(this.options.computers().find(d=>d.id===grant.daemon)?.name ?? grant.daemon)}</p><p>${esc(grant.scope.split(' ').map(scope=>permissions.get(scope)).join(' · '))}</p><form method="post"><input type="hidden" name="grant" value="${esc(grant.id)}"><button>Revoke access</button></form></section>`}).join('')||'<p>No connected clients.</p>'}${this.skillChanges()}`});
  }
}

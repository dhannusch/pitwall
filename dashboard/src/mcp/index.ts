import { z } from "zod";
import type { Owner } from "../owner.ts";
import { MAX_SKILLS, SkillRequest, type Loadout, type LoadoutSkill, type Resolution, type DashboardMessage, usageWarning, Worker, REMOTE_RETENTION_MS, RemoteRequestStatus, RemoteRequest, RemoteResult, type RemoteResult as Result } from "@pitwall/protocol";
import { bearer, json, randomToken } from "../util.ts";
import { app, appUri } from "./card.ts";
import { OAuth, type Grant } from "./oauth.ts";

const Command = z.discriminatedUnion("op", [...RemoteRequest.options, ...SkillRequest.options]);
type Command = z.infer<typeof Command>;
const protocols = ['2025-11-25','2025-06-18','2025-03-26'];
const descriptions: Record<Command['op'],string> = {
  skills:'List saved Loadout skills and their pinned sources for this computer.',
  add_skill:'Add a public GitHub folder to Loadout for new jobs. Requires Loadout permission and a stable request_id.',
  remove_skill:'Remove a Loadout skill by name for new jobs. Requires Loadout permission and a stable request_id.',
  run:'Start a worker job on the approved computer. Return immediately, then poll status. Use a new request_id UUID for each new job and reuse it for retries. Pass a short title of 3 to 8 words, such as "Fix flaky login test", so the owner can scan their job list. Without one, Pitwall generates a title or uses the task\'s first sentence.',
  status:'Read one of your jobs or list your jobs and coding tool updates on the approved computer.', reply:'Answer or steer a job. Use a stable request_id UUID to retry safely.',
  stop:'Stop one of your Pitwall jobs on the approved computer. Use a stable request_id UUID for retries.', usage:'Read worker login state, plan capacity, and automatic worker selection. Includes GitHub CLI login status when known.',
  inbox:'Read messages for the supplied agent after an optional cursor. Defaults to the shared connector ID.', thread:'Read a job thread on the approved computer.',
  roots:'List allowed folders on the approved computer.', allow:'Allow a folder. Requires the separate folder-management permission and a stable request_id.', disallow:'Remove a folder from the allowed list. Requires folder-management permission and a stable request_id.',
};
const scopeFor = (op: Command['op']) => {
  switch (op) {
    case 'run': case 'reply': case 'stop': return 'pitwall:jobs';
    case 'allow': case 'disallow': return 'pitwall:folders';
    case 'add_skill': case 'remove_skill': return 'pitwall:loadout';
    default: return 'pitwall:read';
  }
};
const mutation = (op: Command['op']) => scopeFor(op) !== 'pitwall:read';
const schemas = new Map(Command.options.map(schema=>[schema.shape.op.value,schema]));
const inputSchema = (schema: z.ZodObject, op: Command['op']) => {
  const shape: Record<string,z.ZodType> = {...schema.shape}; delete shape.op;
  shape.request_id = mutation(op) ? z.uuid() : z.uuid().optional();
  return z.toJSONSchema(z.object(shape),{target:'draft-7'});
};
const pollingToolUi = {resourceUri:appUri,visibility:['model','app']};
function jobCardMeta(op: Command['op']) {
  if(op==='status')return {_meta:{ui:pollingToolUi}};
  if(['run','reply','stop'].includes(op))return {_meta:{ui:{resourceUri:appUri}}};
  return {};
}
const hasScope = (grant: Grant, scope: string) => grant.scope.split(' ').includes(scope);
const Packet = z.object({jsonrpc:z.literal('2.0'),id:z.union([z.string().max(200),z.number().finite()]).optional(),method:z.string().max(100),params:z.record(z.string(),z.unknown()).optional()});
const Call = z.object({name:z.string(),arguments:z.record(z.string(),z.unknown()).default({})});
const Args = z.object({request_id:z.uuid().optional()});
const schema = `CREATE TABLE IF NOT EXISTS mcp_requests (id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, daemon TEXT NOT NULL, agent TEXT NOT NULL, command TEXT NOT NULL, result TEXT, created INTEGER NOT NULL, delivery TEXT NOT NULL, fingerprint TEXT, loadout_base INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS mcp_fingerprint_key (id INTEGER PRIMARY KEY, secret TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS mcp_created ON mcp_requests(created);`;

// Polling uses the agent for access and the operation and worker for usage warnings.
const receipt = `json_object('op', command ->> '$.op', 'agent', command ->> '$.agent', 'worker', command ->> '$.worker')`;
const encoder = new TextEncoder();

type Options = ConstructorParameters<typeof OAuth>[0] & {
  schedule: () => Promise<void>;
  send: (daemon: string, message: DashboardMessage) => boolean;
  loadout: (daemon: string) => Loadout;
  saveLoadout: Owner['saveLoadout'];
};
const failure = (code: string, message: string): Result => ({ok:false, error:{code,message}});
export class Mcp {
  readonly oauth: OAuth; readonly options: Options;
  readonly #key: Promise<CryptoKey>;
  constructor(options: Options) {
    this.options = options;
    this.oauth = new OAuth(options);
    options.sql.exec(schema);
    // Keep the original delivery ID for requests sent before this migration.
    if (!this.oauth.one("SELECT 1 FROM pragma_table_info('mcp_requests') WHERE name = 'delivery'")) {
      options.sql.exec("ALTER TABLE mcp_requests ADD COLUMN delivery TEXT");
      // Older read snapshots predate job scoping. Leave mutation receipts intact.
      options.sql.exec("DELETE FROM mcp_requests WHERE result IS NOT NULL AND command ->> '$.op' IN ('status','thread','inbox')");
      options.sql.exec("UPDATE mcp_requests SET delivery = id");
    }
    if (!this.oauth.one("SELECT 1 FROM pragma_table_info('mcp_requests') WHERE name = 'loadout_base'")) {
      options.sql.exec("ALTER TABLE mcp_requests ADD COLUMN loadout_base INTEGER");
    }
    options.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS mcp_delivery ON mcp_requests(delivery)");
    if (!this.oauth.one("SELECT 1 FROM pragma_table_info('mcp_requests') WHERE name = 'fingerprint'")) {
      options.sql.exec("ALTER TABLE mcp_requests ADD COLUMN fingerprint TEXT");
    }
    options.sql.exec("CREATE INDEX IF NOT EXISTS mcp_unmigrated ON mcp_requests(id) WHERE fingerprint IS NULL");
    let secret = this.oauth.one<{secret:string}>("SELECT secret FROM mcp_fingerprint_key WHERE id = 1")?.secret;
    if (!secret) {
      secret = randomToken(32);
      options.sql.exec("INSERT INTO mcp_fingerprint_key VALUES (1, ?)", secret);
    }
    this.#key = crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  }
  async #fingerprint(id:string, command:string):Promise<string> {
    const signature = await crypto.subtle.sign('HMAC', await this.#key, encoder.encode(id + ':' + command));
    return btoa(String.fromCharCode(...new Uint8Array(signature)));
  }
  async migrateRequests():Promise<void> {
    this.cleanup();
    // A missing fingerprint marks unfinished work if the object restarts during migration.
    for (;;) {
      const rows = this.options.sql.exec<{id:string;command:string}>(
        'SELECT id,command FROM mcp_requests WHERE fingerprint IS NULL LIMIT 32').toArray();
      if (!rows.length) return;
      for (const row of rows) {
        const fingerprint = await this.#fingerprint(row.id, row.command);
        this.options.sql.exec(`UPDATE mcp_requests SET fingerprint = ?,
          command = CASE WHEN result IS NULL THEN command ELSE ${receipt} END WHERE id = ?`, fingerprint, row.id);
      }
    }
  }
  cleanup(): void {
    this.options.sql.exec("DELETE FROM mcp_requests WHERE created <= ?", Date.now() - REMOTE_RETENTION_MS);
  }
  nextExpiry(): number | undefined {
    const row = this.oauth.one<{created:number}>("SELECT created FROM mcp_requests ORDER BY created LIMIT 1");
    return row ? row.created + REMOTE_RETENTION_MS : undefined;
  }
  receive(daemon: string, request: string, result: Result): void {
    this.finish(daemon, request, result, 'remote');
  }
  private finish(daemon: string, request: string, result: Result, source: 'remote' | 'dashboard' = 'dashboard'): void {
    // Only the dashboard can complete a skill change, even if a daemon sends a remote.result for it.
    this.options.sql.exec(
      `UPDATE mcp_requests SET result = ?, command = ${receipt}, loadout_base = NULL WHERE delivery = ? AND daemon = ? AND result IS NULL AND created > ?
       AND (? = 'dashboard' OR loadout_base IS NULL)`,
      JSON.stringify(result), request, daemon, Date.now() - REMOTE_RETENTION_MS, source);
  }
  revokeComputer(daemon: string): void {
    this.options.sql.exec("UPDATE mcp_grants SET revoked = 1 WHERE daemon = ?", daemon);
    this.options.sql.exec("DELETE FROM mcp_requests WHERE daemon = ? AND result IS NULL", daemon);
  }
  reconnect(daemon:string):void {
    this.cleanup();
    const pending = this.options.sql.exec<{id:string;agent:string;command:string}>(
      'SELECT r.delivery AS id,r.agent,r.command FROM mcp_requests r JOIN mcp_grants g ON g.id = r.grant_id WHERE r.daemon = ? AND r.result IS NULL AND g.revoked = 0',daemon);
    for (const row of pending.toArray()) {
      this.dispatch(daemon, row.id, row.agent, Command.parse(JSON.parse(row.command)));
    }
  }

  private dispatch(daemon: string, request: string, agent: string, command: Command): void {
    switch (command.op) {
      case 'skills': {
        const {revision, skills} = this.options.loadout(daemon);
        return this.finish(daemon, request, {ok:true, result:{revision, skills}});
      }
      case 'remove_skill': {
        const loadout = this.options.loadout(daemon);
        const removed = loadout.skills.find(skill => skill.name === command.name);
        if (!removed) {
          return this.finish(daemon, request, failure('skill_not_found', 'No Loadout skill named ' + command.name + '.'));
        }
        const skills = loadout.skills.filter(skill => skill.name !== command.name);
        return this.save(daemon, request, {...loadout, skills}, removed);
      }
      case 'add_skill':
        this.options.send(daemon, {type:'loadout.resolve', seq:1, request, url:command.url});
        return;
      default:
        this.options.send(daemon, {type:'remote.request', seq:1, request, agent, command});
    }
  }

  // Called in the same transaction as the daemon acknowledgement. A replay cannot save twice.
  resolved(daemon: string, request: string, result: Resolution): void {
    const row = this.oauth.one<{loadout_base:number}>(
      `SELECT loadout_base FROM mcp_requests WHERE delivery = ? AND daemon = ? AND loadout_base IS NOT NULL
       AND result IS NULL AND created > ?`, request, daemon, Date.now() - REMOTE_RETENTION_MS);
    if (!row) return;
    if (!result.ok) return this.finish(daemon, request, failure('resolve_failed', result.error));
    const loadout = this.options.loadout(daemon);
    if (loadout.revision !== row.loadout_base) {
      return this.finish(daemon, request, failure('revision_conflict', 'Loadout changed while resolving. Review it and retry with a new request_id.'));
    }
    if (loadout.skills.some(skill => skill.name === result.skill.name)) {
      return this.finish(daemon, request, failure('duplicate_skill', 'Loadout already has a skill named ' + result.skill.name + '.'));
    }
    this.save(daemon, request, {...loadout, skills:[...loadout.skills, result.skill]}, result.skill);
  }

  private save(daemon: string, request: string, {revision, ...body}: Loadout, skill: LoadoutSkill): void {
    const saved = this.options.saveLoadout(daemon, revision, body, []);
    this.finish(daemon, request, saved.status === 200
      ? {ok:true, result:{revision:saved.revision, skill}}
      : failure(saved.status === 409 ? 'revision_conflict' : 'save_failed', saved.error));
  }
  async fetch(request:Request):Promise<Response> {
    const url=new URL(request.url);
    if(url.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname))return json({error:'HTTPS is required'},400);
    if(url.pathname!=='/mcp')return this.oauth.fetch(request);
    const origin=request.headers.get('origin');
    if(origin!==null&&origin!==url.origin)return json({error:'Origin not allowed'},403);
    const token=bearer(request),grant=token?await this.oauth.access(token,url.origin+'/mcp'):null;
    if(!grant)return json({error:'A connector access token is required.'},401,{'www-authenticate':`Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp", scope="pitwall:read pitwall:jobs"`});
    if(request.method!=='POST')return new Response(null,{status:405,headers:{allow:'POST'}});
    const accept=request.headers.get('accept')??'';
    if(!accept.includes('*/*')&&(!accept.includes('application/json')||!accept.includes('text/event-stream')))return json({error:'Accept application/json and text/event-stream'},406);
    if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return json({error:'Use application/json'},415);
    const version=request.headers.get('mcp-protocol-version');
    if(version&&!protocols.includes(version))return json({error:'Unsupported MCP protocol version'},400);
    const raw=await this.body(request);if(raw instanceof Response)return raw;
    const packet=Packet.safeParse(raw);if(!packet.success)return json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid JSON-RPC request'}},400);
    const {id,method,params}=packet.data;
    if(id===undefined)return new Response(null,{status:202});
    const reply=(result:unknown)=>json({jsonrpc:'2.0',id,result});
    const fail=(code:number,message:string)=>json({jsonrpc:'2.0',id,error:{code,message}});
    if(method==='initialize')return reply({protocolVersion:protocols.includes(String(params?.protocolVersion))?params!.protocolVersion:protocols[0],capabilities:{tools:{},resources:{}},serverInfo:{name:'pitwall',version:'0.0.0'},instructions:'Pitwall operates on the one computer you approved. Start jobs with a stable request_id, then check status. Replies and status include a job URL. Full transcripts remain on the computer.'});
    if(method==='ping')return reply({});
    if(method==='tools/list') {
      const tools=[...schemas].filter(([op])=>hasScope(grant,scopeFor(op))).map(([op,schema])=>({
        name:'pitwall_'+op,
        description:descriptions[op],
        inputSchema:inputSchema(schema,op),
        annotations:{readOnlyHint:!mutation(op),destructiveHint:['stop','disallow','remove_skill'].includes(op),idempotentHint:true,openWorldHint:true},
        ...jobCardMeta(op),
      }));
      tools.push({
        name:'pitwall_request_status',
        description:'Read the result of a pending command using its request_id.',
        inputSchema:z.toJSONSchema(RemoteRequestStatus,{target:'draft-7'}),
        annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
        _meta:{ui:pollingToolUi},
      });
      return reply({tools});
    }
    if(method==='resources/list')return reply({resources:[{uri:appUri,name:'Pitwall job',mimeType:'text/html;profile=mcp-app'}]});
    if(method==='resources/read')return params?.uri===appUri?reply({contents:[{uri:appUri,mimeType:'text/html;profile=mcp-app',text:app(url.origin),_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]}}}}]}):fail(-32602,'Unknown resource');
    if(method!=='tools/call')return fail(-32601,'Method not found');
    const parsed=Call.safeParse(params);if(!parsed.success)return fail(-32602,'Invalid tool call');
    this.cleanup();
    const call=parsed.data;
    const args=Args.safeParse(call.arguments);if(!args.success)return fail(-32602,'Use a UUID request_id');
    if(call.name==='pitwall_request_status') {
      const status = RemoteRequestStatus.safeParse(call.arguments);
      if (!status.success) return fail(-32602,'Pass a request_id and optional agent');
      return reply(this.result(grant,status.data.request_id,url.origin,status.data.agent));
    }
    if(!call.name.startsWith('pitwall_'))return fail(-32602,'Unknown tool');
    const op=call.name.replace(/^pitwall_/,'') as Command['op'];
    const parsedCommand=Command.safeParse({ ...call.arguments,op });
    if(!parsedCommand.success)return fail(-32602,'Unknown tool or invalid arguments');
    if(!hasScope(grant,scopeFor(op)))return json({error:'Additional connector permission is required.'},403,{'www-authenticate':`Bearer error="insufficient_scope", scope="${scopeFor(op)}", resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`});
    if(mutation(op)&&!args.data.request_id)return fail(-32602,'A stable request_id UUID is required for mutations');
    const requestId=args.data.request_id??crypto.randomUUID();
    const command=JSON.stringify(parsedCommand.data);
    const fingerprint = await this.#fingerprint(requestId, command);
    if (!this.oauth.grant(grant.id)) return fail(-32001,'Connector access revoked');
    const existing=this.oauth.one<{grant_id:string;fingerprint:string}>('SELECT grant_id,fingerprint FROM mcp_requests WHERE id = ?',requestId);
    if(existing&&(existing.grant_id!==grant.id||existing.fingerprint!==fingerprint))return fail(-32602,'Request id already used for another command');
    if(!existing) {
      if(op !== 'skills' && !this.options.computers().some(d=>d.id===grant.daemon&&d.connected))return reply({isError:true,content:[{type:'text',text:'Computer offline. Reconnect before making this request.'}]});
      const agent='connector:'+grant.id;
      // A client may reuse an expired ID while the previous result is still in transit.
      const delivery = crypto.randomUUID();
      const first = this.nextExpiry() === undefined;
      const loadout = op === 'add_skill' ? this.options.loadout(grant.daemon) : null;
      this.options.sql.exec(
        'INSERT INTO mcp_requests (id,grant_id,daemon,agent,command,created,delivery,fingerprint,loadout_base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        requestId, grant.id, grant.daemon, agent, command, Date.now(), delivery, fingerprint, loadout?.revision ?? null);
      if (loadout && loadout.skills.length >= MAX_SKILLS) {
        this.finish(grant.daemon, delivery, failure('loadout_full', `Loadout is full. Remove a skill first (limit ${MAX_SKILLS}).`));
      } else {
        this.dispatch(grant.daemon, delivery, agent, parsedCommand.data);
      }
      if (first) await this.options.schedule();
    }
    for(let i=0;i<60;i++) {
      if(!this.oauth.grant(grant.id))return fail(-32001,'Connector access revoked');
      const row=this.oauth.one<{result:string|null}>('SELECT result FROM mcp_requests WHERE id = ? AND grant_id = ?',requestId,grant.id);
      if(!row || row.result!==null)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    return reply(this.result(grant,requestId,url.origin,"agent" in parsedCommand.data ? parsedCommand.data.agent : undefined));
  }
  result(grant:Grant,id:string,origin:string,agent?:string):unknown {
    const row=this.oauth.one<{result:string|null;daemon:string;op:string;worker:string|null}>(
      `SELECT result,daemon,command ->> '$.op' AS op,command ->> '$.worker' AS worker FROM mcp_requests WHERE id = ? AND grant_id = ? AND created > ?
       AND coalesce(command ->> '$.agent',agent) = ?`, id,grant.id,Date.now() - REMOTE_RETENTION_MS,agent ?? 'connector:'+grant.id);
    if(!row)return {isError:true,content:[{type:'text',text:'Request not found.'}]};
    const result=row.result?RemoteResult.parse(JSON.parse(row.result)):null;
    const value=result?.ok?result.result:null;
    const job=typeof value==='object'&&value!==null&&'job_id' in value&&typeof value.job_id==='string'?value.job_id:undefined;
    const skillTool = ['skills','add_skill','remove_skill'].includes(row.op);
    const link=skillTool ? origin+'/loadout?'+new URLSearchParams({daemon:row.daemon}) : job?origin+'/job?'+new URLSearchParams({daemon:row.daemon,job}):undefined;
    const response={request_id:id,agent,status:result?'done':'pending',...(result?{result}:{}),...(link?{url:link}:{})};
    // Read current usage even for pending calls and cached mutation receipts.
    const warning = ['run','status','reply','stop','inbox','thread'].includes(row.op)
      ? usageWarning(
          this.options.sql.exec<{data:string}>('SELECT data FROM workers WHERE daemon = ?', row.daemon)
            .toArray().map(({data}) => Worker.parse(JSON.parse(data))),
          new Date(), row.op === 'run' ? row.worker ?? undefined : undefined)
      : undefined;
    const structuredContent = warning ? {...response, usage_warning: warning} : response;
    const text = (warning ? warning.message + '\n' : '') + JSON.stringify(response) + (link ? (skillTool ? '\nOpen Loadout: ' : '\nOpen job: ') + link : '');
    return {isError:result?.ok===false, structuredContent, content:[{type:'text', text}]};
  }
  async body(request:Request):Promise<unknown|Response> {
    const reader=request.body?.getReader();if(!reader)return null;const parts:Uint8Array[]=[];let size=0;
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>128_000){await reader.cancel();return json({error:'Request too large'},413)}parts.push(part.value)}
    const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length}
    try{return JSON.parse(new TextDecoder().decode(bytes))}catch{return json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}},400)}
  }
}

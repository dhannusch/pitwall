import { z } from "zod";
import { RemoteRequest, RemoteResult, type RemoteResult as Result } from "@pitwall/protocol";
import { bearer, json } from "../util.ts";
import { OAuth, type Grant } from "./oauth.ts";

const protocols = ['2025-11-25','2025-06-18','2025-03-26'];
const descriptions: Record<RemoteRequest['op'],string> = {
  run:'Start a worker job on the approved computer. Return immediately, then poll status. Use a new request_id UUID for each new job and reuse it for retries.',
  status:'Read one job or list jobs on the approved computer.', reply:'Answer or steer a job. Use a stable request_id UUID to retry safely.',
  stop:'Stop a job on the approved computer. Use a stable request_id UUID for retries.', usage:'Read worker login state, plan capacity, and automatic worker selection. Includes GitHub CLI login status when known.',
  inbox:'Read messages for this connector, after an optional cursor.', thread:'Read a job thread on the approved computer.',
  roots:'List allowed folders on the approved computer.', allow:'Allow a folder. Requires the separate folder-management permission and a stable request_id.', disallow:'Remove a folder from the allowed list. Requires folder-management permission and a stable request_id.',
};
const scopeFor = (op: RemoteRequest['op']) => ['run','reply','stop'].includes(op) ? 'pitwall:jobs' : ['allow','disallow'].includes(op) ? 'pitwall:folders' : 'pitwall:read';
const mutation = (op: string) => ['run','reply','stop','allow','disallow'].includes(op);
const schemas = new Map(RemoteRequest.options.map(schema=>[schema.shape.op.value,schema]));
const inputSchema = (schema: z.ZodObject, op: string) => {
  const shape: Record<string,z.ZodType> = {...schema.shape}; delete shape.op;
  shape.request_id = mutation(op) ? z.uuid() : z.uuid().optional();
  return z.toJSONSchema(z.object(shape),{target:'draft-7'});
};
const hasScope = (grant: Grant, scope: string) => grant.scope.split(' ').includes(scope);
const Packet = z.object({jsonrpc:z.literal('2.0'),id:z.union([z.string().max(200),z.number().finite()]).optional(),method:z.string().max(100),params:z.record(z.string(),z.unknown()).optional()});
const Call = z.object({name:z.string(),arguments:z.record(z.string(),z.unknown()).default({})});
const Args = z.object({request_id:z.uuid().optional()});
const schema = `CREATE TABLE IF NOT EXISTS mcp_requests (id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, daemon TEXT NOT NULL, agent TEXT NOT NULL, command TEXT NOT NULL, result TEXT, created INTEGER NOT NULL) STRICT;`;
const appUri = 'ui://pitwall/job.html';
const app = `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.5 system-ui;margin:20px;color:light-dark(#202633,#eee);color-scheme:light dark}h2{font-size:18px;margin:8px 0}p{overflow-wrap:anywhere}a{color:light-dark(#364fc0,#bbc4ff)}ul{padding-left:18px;overflow-wrap:anywhere}#state{font-size:12px;text-transform:capitalize;opacity:.7}</style></head><body><p id="state">Waiting for result</p><h2 id="title">Pitwall</h2><p id="summary"></p><ul id="files"></ul><a id="link" target="_blank" rel="noopener noreferrer" hidden>Open job in Pitwall</a><script>addEventListener('message',event=>{if(event.source!==parent)return;const m=event.data;if(m?.method==='ui/notifications/tool-result'){const data=m.params?.structuredContent;const job=data?.result?.result;document.getElementById('state').textContent=job?.state?.replaceAll('-',' ')||data?.status||'Result';document.getElementById('title').textContent=job?.task||'Pitwall';document.getElementById('summary').textContent=job?.result?.summary||job?.activity?.line||data?.result?.error?.message||(Array.isArray(job?.jobs)?job.jobs.length+' jobs on this computer':data?.status==='pending'?'The request is still running. Check its status to continue.':'Request finished.');const files=document.getElementById('files');files.replaceChildren();for(const file of job?.result?.files||[]){const li=document.createElement('li');li.textContent=file;files.append(li)}if(data?.url){try{const u=new URL(data.url);if(u.protocol==='https:'||u.hostname==='127.0.0.1'){const a=document.getElementById('link');a.href=u.href;a.hidden=false}}catch{}}}if(m?.id===1&&m.result)parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized'},'*')});parent.postMessage({jsonrpc:'2.0',id:1,method:'ui/initialize',params:{appInfo:{name:'Pitwall',version:'0.0.0'},appCapabilities:{},protocolVersion:'2026-01-26'}},'*');</script></body></html>`;

type Options = ConstructorParameters<typeof OAuth>[0] & { send: (daemon:string,message:unknown)=>boolean };
export class Mcp {
  readonly oauth: OAuth; readonly options: Options;
  constructor(options: Options) { this.options=options;this.oauth=new OAuth(options);options.sql.exec(schema); }
  receive(daemon:string,request:string,result:Result):void { this.options.sql.exec('UPDATE mcp_requests SET result = ? WHERE id = ? AND daemon = ? AND result IS NULL',JSON.stringify(result),request,daemon); }
  reconnect(daemon:string):void {
    for(const row of this.options.sql.exec<{id:string;agent:string;command:string}>('SELECT r.id,r.agent,r.command FROM mcp_requests r JOIN mcp_grants g ON g.id = r.grant_id WHERE r.daemon = ? AND r.result IS NULL AND g.revoked = 0',daemon).toArray()) this.options.send(daemon,{type:'remote.request',seq:1,request:row.id,agent:row.agent,command:JSON.parse(row.command)});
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
    if(method==='tools/list')return reply({tools:[...schemas].filter(([op])=>hasScope(grant,scopeFor(op))).map(([op,schema])=>({name:'pitwall_'+op,description:descriptions[op],inputSchema:inputSchema(schema,op),annotations:{readOnlyHint:!mutation(op),destructiveHint:['stop','disallow'].includes(op),idempotentHint:true,openWorldHint:true},_meta:{ui:{resourceUri:appUri}}})).concat([{name:'pitwall_request_status',description:'Read the result of a pending command using its request_id.',inputSchema:z.toJSONSchema(z.object({request_id:z.uuid()}),{target:'draft-7'}),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},_meta:{ui:{resourceUri:appUri}}}])});
    if(method==='resources/list')return reply({resources:[{uri:appUri,name:'Pitwall job',mimeType:'text/html;profile=mcp-app'}]});
    if(method==='resources/read')return params?.uri===appUri?reply({contents:[{uri:appUri,mimeType:'text/html;profile=mcp-app',text:app,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]}}}}]}):fail(-32602,'Unknown resource');
    if(method!=='tools/call')return fail(-32601,'Method not found');
    const parsed=Call.safeParse(params);if(!parsed.success)return fail(-32602,'Invalid tool call');
    const call=parsed.data;
    const args=Args.safeParse(call.arguments);if(!args.success)return fail(-32602,'Use a UUID request_id');
    if(call.name==='pitwall_request_status') {
      if(!args.data.request_id)return fail(-32602,'Pass request_id');
      return reply(this.result(grant,args.data.request_id,url.origin));
    }
    if(!call.name.startsWith('pitwall_'))return fail(-32602,'Unknown tool');
    const op=call.name.replace(/^pitwall_/,'') as RemoteRequest['op'];
    const parsedCommand=RemoteRequest.safeParse({ ...call.arguments,op });
    if(!parsedCommand.success)return fail(-32602,'Unknown tool or invalid arguments');
    if(!hasScope(grant,scopeFor(op)))return json({error:'Additional connector permission is required.'},403,{'www-authenticate':`Bearer error="insufficient_scope", scope="${scopeFor(op)}", resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`});
    if(mutation(op)&&!args.data.request_id)return fail(-32602,'A stable request_id UUID is required for mutations');
    const requestId=args.data.request_id??crypto.randomUUID();
    const command=JSON.stringify(parsedCommand.data);
    const existing=this.oauth.one<{grant_id:string;command:string}>('SELECT grant_id,command FROM mcp_requests WHERE id = ?',requestId);
    if(existing&&(existing.grant_id!==grant.id||existing.command!==command))return fail(-32602,'Request id already used for another command');
    if(!existing) {
      if(!this.options.computers().some(d=>d.id===grant.daemon&&d.connected))return reply({isError:true,content:[{type:'text',text:'Computer offline. Reconnect before making this request.'}]});
      const agent='connector:'+grant.id;
      this.options.sql.exec('INSERT INTO mcp_requests (id,grant_id,daemon,agent,command,created) VALUES (?, ?, ?, ?, ?, ?)',requestId,grant.id,grant.daemon,agent,command,Date.now());
      this.options.send(grant.daemon,{type:'remote.request',seq:1,request:requestId,agent,command:parsedCommand.data});
    }
    for(let i=0;i<60;i++) {
      if(!this.oauth.grant(grant.id))return fail(-32001,'Connector access revoked');
      const done=this.oauth.one<{result:string|null}>('SELECT result FROM mcp_requests WHERE id = ?',requestId)?.result;
      if(done!==null&&done!==undefined)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    return reply(this.result(grant,requestId,url.origin));
  }
  result(grant:Grant,id:string,origin:string):unknown {
    const row=this.oauth.one<{result:string|null;daemon:string}>('SELECT result,daemon FROM mcp_requests WHERE id = ? AND grant_id = ?',id,grant.id);
    if(!row)return {isError:true,content:[{type:'text',text:'Request not found.'}]};
    const result=row.result?RemoteResult.parse(JSON.parse(row.result)):null;
    const value=result?.ok?result.result:null;
    const job=typeof value==='object'&&value!==null&&'job_id' in value&&typeof value.job_id==='string'?value.job_id:undefined;
    const link=job?origin+'/job?'+new URLSearchParams({daemon:row.daemon,job}):undefined;
    const structuredContent={request_id:id,status:result?'done':'pending',...(result?{result}:{}),...(link?{url:link}:{})};
    return {isError:result?.ok===false,structuredContent,content:[{type:'text',text:JSON.stringify(structuredContent)+(link?'\nOpen job: '+link:'')}]};
  }
  async body(request:Request):Promise<unknown|Response> {
    const reader=request.body?.getReader();if(!reader)return null;const parts:Uint8Array[]=[];let size=0;
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>128_000){await reader.cancel();return json({error:'Request too large'},413)}parts.push(part.value)}
    const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length}
    try{return JSON.parse(new TextDecoder().decode(bytes))}catch{return json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}},400)}
  }
}

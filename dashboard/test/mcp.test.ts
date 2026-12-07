import { createHash } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { openLink,ownerStorage,pairDaemon,signIn,startDashboard,type Dashboard } from './harness.ts';
let dashboard:Dashboard,origin:string,cookie:string;
beforeAll(async()=>{dashboard=await startDashboard();origin=dashboard.origin;cookie=await signIn(origin)});
afterAll(()=>dashboard?.server.close());
const verifier='a'.repeat(64), challenge=createHash('sha256').update(verifier).digest('base64url');
const callback='https://client.example/callback';
const form=(path:string,body:Record<string,string>,headers:Record<string,string>={})=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(body)});
async function authorize(daemon:string,scope='pitwall:read pitwall:jobs',folder=false){
  const registration=await fetch(origin+'/oauth/register',{method:'POST',body:JSON.stringify({client_name:'Test connector',redirect_uris:[callback],token_endpoint_auth_method:'none'}),headers:{'content-type':'application/json'}}).then(r=>r.json()) as {client_id:string};
  const params=new URLSearchParams({client_id:registration.client_id,redirect_uri:callback,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource:origin+'/mcp',scope,state:'client-state'});
  const consent=await fetch(origin+'/oauth/authorize?'+params,{headers:{cookie}});expect(consent.status).toBe(200);expect(consent.headers.get('content-security-policy')).toContain("form-action 'self' https://client.example;");
  const html=await consent.text();const csrf=/name="consent" value="([^"]+)"/.exec(html)![1]!;
  const approval=await form('/oauth/authorize',{consent:csrf,daemon,decision:'allow','pitwall:read':'yes','pitwall:jobs':'yes',...(folder?{'pitwall:folders':'yes'}:{})},{cookie,origin});
  expect(approval.status).toBe(303);const url=new URL(approval.headers.get('location')!);expect(url.searchParams.get('state')).toBe('client-state');
  return {client:registration.client_id,code:url.searchParams.get('code')!,csrf,html};
}
const exchange=(client:string,code:string,overrides:Record<string,string>={})=>form('/oauth/token',{grant_type:'authorization_code',client_id:client,resource:origin+'/mcp',redirect_uri:callback,code_verifier:verifier,code,...overrides});
async function connect(daemon:string,scope?:string){const auth=await authorize(daemon,scope);const tokens=await (await exchange(auth.client,auth.code)).json() as {access_token:string;refresh_token:string};return {...tokens,...auth};}
const rpc=(token:string,method:string,params:unknown={},extra:Record<string,string>={})=>fetch(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream',...extra},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});

describe('OAuth connector boundary',()=>{
  it('discovers OAuth without accepting daemon keys or browser sessions as connector access',async()=>{
    const metadata=await fetch(origin+'/.well-known/oauth-protected-resource/mcp').then(r=>r.json());expect(metadata).toMatchObject({resource:origin+'/mcp',authorization_servers:[origin]});
    const auth=await fetch(origin+'/.well-known/oauth-authorization-server').then(r=>r.json());expect(auth).toMatchObject({code_challenge_methods_supported:['S256']});
    const {key}=await pairDaemon(origin,cookie);
    expect((await rpc(key,'initialize')).status).toBe(401);
    const noToken=await fetch(origin+'/mcp',{headers:{cookie}});expect(noToken.status).toBe(401);expect(noToken.headers.get('www-authenticate')).toContain('resource_metadata');
    for(const uri of ['javascript:alert(1)','https://user:pass@example.com/cb','https://example.com/#fragment','http://example.com/cb'])expect((await fetch(origin+'/oauth/register',{method:'POST',body:JSON.stringify({client_name:'Bad',redirect_uris:[uri]})})).status).toBe(400);
  });
  it('binds single-use codes to the client, redirect, resource and PKCE, and stores only token hashes',async()=>{
    const {daemonId}=await pairDaemon(origin,cookie);const auth=await authorize(daemonId);
    expect((await exchange(auth.client,auth.code,{code_verifier:'z'.repeat(64)})).status).toBe(400);
    expect((await exchange(auth.client,auth.code,{resource:'https://elsewhere.example/mcp'})).status).toBe(400);
    expect((await exchange(auth.client,auth.code,{redirect_uri:'https://elsewhere.example/callback'})).status).toBe(400);
    const issued=await exchange(auth.client,auth.code);expect(issued.status).toBe(200);expect(issued.headers.get('cache-control')).toContain('no-store');
    const tokens=await issued.json() as {access_token:string;refresh_token:string};
    expect((await exchange(auth.client,auth.code)).status).toBe(400);
    const stored=await (await ownerStorage(dashboard)).exec('SELECT * FROM mcp_tokens');
    expect(JSON.stringify(stored)).not.toContain(tokens.access_token);expect(JSON.stringify(stored)).not.toContain(tokens.refresh_token);
    expect((await rpc(tokens.access_token,'initialize',{protocolVersion:'2025-11-25'})).status).toBe(200);
    expect((await rpc(tokens.access_token,'ping',{}, {origin:'https://evil.example'})).status).toBe(403);
  });
  it('rotates refresh tokens and revokes a connection from the owner page',async()=>{
    const {daemonId}=await pairDaemon(origin,cookie);const auth=await connect(daemonId);
    const refresh=()=>form('/oauth/token',{grant_type:'refresh_token',client_id:auth.client,resource:origin+'/mcp',refresh_token:auth.refresh_token});
    const refreshed=await refresh();expect(refreshed.status).toBe(200);const next=await refreshed.json() as {access_token:string};expect((await rpc(next.access_token,'ping')).status).toBe(200);expect((await refresh()).status).toBe(400);expect((await rpc(next.access_token,'ping')).status).toBe(401);
    const grants=await (await ownerStorage(dashboard)).exec<{id:string}>('SELECT id FROM mcp_grants WHERE client = ?',auth.client);
    expect((await form('/connectors',{grant:grants[0]!.id},{cookie,origin:'https://evil.example'})).status).toBe(403);
    expect((await form('/connectors',{grant:grants[0]!.id},{cookie,origin})).status).toBe(200);
    expect((await rpc(auth.access_token,'ping')).status).toBe(401);expect((await rpc(next.access_token,'ping')).status).toBe(401);
  });
  it('requires owner consent, enforces its session binding and protects folder management by default',async()=>{
    const {daemonId}=await pairDaemon(origin,cookie);const auth=await authorize(daemonId,'pitwall:read pitwall:jobs pitwall:folders');
    const minimal=new URLSearchParams({client_id:auth.client,redirect_uri:callback,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource:origin+'/mcp',scope:'pitwall:jobs'});
    expect((await fetch(origin+'/oauth/authorize?'+minimal,{headers:{cookie}})).status).toBe(400);
    minimal.set('scope','pitwall:read pitwall:jobs');
    const another=await fetch(origin+'/oauth/authorize?'+minimal,{headers:{cookie}}).then(r=>r.text());
    const held=/name="consent" value="([^"]+)"/.exec(another)![1]!;
    expect((await form('/oauth/authorize',{consent:held,daemon:daemonId,decision:'allow','pitwall:jobs':'yes'},{cookie,origin})).status).toBe(400);
    expect(auth.html).toContain('Change which folders');expect(auth.html).not.toContain('name="pitwall:folders" value="yes" checked');
    expect((await form('/oauth/authorize',{consent:auth.csrf,daemon:daemonId,decision:'allow'},{cookie,origin})).status).toBe(400);
    const tokens=await (await exchange(auth.client,auth.code)).json() as {access_token:string};
    const tools=await (await rpc(tokens.access_token,'tools/list')).json() as {result:{tools:{name:string}[]}};
    expect(tools.result.tools.some(t=>t.name==='pitwall_run')).toBe(true);expect(tools.result.tools.some(t=>t.name==='pitwall_allow')).toBe(false);
    expect((await rpc(tokens.access_token,'tools/call',{name:'pitwall_allow',arguments:{path:'/tmp',request_id:crypto.randomUUID()}})).status).toBe(403);
    expect((await fetch(origin+'/oauth/authorize?client_id=unregistered',{headers:{cookie}})).status).toBe(400);
    const signedOut=await fetch(origin+'/oauth/authorize?client_id=unregistered');expect(signedOut.status).toBe(401);expect(signedOut.headers.get('content-security-policy')).toContain("form-action 'self';");
    const normal=await fetch(origin+'/connectors',{headers:{cookie}});expect(normal.headers.get('content-security-policy')).toContain("form-action 'self';");
  });
});

describe('MCP command routing',()=>{
  it('returns usage with and without GitHub login status', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    try {
      const auth = await connect(daemonId, 'pitwall:read');
      const usage = {workers: [], auto: null};
      const replies = [usage, {...usage, integrations: {github: {login: 'missing'}}}];
      for (const [index, value] of replies.entries()) {
        const request_id = crypto.randomUUID();
        const pending = rpc(auth.access_token, 'tools/call', {name: 'pitwall_usage', arguments: {request_id}});
        expect(await link.next()).toMatchObject({type: 'remote.request', request: request_id, command: {op: 'usage'}});
        const result = {ok: true, result: value};
        link.send({type: 'remote.result', seq: index + 1, request: request_id, result});
        await link.next();
        expect(await (await pending).json()).toHaveProperty('result.structuredContent.result', result);
      }
    } finally {
      await link.close();
    }
  });
  it('routes one mutation to its approved computer, retries safely, and supplies card and text fallback',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();const auth=await connect(daemonId);
    const request_id=crypto.randomUUID(),args={name:'pitwall_run',arguments:{task:'tiny task',worker:'codex',request_id}};
    const pending=rpc(auth.access_token,'tools/call',args);
    const message=await link.next() as {request:string;agent:string};expect(message).toMatchObject({type:'remote.request',request:request_id,command:{op:'run',task:'tiny task',worker:'codex'}});expect(message.agent).toMatch(/^connector:/);
    link.send({type:'remote.result',seq:1,request:request_id,result:{ok:true,result:{job_id:'job-live',state:'submitted'}}});await link.next();
    const response=await (await pending).json() as {result:{structuredContent:{url:string};content:{text:string}[]}};
    expect(response.result.structuredContent.url).toContain('daemon='+daemonId);expect(response.result.content[0]!.text).toContain('Open job:');
    const retry=await (await rpc(auth.access_token,'tools/call',args)).json();expect(retry).toEqual(response);
    const conflict=await (await rpc(auth.access_token,'tools/call',{...args,arguments:{...args.arguments,task:'different'}})).json();expect(conflict).toHaveProperty('error');
    const noId=await (await rpc(auth.access_token,'tools/call',{name:'pitwall_run',arguments:{task:'new'}})).json();expect(noId).toHaveProperty('error');
    const resource=await (await rpc(auth.access_token,'resources/read',{uri:'ui://pitwall/job.html'})).json();expect(resource).toMatchObject({result:{contents:[{mimeType:'text/html;profile=mcp-app'}]}});
    await link.close();
  });
  it('does not redeliver unresolved commands after the owner revokes their grant',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();const auth=await connect(daemonId);
    const id=crypto.randomUUID();const pending=rpc(auth.access_token,'tools/call',{name:'pitwall_stop',arguments:{job:'job-a',request_id:id}});await link.next();await link.close();
    const grants=await (await ownerStorage(dashboard)).exec<{id:string}>('SELECT id FROM mcp_grants WHERE client = ?',auth.client);
    await form('/connectors',{grant:grants[0]!.id},{cookie,origin});
    const again=await openLink(origin,key);expect(await again.next()).toMatchObject({type:'ack'});
    again.send({type:'hello',seq:1,daemonId,version:'0.0.0',workers:[]});expect(await again.next()).toEqual({type:'ack',upTo:1});
    expect(await (await pending).json()).toHaveProperty('error');await again.close();
  });
  it('redelivers an unresolved command on reconnect with the same id and never accepts another computer result',async()=>{
    const a=await pairDaemon(origin,cookie),b=await pairDaemon(origin,cookie);const link=await openLink(origin,a.key);await link.next();const other=await openLink(origin,b.key);await other.next();const auth=await connect(a.daemonId);
    const id=crypto.randomUUID();const pending=rpc(auth.access_token,'tools/call',{name:'pitwall_stop',arguments:{job:'job-a',request_id:id}});await link.next();
    other.send({type:'remote.result',seq:1,request:id,result:{ok:true,result:'wrong computer'}});await other.next();await link.close();
    const again=await openLink(origin,a.key);await again.next();expect(await again.next()).toMatchObject({type:'remote.request',request:id});
    again.send({type:'remote.result',seq:1,request:id,result:{ok:true,result:'stopped'}});await again.next();const response=await (await pending).json();expect(JSON.stringify(response)).toContain('stopped');expect(JSON.stringify(response)).not.toContain('wrong computer');
    await again.close();await other.close();
  });
});

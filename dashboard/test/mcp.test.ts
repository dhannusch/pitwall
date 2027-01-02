import { createHash } from 'node:crypto';
import { afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import { openLink,ownerStorage,pairDaemon,signIn,startDashboard,type Dashboard } from './harness.ts';
import { z } from 'zod';
import { runCard } from './mcp-card.ts';
import { app } from '../src/mcp/card.ts';

let dashboard:Dashboard,origin:string,cookie:string;
beforeAll(async()=>{dashboard=await startDashboard();origin=dashboard.origin;cookie=await signIn(origin)});
afterAll(()=>dashboard?.server.close());
const verifier='a'.repeat(64), challenge=createHash('sha256').update(verifier).digest('base64url');
const callback='https://client.example/callback';
const form=(path:string,body:Record<string,string>,headers:Record<string,string>={})=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(body)});
async function authorize(daemon:string,scope?:string,folder=false,loadout=false){
  const registration=await fetch(origin+'/oauth/register',{method:'POST',body:JSON.stringify({client_name:'Test connector',redirect_uris:[callback],token_endpoint_auth_method:'none'}),headers:{'content-type':'application/json'}}).then(r=>r.json()) as {client_id:string};
  const params=new URLSearchParams({client_id:registration.client_id,redirect_uri:callback,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource:origin+'/mcp',state:'client-state'});
  if (scope !== undefined) params.set('scope', scope);
  const consent=await fetch(origin+'/oauth/authorize?'+params,{headers:{cookie}});expect(consent.status).toBe(200);expect(consent.headers.get('content-security-policy')).toContain("form-action 'self' https://client.example;");
  const html=await consent.text();const csrf=/name="consent" value="([^"]+)"/.exec(html)![1]!;
  const choices: Record<string,string> = {};
  for (const [, name, attributes] of html.matchAll(/<input type="checkbox" name="([^"]+)"([^>]*)>/g)) {
    if (attributes!.includes('checked')) choices[name!] = 'yes';
  }
  if (folder) choices['pitwall:folders'] = 'yes';
  if (loadout) choices['pitwall:loadout'] = 'yes';
  const approval=await form('/oauth/authorize',{consent:csrf,daemon,decision:'allow',...choices},{cookie,origin});
  expect(approval.status).toBe(303);const url=new URL(approval.headers.get('location')!);expect(url.searchParams.get('state')).toBe('client-state');
  return {client:registration.client_id,code:url.searchParams.get('code')!,csrf,html};
}
const exchange=(client:string,code:string,overrides:Record<string,string>={})=>form('/oauth/token',{grant_type:'authorization_code',client_id:client,resource:origin+'/mcp',redirect_uri:callback,code_verifier:verifier,code,...overrides});
async function connect(daemon:string,scope?:string,loadout=false){const auth=await authorize(daemon,scope,false,loadout);const tokens=await (await exchange(auth.client,auth.code)).json() as {access_token:string;refresh_token:string};return {...tokens,...auth};}
const rpc=(token:string,method:string,params:unknown={},extra:Record<string,string>={})=>fetch(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream',...extra},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});

const tools = async (token:string) => {
  const list = await (await rpc(token, 'tools/list')).json() as {result:{tools:{name:string}[]}};
  return list.result.tools.map(tool => tool.name);
};

describe('OAuth connector boundary',()=>{
  it('discovers OAuth without accepting daemon keys or browser sessions as connector access',async()=>{
    const metadata=await fetch(origin+'/.well-known/oauth-protected-resource/mcp').then(r=>r.json());expect(metadata).toMatchObject({resource:origin+'/mcp',authorization_servers:[origin]});
    const auth=await fetch(origin+'/.well-known/oauth-authorization-server').then(r=>r.json());expect(auth).toMatchObject({code_challenge_methods_supported:['S256']});
    for (const discovery of [metadata, auth]) {
      expect(discovery).toMatchObject({scopes_supported:['pitwall:read','pitwall:jobs','pitwall:folders','pitwall:loadout']});
    }
    const {key}=await pairDaemon(origin,cookie);
    expect((await rpc(key,'initialize')).status).toBe(401);
    const noToken=await fetch(origin+'/mcp',{headers:{cookie}});expect(noToken.status).toBe(401);expect(noToken.headers.get('www-authenticate')).toContain('resource_metadata');
    for(const uri of ['javascript:alert(1)','https://user:pass@example.com/cb','https://example.com/#fragment','http://example.com/cb'])expect((await fetch(origin+'/oauth/register',{method:'POST',body:JSON.stringify({client_name:'Bad',redirect_uris:[uri]})})).status).toBe(400);
  });
  it('offers every permission without a scope parameter and grants only the defaults', async () => {
    const {daemonId} = await pairDaemon(origin, cookie);
    const auth = await connect(daemonId);
    expect(auth.html.match(/<input type="checkbox"[^>]*>/g)).toEqual([
      '<input type="checkbox" name="pitwall:read" value="yes" checked required>',
      '<input type="checkbox" name="pitwall:jobs" value="yes" checked>',
      '<input type="checkbox" name="pitwall:folders" value="yes">',
      '<input type="checkbox" name="pitwall:loadout" value="yes">',
    ]);
    expect(auth).toMatchObject({scope:'pitwall:read pitwall:jobs'});
    const names = await tools(auth.access_token);
    expect(names).toContain('pitwall_run');
    expect(names).not.toContain('pitwall_allow');
    expect(names).not.toContain('pitwall_create_skill');
  });
  it('keeps owner-selected permissions beyond the client request across refresh', async () => {
    const {daemonId} = await pairDaemon(origin, cookie);
    const basics = 'pitwall:read pitwall:jobs';
    const auth = await authorize(daemonId, basics, true, true);
    expect(auth.html).toContain('Change which folders workers may access');
    expect(auth.html).toContain('Change the skills workers get');
    const scope = basics + ' pitwall:folders pitwall:loadout';
    const stored = await (await ownerStorage(dashboard)).exec('SELECT scope FROM mcp_grants WHERE client = ?', auth.client);
    expect(stored).toEqual([{scope}]);
    const invalid = await exchange(auth.client, auth.code, {scope:'pitwall:unknown'});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({error:'invalid_scope'});
    const issued = await (await exchange(auth.client, auth.code)).json() as {access_token:string;refresh_token:string};
    const refreshed = await (await form('/oauth/token', {
      grant_type:'refresh_token', client_id:auth.client, resource:origin+'/mcp', refresh_token:issued.refresh_token, scope:basics,
    })).json() as {access_token:string};
    for (const token of [issued, refreshed]) {
      expect(token).toMatchObject({scope});
      expect(await tools(token.access_token)).toEqual(expect.arrayContaining([
        'pitwall_allow','pitwall_add_skill','pitwall_create_skill','pitwall_remove_skill',
      ]));
    }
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
    minimal.set('scope','pitwall:read pitwall:unknown');
    const unknown = await fetch(origin+'/oauth/authorize?'+minimal,{headers:{cookie}});
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({error:'invalid_scope'});
    minimal.set('scope','pitwall:read pitwall:jobs');
    const another=await fetch(origin+'/oauth/authorize?'+minimal,{headers:{cookie}}).then(r=>r.text());
    const held=/name="consent" value="([^"]+)"/.exec(another)![1]!;
    expect((await form('/oauth/authorize',{consent:held,daemon:daemonId,decision:'allow','pitwall:jobs':'yes'},{cookie,origin})).status).toBe(400);
    const forged = await form('/oauth/authorize', {
      consent:held, daemon:daemonId, decision:'allow', 'pitwall:read':'yes', 'pitwall:unknown':'yes',
    }, {cookie,origin});
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({error:'invalid_scope'});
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

describe('Loadout skills over MCP', () => {
  const scope = 'pitwall:read pitwall:loadout';
  const content = '---\nname: pdf\ndescription: Read PDFs\n---\nFollow the private checklist.';
  const authored = {name:'pdf', content, agent:'bot', files:[{path:'refs/list.txt',content:'private extra file'}]};
  const url = 'https://github.com/acme/skills/tree/main/skills/pdf';
  const skill = {
    name:'pdf', description:'Read PDFs', digest:'a'.repeat(64), files:3, bytes:1000,
    source:{repo:'acme/skills', path:'skills/pdf', commit:'b'.repeat(40)},
  };
  const call = async (token:string, name:string, args:object = {}) =>
    (await rpc(token, 'tools/call', {name, arguments:args})).json();
  it('offers writes unchecked and only exposes saved skills to a read grant', async () => {
    const {daemonId} = await pairDaemon(origin, cookie);
    const reader = await connect(daemonId, scope);
    expect(reader).toMatchObject({scope:'pitwall:read'});
    expect(reader.html).toContain('name="pitwall:loadout" value="yes"> Change the skills workers get');
    const names = await tools(reader.access_token);
    expect(names).toContain('pitwall_skills');
    expect(await call(reader.access_token, 'pitwall_skills')).toMatchObject({
      result:{structuredContent:{result:{ok:true, result:{revision:0, skills:[]}}}},
    });
    const writer = await connect(daemonId, scope, true);
    const allowed = await tools(writer.access_token);
    expect(await (await fetch(origin+'/connectors',{headers:{cookie}})).text()).toContain('Change the skills workers get');
    for (const name of ['pitwall_add_skill','pitwall_create_skill','pitwall_remove_skill']) {
      const args = name === 'pitwall_add_skill' ? {url} : name === 'pitwall_create_skill' ? authored : {name:'pdf'};
      expect(names).not.toContain(name);
      expect(allowed).toContain(name);
      expect((await rpc(reader.access_token, 'tools/call', {name,arguments:{...args,request_id:crypto.randomUUID()}})).status).toBe(403);
      expect(await call(writer.access_token, name, args)).toMatchObject({error:{code:-32602}});
    }
    expect(await call(writer.access_token, 'pitwall_add_skill', {
      url:'https://example.com/skills',request_id:crypto.randomUUID(),
    })).toMatchObject({error:{code:-32602}});
  });

  it('creates, updates, restores and removes authored skills without retaining files in receipts', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const {access_token:token} = await connect(daemonId, scope, true);
    const link = await openLink(origin,key);
    await link.next();
    const create = (overrides:object = {}, access = token) => call(access, 'pitwall_create_skill', {
      ...authored, request_id:crypto.randomUUID(), ...overrides,
    });
    try {
      expect(JSON.stringify(await create())).toContain('Update Pitwall');
      link.send({type:'hello',seq:1,daemonId,version:'1',workers:[],features:['authored-skills']});
      expect(await link.next()).toMatchObject({type:'ack'});
      const request_id = crypto.randomUUID();
      const receipt = await create({request_id});
      expect(receipt).toMatchObject({result:{structuredContent:{agent:'bot',result:{ok:true,result:{revision:1,
        skill:{name:'pdf',files:2,digest:expect.stringMatching(/^[a-f0-9]{64}$/),source:{agent:'bot',created:expect.any(String)}}}}}}});
      expect(await link.next()).toMatchObject({type:'loadout.apply',loadout:{revision:1,skills:[{source:{content,files:authored.files}}]}});
      expect(await create({request_id})).toEqual(receipt);
      expect(await create({request_id,content:content+'changed'})).toHaveProperty('error.code',-32602);
      expect(JSON.stringify(await create())).toContain('replace:true');
      expect(JSON.stringify(await create({replace:true,agent:'other'}))).toContain('different_source');
      const other = await connect(daemonId, scope, true);
      expect(JSON.stringify(await create({replace:true}, other.access_token))).toContain('different_source');
      const update = {replace:true,content:content+' updated',request_id:crypto.randomUUID()};
      const updated = await create(update);
      expect(await create(update)).toEqual(updated);
      expect(await link.next()).toMatchObject({loadout:{revision:2,skills:[{source:{content:update.content}}]}});
      const page = await (await fetch(origin+'/loadout?daemon='+daemonId,{headers:{cookie}})).text();
      expect(page).toContain('bot · created');
      expect(page).not.toContain('private checklist');
      const list = await call(token,'pitwall_skills') as {result:{structuredContent:{result:{result:{skills:unknown[]}}}}};
      const save = await fetch(origin+'/api/loadout/save',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},
        body:JSON.stringify({daemon:daemonId,base:2,restore:[],loadout:{instructions:'New rule',mcpServers:[],skills:list.result.structuredContent.result.result.skills}})});
      expect(save.status).toBe(200);
      expect(await link.next()).toMatchObject({loadout:{revision:3,skills:[{source:{content:update.content}}]}});
      const history = await (await fetch(origin+'/connectors',{headers:{cookie}})).text();
      expect(history).toContain('Test connector (bot) updated <strong>pdf</strong>');
      const restore = /name="restore" value="([^"]+)"/.exec(history)![1]!;
      expect((await form('/connectors',{restore},{cookie,origin})).status).toBe(303);
      expect(await link.next()).toMatchObject({loadout:{revision:4,instructions:'New rule',skills:[{source:{content}}]}});
      expect((await form('/connectors',{restore},{cookie,origin})).status).toBe(409);
      await call(token,'pitwall_remove_skill',{agent:'bot',name:'pdf',request_id:crypto.randomUUID()});
      expect(await link.next()).toMatchObject({loadout:{revision:5,skills:[]}});
      const removed = await (await fetch(origin+'/connectors',{headers:{cookie}})).text();
      const undo = /name="restore" value="([^"]+)"/.exec(removed)![1]!;
      expect((await form('/connectors',{restore:undo},{cookie,origin})).status).toBe(303);
      expect(await link.next()).toMatchObject({loadout:{revision:6,skills:[{source:{content}}]}});
      const db = await ownerStorage(dashboard);
      const rows = await db.exec<{command:string;result:string}>('SELECT command,result FROM mcp_requests WHERE daemon = ?',daemonId);
      expect(JSON.stringify(rows)).not.toContain('private');
    } finally { await link.close(); }
  });

  it('rejects invalid authored packages before recording a command', async () => {
    const {daemonId} = await pairDaemon(origin, cookie);
    const {access_token:token} = await connect(daemonId, scope, true);
    const file = (path:string, content='ok') => ({path,content});
    for (const invalid of [
      {name:'../pdf'}, {name:'PDF'}, {name:'other'}, {content:'no header'}, {content:content+'\0'},
      {content:content+'\npassword=example'}, {content:content+'\nPITWALL_ADMIN_KEY=example'}, {content:content+'é'.repeat(8200)},
      ...['/etc/passwd','a/../b','a\\b','C:/x','./file','skill.md','SKILL.md/x'].map(path=>({files:[file(path)]})),
      {content:'---\nname: pdf\n---\nNo description'}, {name:'bad--name', content:content.replace('pdf','bad--name')},
      {files:[file('one'),file('ONE')]}, {files:Array.from({length:9},(_,i)=>file('f'+i))},
      {files:[{...file('link'),kind:'symlink'}]}, {files:[file('a'),file('a/b')]},
      {files:[file('a','Bearer '+'x'.repeat(32))]}, {files:[file('a','x'.repeat(16384)),file('b','y'.repeat(16384))]},
    ]) {
      expect(await call(token,'pitwall_create_skill',{...authored,...invalid,request_id:crypto.randomUUID()})).toHaveProperty('error.code',-32602);
    }
    const db = await ownerStorage(dashboard);
    expect(await db.exec('SELECT id FROM mcp_requests WHERE daemon = ?',daemonId)).toEqual([]);
  });

  it('pins once, lists the saved skill, rejects duplicates and removes by name', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const {access_token:token} = await connect(daemonId, scope, true);
    const link = await openLink(origin,key);
    await link.next();
    try {
      const args = {request_id:crypto.randomUUID(), url, agent:'bot'};
      const added = call(token, 'pitwall_add_skill', args);
      const frame = await link.next() as {request:string};
      expect(frame).toMatchObject({type:'loadout.resolve',url});
      link.send({type:'remote.result',seq:1,request:frame.request,result:{ok:true,result:{}}});
      expect(await link.next()).toEqual({type:'ack',upTo:1});
      link.send({type:'loadout.resolved',seq:2,request:frame.request,result:{ok:true,skill}});
      expect(await link.next()).toMatchObject({type:'loadout.apply',loadout:{revision:1,skills:[skill]}});
      expect(await link.next()).toMatchObject({type:'ack'});
      const receipt = await added;
      const storage = await ownerStorage(dashboard);
      const stored = await storage.exec<{command:string; fingerprint:string; loadout_base:number|null}>(
        'SELECT command, fingerprint, loadout_base FROM mcp_requests WHERE id = ?', args.request_id);
      expect(stored).toMatchObject([{fingerprint:expect.any(String), loadout_base:null}]);
      expect(JSON.parse(stored[0]!.command)).toEqual({op:'add_skill',agent:'bot',worker:null});
      expect(await call(token,'pitwall_add_skill',{...args,url:url+'/other'})).toHaveProperty('error.code',-32602);
      const page = origin+'/loadout?daemon='+daemonId;
      expect(receipt).toMatchObject({result:{structuredContent:{url:page,agent:'bot',result:{ok:true,result:{revision:1,skill}}}}});
      expect(await call(token,'pitwall_add_skill',args)).toEqual(receipt);
      expect(await call(token,'pitwall_request_status',{request_id:args.request_id,agent:'bot'})).toEqual(receipt);
      expect(await (await fetch(page,{headers:{cookie}})).text()).toContain('Read PDFs');
      expect(await call(token,'pitwall_skills')).toMatchObject({result:{structuredContent:{result:{result:{skills:[skill]}}}}});

      expect(JSON.stringify(await call(token,'pitwall_create_skill',{...authored,replace:true,request_id:crypto.randomUUID()}))).toContain('different_source');
      const duplicate = call(token,'pitwall_add_skill',{url,request_id:crypto.randomUUID()});
      const second = await link.next() as {request:string};
      link.send({type:'loadout.resolved',seq:3,request:second.request,result:{ok:true,skill}});
      expect(await link.next()).toMatchObject({type:'ack'});
      expect(await duplicate).toMatchObject({result:{isError:true,structuredContent:{result:{error:{code:'duplicate_skill'}}}}});

      const remove = {name:'pdf',request_id:crypto.randomUUID()};
      const removed = await call(token,'pitwall_remove_skill',remove);
      expect(removed).toMatchObject({result:{structuredContent:{result:{ok:true,result:{revision:2,skill}}}}});
      expect(await link.next()).toMatchObject({type:'loadout.apply',loadout:{revision:2,skills:[]}});
      expect(await call(token,'pitwall_remove_skill',remove)).toEqual(removed);
      const history = await (await fetch(origin+'/connectors',{headers:{cookie}})).text();
      expect(history).toContain('Test connector (bot) added');
      expect(history).toContain('removed <strong>pdf</strong>');
      expect(history).toContain(url.replace('main',skill.source.commit));
    } finally { await link.close(); }
  });

  it('leaves dashboard edits intact on conflict, resolution failure and a full Loadout', async () => {
    const {daemonId:daemon, key} = await pairDaemon(origin, cookie);
    const {access_token:token} = await connect(daemon, scope, true);
    let link = await openLink(origin,key);
    await link.next();
    const add = () => call(token,'pitwall_add_skill',{url,request_id:crypto.randomUUID()});
    const save = async (base:number, skills:unknown[]) => {
      const response = await fetch(origin+'/api/loadout/save', {
        method:'POST', headers:{cookie,origin,'content-type':'application/json'},
        body:JSON.stringify({daemon,base,restore:[],loadout:{instructions:'Private',skills,mcpServers:[]}}),
      });
      expect(response.status).toBe(200);
      expect(await link.next()).toMatchObject({type:'loadout.apply',loadout:{revision:base+1}});
    };
    try {
      const pending = add();
      const first = await link.next() as {request:string};
      await save(0, []);
      await link.close();
      link = await openLink(origin,key);
      expect(await link.next()).toMatchObject({type:'ack'});
      expect(await link.next()).toEqual(first);
      expect(await link.next()).toMatchObject({type:'loadout.apply',loadout:{revision:1}});

      link.send({type:'loadout.resolved',seq:1,request:first.request,result:{ok:true,skill}});
      expect(await link.next()).toMatchObject({type:'ack'});
      expect(await pending).toMatchObject({result:{isError:true,structuredContent:{result:{error:{code:'revision_conflict'}}}}});
      const failed = add();
      const second = await link.next() as {request:string};
      link.send({type:'loadout.resolved',seq:2,request:second.request,result:{ok:false,error:'Package too large'}});
      expect(await link.next()).toMatchObject({type:'ack'});
      expect(await failed).toMatchObject({result:{isError:true,structuredContent:{result:{error:{code:'resolve_failed',message:'Package too large'}}}}});
      await save(1, Array.from({length:24},(_,i)=>({...skill,name:'skill-'+i})));
      expect(await add()).toMatchObject({result:{isError:true,structuredContent:{result:{error:{code:'loadout_full'}}}}});
      expect(JSON.stringify(await call(token,'pitwall_skills'))).not.toContain('Private');
    } finally { await link.close(); }
  });
});

describe('MCP command routing',()=>{
  it('warns on job tools, preserves explicit choices and refreshes usage on polling', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    try {
      const {access_token} = await connect(daemonId);
      let seq = 0;
      const resetsAt = new Date(Date.now() + 3600000).toISOString();
      async function update(tool: string, usedPercent?: number) {
        link.send({type:'worker.update', seq:++seq, worker:{
          id:tool, tool, plan:'test', login:'ok', limits:[{window:'5h', usedPercent, resetsAt}],
        }});
        await link.next();
      }
      await update('codex', 90);
      await update('claude');
      const runId = crypto.randomUUID();
      const calls = [
        {op:'run', task:'tiny', worker:'codex', request_id:runId},
        {op:'status'}, {op:'reply', job:'job-live', text:'yes', request_id:crypto.randomUUID()},
        {op:'inbox'}, {op:'thread', job:'job-live'}, {op:'usage'},
      ];
      for (const {op, ...args} of calls) {
        const pending = rpc(access_token, 'tools/call', {name:'pitwall_'+op, arguments:args});
        const sent = await link.next() as {request:string};
        expect(sent).toMatchObject({command:{op, ...(op === 'run' ? {worker:'codex'} : {})}});
        const result = {ok:true, result:{job_id:'job-live'}};
        link.send({type:'remote.result', seq:++seq, request:sent.request, result});
        await link.next();
        const response = await (await pending).json() as {result:{structuredContent:unknown, content:{text:string}[]}};
        const {structuredContent, content} = response.result;
        expect(structuredContent).toHaveProperty('result', result);
        if (op === 'usage') {
          expect(structuredContent).not.toHaveProperty('usage_warning');
          continue;
        }
        expect(structuredContent).toMatchObject({usage_warning:{
          auto:'claude', windows:[{worker:'codex', window:'5h', used_percent:90, threshold:90, resets_at:resetsAt}],
        }});
        expect(content[0]!.text).toContain('codex 5h 90%');
        if (op === 'run') expect(content[0]!.text).toMatch(/^High usage on requested worker codex\. Prefer claude/);
      }
      await update('codex', 79);
      const poll = await rpc(access_token, 'tools/call', {name:'pitwall_request_status', arguments:{request_id:runId}});
      const response = await poll.json();
      expect(response).toHaveProperty('result.structuredContent.result.result.job_id', 'job-live');
      expect(response).not.toHaveProperty('result.structuredContent.usage_warning');
    } finally {
      await link.close();
    }
  });
  it('ends pending calls and connector access only for the revoked computer', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    const auth = await connect(daemonId);
    const other = await connect((await pairDaemon(origin, cookie)).daemonId);
    const pending = rpc(auth.access_token, 'tools/call', {name:'pitwall_usage'});
    expect(await link.next()).toMatchObject({type:'remote.request'});
    expect((await form('/pair/revoke', {daemon:daemonId, confirm:'revoke'}, {cookie,origin})).status).toBe(200);
    expect(await (await pending).json()).toMatchObject({error:{message:'Connector access revoked'}});
    expect(await (await ownerStorage(dashboard)).exec('SELECT id FROM mcp_requests WHERE daemon = ?', daemonId)).toEqual([]);
    expect((await rpc(auth.access_token, 'ping')).status).toBe(401);
    expect((await form('/oauth/token', {grant_type:'refresh_token', client_id:auth.client, resource:origin+'/mcp', refresh_token:auth.refresh_token})).status).toBe(400);
    expect((await rpc(other.access_token, 'ping')).status).toBe(200);
  });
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
        const sent = await link.next() as {request:string};
        expect(sent).toMatchObject({type: 'remote.request', command: {op: 'usage'}});
        const result = {ok: true, result: value};
        link.send({type: 'remote.result', seq: index + 1, request: sent.request, result});
        await link.next();
        expect(await (await pending).json()).toHaveProperty('result.structuredContent.result', result);
      }
    } finally {
      await link.close();
    }
  });
  it.each([undefined, 'hiring-bot'])('routes a mutation with agent %s and safely retries it',async(agent)=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();const auth=await connect(daemonId);
    const request_id=crypto.randomUUID(),args={name:'pitwall_run',arguments:{task:'tiny task',worker:'codex',request_id,agent}};
    const pending=rpc(auth.access_token,'tools/call',args);
    const message=await link.next() as {request:string;agent:string};expect(message).toMatchObject({type:'remote.request',command:{op:'run',task:'tiny task',worker:'codex'}});const grants=await (await ownerStorage(dashboard)).exec<{id:string}>('SELECT id FROM mcp_grants WHERE client = ?',auth.client);
    expect(message.agent).toBe('connector:'+grants[0]!.id);
    if(agent===undefined) expect(message).not.toHaveProperty('command.agent');
    else expect(message).toHaveProperty('command.agent',agent);
    link.send({type:'remote.result',seq:1,request:message.request,result:{ok:true,result:{job_id:'job-live',state:'submitted'}}});await link.next();
    const response=await (await pending).json() as {result:{structuredContent:{url:string};content:{text:string}[]}};
    expect(response.result.structuredContent.url).toContain('daemon='+daemonId);expect(response.result.content[0]!.text).toContain('Open job:');
    const rows = await (await ownerStorage(dashboard)).exec('SELECT * FROM mcp_requests WHERE id = ?', request_id);
    expect(JSON.stringify(rows)).not.toContain('tiny task');
    expect(rows).toMatchObject([{fingerprint: expect.any(String)}]);
    const poll = (agent?:string) => rpc(auth.access_token,'tools/call',{name:'pitwall_request_status',arguments:{request_id,agent}});
    expect(await (await poll(agent)).json()).toEqual(response);
    expect(await (await poll('other-bot')).json()).toHaveProperty('result.isError',true);
    const retry=await (await rpc(auth.access_token,'tools/call',args)).json();expect(retry).toEqual(response);
    const conflict=await (await rpc(auth.access_token,'tools/call',{...args,arguments:{...args.arguments,task:'different'}})).json();expect(conflict).toHaveProperty('error');
    const noId=await (await rpc(auth.access_token,'tools/call',{name:'pitwall_run',arguments:{task:'new'}})).json();expect(noId).toHaveProperty('error');
    await link.close();
  });
  it('keeps completed retries and pending reply delivery across a storage upgrade', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const auth = await connect(daemonId);
    const storage = await ownerStorage(dashboard);
    const grants = await storage.exec<{id:string}>('SELECT id FROM mcp_grants WHERE client = ?', auth.client);
    const grant = grants[0]!.id;
    const run = {op:'run', task:'task before upgrade', worker:'codex', agent:'bot'};
    const reply = {op:'reply', job:'job-a', text:'reply before upgrade', agent:'bot'};
    const saved = {ok:true, result:{job_id:'job-a'}};
    const completed = crypto.randomUUID(), pending = crypto.randomUUID(), delivery = crypto.randomUUID();
    const insert = 'INSERT INTO mcp_requests (id,grant_id,daemon,agent,command,result,created,delivery) VALUES (?,?,?,?,?,?,?,?)';
    await storage.exec(insert, completed, grant, daemonId, 'connector:'+grant, JSON.stringify(run), JSON.stringify(saved), Date.now(), crypto.randomUUID());
    await storage.exec(insert, pending, grant, daemonId, 'connector:'+grant, JSON.stringify(reply), null, Date.now(), delivery);
    const retry = async (request_id:string, {op,...args}:typeof run | typeof reply) =>
      (await rpc(auth.access_token,'tools/call',{name:'pitwall_'+op,arguments:{request_id,...args}})).json();
    const result = {ok:false, error:{code:'closed', message:'Job closed'}};
    const restart = () => dashboard.server.getWorker().evictDurableObject('OWNER', {name:'owner', webSockets:'close'});
    await restart();
    const link = await openLink(origin, key);
    try {
      await link.next();
      expect(await link.next()).toMatchObject({type:'remote.request', request:delivery, command:reply});
      expect(await retry(completed, run)).toHaveProperty('result.structuredContent.result', saved);
      link.send({type:'remote.result', seq:1, request:delivery, result});
      expect(await link.next()).toMatchObject({type:'ack'});
      const rows = await storage.exec('SELECT * FROM mcp_requests WHERE grant_id = ?', grant);
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toContain('before upgrade');
    } finally { await link.close(); }
    await restart();
    expect(await retry(pending, reply)).toHaveProperty('result.structuredContent.result', result);
    expect(await retry(pending, {...reply,text:'changed'})).toHaveProperty('error.code', -32602);
  });
  it('expires requests, ignores late results and accepts a fresh submission with the same ID', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    try {
      const auth = await connect(daemonId);
      const storage = await ownerStorage(dashboard);
      const request_id = crypto.randomUUID();
      const run = () => rpc(auth.access_token, 'tools/call', {name:'pitwall_run', arguments:{request_id, task:'tiny'}});
      const first = run();
      const old = await link.next() as {request:string};
      const finish = async (seq:number, request:string, job_id:string) => {
        link.send({type:'remote.result',seq,request,result:{ok:true,result:{job_id}}});
        await link.next();
      };
      await finish(1, old.request, 'old');
      const saved = await (await first).json();
      await storage.exec('UPDATE mcp_requests SET created = ? WHERE id = ?', Date.now() - 6 * 86400000, request_id);
      expect(await (await run()).json()).toEqual(saved);
      await storage.exec('UPDATE mcp_requests SET created = 0 WHERE id = ?', request_id);
      const status = await rpc(auth.access_token, 'tools/call', {name:'pitwall_request_status', arguments:{request_id}});
      expect(await status.json()).toMatchObject({result:{isError:true,content:[{text:'Request not found.'}]}});
      expect(await storage.exec('SELECT * FROM mcp_requests WHERE id = ?',request_id)).toEqual([]);
      const fresh = run();
      const next = await link.next() as {request:string};
      expect(next.request).not.toBe(old.request);
      await finish(2, old.request, 'old');
      await finish(3, next.request, 'new');
      expect(await (await fresh).json()).toHaveProperty('result.structuredContent.result.result.job_id','new');
    } finally { await link.close(); }
  });
  it('advertises an optional job title and passes it to the computer', async () => {
    const {daemonId, key} = await pairDaemon(origin, cookie);
    const link = await openLink(origin, key);
    await link.next();
    try {
      const auth = await connect(daemonId);
      const tools = await (await rpc(auth.access_token, 'tools/list')).json() as {result: {tools: {name: string; description: string; inputSchema: {required?: string[]}}[]}};
      const run = tools.result.tools.find(({name}) => name === 'pitwall_run')!;
      expect(run.description).toContain('short title');
      expect(run).toHaveProperty('inputSchema.properties.title.maxLength', 120);
      expect(run).toHaveProperty('inputSchema.properties.title.description', expect.stringContaining('under 80 characters'));
      expect(run.inputSchema.required ?? []).not.toContain('title');
      for (const title of ['   ', 'x'.repeat(121), 42]) {
        const bad = await rpc(auth.access_token, 'tools/call', {name: 'pitwall_run', arguments: {task: 'tiny', title, request_id: crypto.randomUUID()}});
        expect(await bad.json()).toHaveProperty('error.code', -32602);
      }
      const request_id = crypto.randomUUID();
      const pending = rpc(auth.access_token, 'tools/call', {name: 'pitwall_run', arguments: {task: 'A long task.', title: '  Fix login flake ', request_id}});
      const sent = await link.next() as {request:string};
      expect(sent).toMatchObject({type: 'remote.request', command: {op: 'run', task: 'A long task.', title: 'Fix login flake'}});
      link.send({type: 'remote.result', seq: 1, request: sent.request, result: {ok: true, result: {job_id: 'job-t', state: 'submitted', title: 'Fix login flake'}}});
      await link.next();
      expect(await (await pending).json()).toHaveProperty('result.structuredContent.result.result.title', 'Fix login flake');
    } finally {
      await link.close();
    }
  });
  it('advertises optional agent IDs and rejects invalid IDs before dispatch', async () => {
    const {daemonId} = await pairDaemon(origin, cookie);
    const auth = await connect(daemonId);
    const tools = await (await rpc(auth.access_token, 'tools/list')).json() as {
      result: {tools: {name: string; inputSchema: {required?: string[]}}[]};
    };
    const calls = [
      {name: 'pitwall_run', arguments: {task: 'tiny'}},
      {name: 'pitwall_inbox', arguments: {}},
      {name: 'pitwall_status', arguments: {}},
      {name: 'pitwall_request_status', arguments: {}},
      {name: 'pitwall_thread', arguments: {job: 'job-a'}},
      {name: 'pitwall_stop', arguments: {job: 'job-a'}},
      {name: 'pitwall_reply', arguments: {job: 'job-a', text: 'continue'}},
    ];
    for (const call of calls) {
      const tool = tools.result.tools.find(({name}) => name === call.name);
      expect(tool).toHaveProperty('inputSchema.properties.agent', {
        type: 'string', minLength: 1, maxLength: 100,
        description: "The calling bot's own stable agent ID, the same ID it registers with pitwall hooks set.",
      });
      expect(tool?.inputSchema.required ?? []).not.toContain('agent');
      for (const agent of ['', '   ', 'a'.repeat(101), 42]) {
        const response = await rpc(auth.access_token, 'tools/call', {
          ...call, arguments: {...call.arguments, request_id: crypto.randomUUID(), agent},
        });
        expect(await response.json()).toHaveProperty('error.code', -32602);
      }
    }
  });
  it('drops expired pending commands before reconnect', async () => {
    const {daemonId,key} = await pairDaemon(origin,cookie);
    const link = await openLink(origin,key);
    await link.next();
    const auth = await connect(daemonId);
    const request_id = crypto.randomUUID();
    const pending = rpc(auth.access_token,'tools/call',{name:'pitwall_stop',arguments:{job:'job-a',request_id}});
    await link.next();
    await link.close();
    await (await ownerStorage(dashboard)).exec('UPDATE mcp_requests SET created = 0 WHERE id = ?',request_id);
    const again = await openLink(origin,key);
    try {
      expect(await again.next()).toMatchObject({type:'ack'});
      again.send({type:'hello',seq:1,daemonId,version:'0.0.0',workers:[]});
      expect(await again.next()).toEqual({type:'ack',upTo:1});
      expect(await (await pending).json()).toHaveProperty('result.isError',true);
    } finally { await again.close(); }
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
    const id=crypto.randomUUID();const pending=rpc(auth.access_token,'tools/call',{name:'pitwall_stop',arguments:{job:'job-a',request_id:id}});const {request}=await link.next() as {request:string};
    other.send({type:'remote.result',seq:1,request,result:{ok:true,result:'wrong computer'}});await other.next();await link.close();
    const again=await openLink(origin,a.key);await again.next();expect(await again.next()).toMatchObject({type:'remote.request',request});
    again.send({type:'remote.result',seq:1,request,result:{ok:true,result:'stopped'}});await again.next();const response=await (await pending).json();expect(JSON.stringify(response)).toContain('stopped');expect(JSON.stringify(response)).not.toContain('wrong computer');
    await again.close();await other.close();
  });
});

describe('MCP job card', () => {
  const uri = 'ui://pitwall/job.html';
  let jobUrl: string;
  const requestId = '5192a6f1-090f-4715-8be6-f91a52ccc24f';
  const submitted: {job_id: string; state: string; task: string; title?: string} = {job_id: 'job-live', state: 'submitted', task: 'Tiny task'};
  const working = {...submitted, state: 'working', activity: {line: 'Reading README.md'}};
  const result = (job = submitted, url = jobUrl) => ({
    structuredContent: {status: 'done', request_id: requestId, result: {ok: true, result: job}, url},
  });
  const pending = {structuredContent: {status: 'pending', request_id: requestId}};
  let resource: {mimeType: string; text: string; _meta: unknown};
  let tools: {name: string}[];
  let script: string;

  beforeAll(async () => {
    jobUrl = origin + '/job?job=job-live';
    const {daemonId} = await pairDaemon(origin, cookie);
    const grant = await authorize(daemonId, 'pitwall:read pitwall:jobs pitwall:folders', true);
    const auth = z.object({access_token: z.string()}).parse(await (await exchange(grant.client, grant.code)).json());
    const response = await (await rpc(auth.access_token, 'resources/read', {uri})).json();
    const content = z.object({mimeType: z.string(), text: z.string(), _meta: z.unknown()});
    [resource] = z.object({result: z.object({contents: z.tuple([content])})}).parse(response).result.contents;
    script = /<script>([\s\S]+)<\/script>/.exec(resource.text)?.[1] ?? '';
    expect(script).not.toBe('');
    const listed = await (await rpc(auth.access_token, 'tools/list')).json();
    const tool = z.looseObject({name: z.string()});
    tools = z.object({result: z.object({tools: z.array(tool)})}).parse(listed).result.tools;
  });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses the host theme and keeps it across unrelated context changes', () => {
    const card = runCard(script);
    card.deliver({id: 1, result: {hostContext: {theme: 'dark'}}});
    expect(card.rootStyle.colorScheme).toBe('dark');
    const method = 'ui/notifications/host-context-changed';
    card.deliver({method, params: {displayMode: 'inline'}});
    expect(card.rootStyle.colorScheme).toBe('dark');
    card.deliver({method, params: {theme: 'light'}});
    expect(card.rootStyle.colorScheme).toBe('light');
  });

  it('leaves the color scheme to CSS without a valid host theme', () => {
    const card = runCard(script);
    card.initialize();
    card.deliver({method: 'ui/notifications/host-context-changed', params: {theme: 'invalid'}});
    expect(card.rootStyle.colorScheme).toBe('');
    expect(resource.text).toMatch(/:root\s*\{[^}]*background-color:\s*light-dark\(/);
  });

  it('serves a closed CSP and exposes the two read tools to the app and model', () => {
    expect(resource).toMatchObject({
      mimeType: 'text/html;profile=mcp-app',
      _meta: {ui: {csp: {connectDomains: [], resourceDomains: []}}},
    });
    expect(script).not.toMatch(/fetch\s*\(|XMLHttpRequest|innerHTML|outerHTML|insertAdjacentHTML|\beval\b|new\s+Function/);
    const ui = {resourceUri: uri, visibility: ['model', 'app']};
    expect(tools.find(tool => tool.name === 'pitwall_status')).toMatchObject({
      _meta: {ui},
      inputSchema: {properties: {job: {type: 'string'}}},
    });
    expect(tools.find(tool => tool.name === 'pitwall_request_status')).toMatchObject({
      _meta: {ui},
      inputSchema: {required: ['request_id']},
    });
  });

  it('attaches the job card to run, reply and stop without polling visibility', () => {
    for (const name of ['pitwall_run', 'pitwall_reply', 'pitwall_stop']) {
      expect(tools.find(tool => tool.name === name)).toHaveProperty('_meta.ui', {resourceUri: uri});
    }
  });

  it('omits the job card from non-job tools', () => {
    for (const op of ['usage', 'roots', 'inbox', 'thread', 'allow', 'disallow']) {
      const tool = tools.find(tool => tool.name === 'pitwall_' + op);
      expect(tool, op).toBeDefined();
      expect(tool, op).not.toHaveProperty('_meta.ui');
    }
  });

  function showSummary(summary: string) {
    const card = runCard(script);
    card.initialize();
    const job = {...submitted, state: 'completed', result: {summary}};
    card.notify(result(job));
    return card;
  }

  it('renders a single title with inline markdown and a two-line clamp', () => {
    const card = runCard(script);
    card.initialize();
    const longLine = 'Long title '.repeat(25).trim();
    card.notify(result({...submitted, task: 'Run `git log --oneline -3`\n```text\n- **Review**\n```\n'
      + '[Docs](https://example.com/) [Insecure](http://example.com/)\n' + longLine}));
    const title = card.element('title');
    expect(title.children.map(child => child.tree())).toEqual([
      ['code', 'git log --oneline -3'], ['strong', 'Review'], ['a', 'Docs'],
    ]);
    expect(title.children[2]?.href).toBe('https://example.com/');
    expect(title.textContent).toBe('Run git log --oneline -3 - Review Docs Insecure ' + longLine);
    expect(title.attributes.get('title')).toBe(title.textContent);
    const titleCss = /#title\s*\{([^}]+)\}/.exec(resource.text)?.[1];
    for (const rule of ['display:-webkit-box', '-webkit-box-orient:vertical', '-webkit-line-clamp:2', 'overflow:hidden']) {
      expect(titleCss).toContain(rule);
    }

    card.notify(result({...submitted, task: ''}));
    expect(title.tree()).toEqual(['h2', 'Pitwall']);
  });

  it('prefers the job title over the task and keeps it as text', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result({...submitted, title: 'Fix `parseDate` <img src=x onerror=alert(1)>', task: 'A long prompt.\n\n- with\n- a list'}));
    const title = card.element('title');
    expect(title.textContent).toBe('Fix parseDate <img src=x onerror=alert(1)>');
    expect(title.children.map(child => child.tree())).toEqual([['code', 'parseDate']]);
    card.notify(result({...submitted, title: '   ', task: 'Older daemon task'}));
    expect(title.textContent).toBe('Older daemon task');
  });

  it.each([
    ['Reply with ```text three lines ``` and **bold**', 'Reply with three lines and bold', [['strong', 'bold']]],
    ['Run ```text\nfoo\n``` now', 'Run foo now', []],
    ['Try ~~~~js this ~~~ and `git log --oneline -3`', 'Try this and git log --oneline -3', [['code', 'git log --oneline -3']]],
  ])('removes stray fences anywhere in the title %j', (task, expected, children) => {
    const card = runCard(script);
    card.initialize();
    card.notify(result({...submitted, task}));
    const title = card.element('title');
    expect(title.textContent).toBe(expected);
    expect(title.children.map(child => child.tree())).toEqual(children);
  });

  it.each([
    ['submitted', 'Waiting for a worker…'],
    ['working', 'Working…'],
    ['input-required', 'Waiting for an answer…'],
    ['completed', 'No summary.'],
    ['failed', 'Job failed.'],
    ['canceled', 'Job canceled.'],
  ])('shows the right fallback for a %s job', (state, description) => {
    const card = runCard(script);
    card.initialize();
    card.notify(result({...submitted, state}));
    expect(card.element('summary').textContent).toBe(description);
  });

  it.each(['completed', 'failed', 'canceled'])('prefers the final summary for a %s job', state => {
    const card = runCard(script);
    card.initialize();
    const job = {...working, state};
    const finished = {...job, result: {summary: 'Final summary'}};
    card.notify(result(finished));
    expect(card.element('summary').textContent).toBe('Final summary');
    card.notify(result(job));
    expect(card.element('summary').textContent).toBe(working.activity.line);
  });

  it('describes pending requests, job lists, and errors', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(pending);
    expect(card.element('summary').textContent).toBe('Waiting for the computer to respond…');
    card.notify({structuredContent: {status: 'done', result: {ok: true, result: {jobs: [submitted]}}}});
    expect(card.element('state').textContent).toBe('Jobs');
    expect(card.element('summary').textContent).toBe('1 job on this computer.');
    card.notify({isError: true, content: [{type: 'text', text: 'Computer offline.'}]});
    expect(card.element('state').textContent).toBe('Request failed');
    expect(card.element('summary').textContent).toBe('Computer offline.');
  });

  it('keeps each commit on its own line in a fenced code block', () => {
    const commits = [
      'a5ac31c feat(daemon): add user daemon autostart (#40)',
      '4adf78e feat(mcp): keep the job card live (#39)',
      '5433bef fix(oauth): resume connect after device sign-in (#38)',
    ].join('\n');
    const card = showSummary('```text\n' + commits + '\n```');
    expect(card.element('summary').tree()).toEqual(['div', ['pre', ['code', commits]]]);
  });

  it('preserves line breaks and formats paragraphs, lists, inline code, and bold', () => {
    const card = showSummary('First\r\nSecond\n\nRun `git log` for **details** and leave `open\n'
      + '- One\n  * Two\n+ Three\n1. First\n2. Second\n\n~~~text\n**literal**');
    expect(card.element('summary').tree()).toEqual(['div',
      ['p', 'First', '\n', 'Second'],
      ['p', 'Run ', ['code', 'git log'], ' for ', ['strong', 'details'], ' and leave `open'],
      ['ul', ['li', 'One'], ['li', 'Two'], ['li', 'Three']],
      ['ol', ['li', 'First'], ['li', 'Second']],
      ['pre', ['code', '**literal**']],
    ]);
  });

  it('opens HTTPS markdown and bare links in a separate tab', () => {
    const card = showSummary('[Docs](https://example.com/docs) https://example.com/');
    expect(card.element('summary').children[0]?.children).toMatchObject([
      {localName: 'a', textContent: 'Docs', href: 'https://example.com/docs', target: '_blank', rel: 'noopener noreferrer'},
      {localName: 'a', textContent: 'https://example.com/', href: 'https://example.com/', target: '_blank', rel: 'noopener noreferrer'},
    ]);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://evil.example', '//evil.example', 'https://'])('renders %s links as text', url => {
    const card = showSummary('[x](' + url + ') ' + url);
    expect(card.element('summary').children[0]?.children).toEqual([]);
    expect(card.element('summary').textContent).toBe('x ' + url);
  });

  it('keeps HTML, entities, and event attributes inert in text and code', () => {
    const markup = '<script>alert(1)</script> <img src=x onerror=alert(1)> '
      + '<a href="javascript:alert(1)">x</a> <iframe src="https://evil.example"></iframe> &lt;img&gt;';
    const card = showSummary(markup + '\n\n```html\n' + markup + '\n```');
    const [paragraph, block] = card.element('summary').children;
    expect(paragraph?.textContent).toBe(markup);
    expect(paragraph?.children).toEqual([]);
    expect(block?.tree()).toEqual(['pre', ['code', markup]]);
  });

  it.each(['x'.repeat(601), 'line\n'.repeat(12) + 'end'])('clips long text and keeps the toggle across polls', activity => {
    const card = runCard(script);
    card.initialize();
    const job = {...working, activity: {line: activity}};
    card.notify(result(job));
    const summary = card.element('summary');
    const toggle = card.element('summary-toggle');
    expect(summary.className).toBe('collapsed');
    expect(toggle).toMatchObject({hidden: false, textContent: 'Show more'});
    toggle.click();
    vi.advanceTimersByTime(3000);
    card.deliver({id: card.calls()[0]?.id, result: result(job)});
    expect(summary.className).toBe('');
    expect(toggle.textContent).toBe('Show less');
    expect(toggle.attributes.get('aria-expanded')).toBe('true');
    toggle.click();
    expect(summary.className).toBe('collapsed');
    expect(toggle.textContent).toBe('Show more');
    toggle.click();
    card.notify(result({...job, job_id: 'job-other'}));
    expect(summary.className).toBe('collapsed');
  });

  it('hides the toggle for a short summary', () => {
    const card = showSummary('Short summary');
    expect(card.element('summary').className).toBe('');
    expect(card.element('summary-toggle').hidden).toBe(true);
  });

  it('polls as the hiring agent', () => {
    const card = runCard(script);
    card.initialize();
    const job = {...submitted, requested_by: 'bot-a'};
    card.notify(result(job));
    vi.advanceTimersByTime(3000);
    expect(card.calls()[0]?.params).toEqual({name:'pitwall_status',arguments:{job:job.job_id,agent:'bot-a'}});
  });

  it('renders submitted, polls with backoff, and settles on the final summary and files', () => {
    const card = runCard(script);
    expect(card.sent[0]).toMatchObject({
      jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {protocolVersion: '2026-01-26'},
    });
    card.initialize();
    expect(card.sent[1]).toEqual({jsonrpc: '2.0', method: 'ui/notifications/initialized'});
    card.notify(result());
    expect(card.element('state').textContent).toContain('Submitted');
    expect(card.element('title').textContent).toBe('Tiny task');
    expect(card.element('link')).toMatchObject({href: jobUrl, hidden: false});

    vi.advanceTimersByTime(2999);
    expect(card.calls()).toHaveLength(0);
    vi.advanceTimersByTime(1);
    const [first] = card.calls();
    expect(first).toMatchObject({method: 'tools/call', params: {name: 'pitwall_status'}});
    expect(first?.params).toEqual({name: 'pitwall_status', arguments: {job: 'job-live'}});
    card.deliver({id: 999, result: result({...submitted, state: 'completed'})});
    vi.advanceTimersByTime(5000);
    expect(card.calls()).toHaveLength(1);
    expect(card.element('state').textContent).toContain('Submitted');

    card.deliver({id: first?.id, result: result(working)});
    expect(card.element('state').textContent).toBe('Working · 0m 8s elapsed');
    expect(card.element('summary').textContent).toBe('Reading README.md');
    vi.advanceTimersByTime(4199);
    expect(card.calls()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const second = card.calls()[1];
    expect(second?.id).not.toBe(first?.id);
    const final = {...working, state: 'completed', result: {summary: 'Done <safely>', files: ['README.md']}};
    card.deliver({id: second?.id, result: result(final)});
    expect(card.element('state').textContent).toBe('Completed');
    expect(card.element('summary').textContent).toBe('Done <safely>');
    expect(card.element('files').children.map(file => file.textContent)).toEqual(['README.md']);
    vi.advanceTimersByTime(3600000);
    expect(card.calls()).toHaveLength(2);
    expect(card.element('notice').textContent).toBe('');
  });

  it('caps the polling interval at 15 seconds', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    for (const [index, delay] of [3000, 4200, 5880, 8232, 11525, 15000, 15000].entries()) {
      vi.advanceTimersByTime(delay - 1);
      expect(card.calls()).toHaveLength(index);
      vi.advanceTimersByTime(1);
      expect(card.calls()).toHaveLength(index + 1);
      card.deliver({id: card.calls()[index]?.id, result: result(working)});
    }
  });

  it.each(['failed', 'canceled'])('stops polling when the job is %s', state => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    vi.advanceTimersByTime(3000);
    card.deliver({id: card.calls()[0]?.id, result: result({...submitted, state})});
    vi.advanceTimersByTime(60000);
    expect(card.element('state').textContent.toLowerCase()).toBe(state);
    expect(card.calls()).toHaveLength(1);
    expect(card.element('notice').textContent).toBe('');
  });

  it('resolves a pending request before polling the job and follows pending status reads', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(pending);
    vi.advanceTimersByTime(3000);
    expect(card.calls()[0]?.params).toEqual({name: 'pitwall_request_status', arguments: {request_id: requestId}});
    card.deliver({id: card.calls()[0]?.id, result: result()});
    expect(card.element('state').textContent).toContain('Submitted');
    vi.advanceTimersByTime(4200);
    expect(card.calls()[1]?.params).toEqual({name: 'pitwall_status', arguments: {job: 'job-live'}});
    const statusId = '5cc2cebf-427a-485b-befe-9c87a072e8f6';
    card.deliver({id: card.calls()[1]?.id, result: {structuredContent: {status: 'pending', request_id: statusId}}});
    expect(card.element('link')).toMatchObject({href: jobUrl, hidden: false});
    vi.advanceTimersByTime(5880);
    expect(card.calls()[2]?.params).toEqual({name: 'pitwall_request_status', arguments: {request_id: statusId}});
  });

  it.each(['refusal', 'tool error', 'timeout'])('keeps the snapshot and link after a %s', failure => {
    const card = runCard(script);
    card.initialize({});
    card.notify(result(working));
    vi.advanceTimersByTime(3000);
    expect(card.calls()).toHaveLength(1);
    const id = card.calls()[0]?.id;
    if (failure === 'refusal') card.deliver({id, error: {code: -32000, message: 'Denied'}});
    if (failure === 'tool error') card.deliver({id, result: {isError: true}});
    if (failure === 'timeout') vi.advanceTimersByTime(20000);
    expect(card.element('state').textContent).toContain('Working');
    expect(card.element('summary').textContent).toBe('Reading README.md');
    expect(card.element('link')).toMatchObject({href: jobUrl, hidden: false});
    expect(card.element('notice').textContent).toContain('Live updates are not available here.');
    card.deliver({id, result: result({...submitted, state: 'completed'})});
    vi.advanceTimersByTime(60000);
    expect(card.element('state').textContent).toContain('Working');
    expect(card.calls()).toHaveLength(1);
  });

  it('retries an internal bridge error once', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    const error = {code: -32603, message: 'Internal error'};
    vi.advanceTimersByTime(3000);
    card.deliver({id: card.calls()[0]?.id, error});
    vi.advanceTimersByTime(3000);
    expect(card.calls()).toHaveLength(2);
    card.deliver({id: card.calls()[1]?.id, error});
    vi.advanceTimersByTime(60000);
    expect(card.calls()).toHaveLength(2);
    expect(card.element('notice').textContent).toContain('Live updates are not available here.');
  });

  it('polls a host that omits serverTools and renders the reply', () => {
    const card = runCard(script);
    card.initialize({serverResources: {}});
    card.notify(result());
    vi.advanceTimersByTime(3000);
    expect(card.calls()).toHaveLength(1);
    expect(card.calls()[0]?.params).toEqual({name: 'pitwall_status', arguments: {job: 'job-live'}});
    card.deliver({id: card.calls()[0]?.id, result: result(working)});
    expect(card.element('summary').textContent).toBe('Reading README.md');
    expect(card.element('notice').textContent).toBe('');
  });

  it.each([false, null])('keeps the snapshot and skips polling when serverTools is %s', serverTools => {
    const card = runCard(script);
    card.initialize({serverTools});
    card.notify(result());
    expect(card.element('link')).toMatchObject({href: jobUrl, hidden: false});
    expect(card.element('state').textContent).toContain('Submitted');
    expect(card.element('notice').textContent).toContain('Live updates are not available here.');
    vi.advanceTimersByTime(60000);
    expect(card.calls()).toHaveLength(0);
  });

  it.each([
    'http://pitwall.example/job',
    'https://pitwall.example/job?job=job-live',
    'javascript:alert(1)',
  ])('hides an unsafe job link %s', url => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    expect(card.element('link').hidden).toBe(false);
    card.notify(result(submitted, url));
    expect(card.element('link')).toMatchObject({href: '', hidden: true});
  });

  it('hides a dashboard link that is not a job page', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result(submitted, origin + '/settings'));
    expect(card.element('link')).toMatchObject({href: '', hidden: true});
  });

  it('pins the job link to the dashboard that served the card', () => {
    const page = app('https://pitwall.example');
    const served = /<script>([\s\S]+)<\/script>/.exec(page)?.[1] ?? '';
    const card = runCard(served);
    card.initialize({openLinks: {}});
    card.notify(result(submitted, 'https://pitwall.example/job?job=job-live'));
    expect(card.element('link')).toMatchObject({href: 'https://pitwall.example/job?job=job-live', hidden: false});
    card.notify(result(submitted, 'https://evil.example/job?job=job-live'));
    expect(card.element('link').hidden).toBe(true);
  });

  it('asks the host to open the job link', () => {
    const card = runCard(script);
    card.initialize({serverTools: {}, openLinks: {}});
    card.notify(result());
    expect(card.element('link').click()).toBe(false);
    const [request] = card.linkRequests();
    expect(request).toMatchObject({jsonrpc: '2.0', method: 'ui/open-link', params: {url: jobUrl}});
    expect(request?.id).not.toBe(1);
    card.deliver({id: request?.id, result: {}});
    expect(card.opened).toEqual([]);
    expect(card.navigations).toEqual([]);
  });

  it('asks the host to open summary links', () => {
    const card = showSummary('[Docs](https://example.com/docs)');
    const [link] = card.element('summary').children[0]?.children ?? [];
    expect(link?.click()).toBe(false);
    expect(card.linkRequests()).toMatchObject([{params: {url: 'https://example.com/docs'}}]);
  });

  it.each([
    ['refuses', {error: {code: -32000, message: 'Policy violation'}}],
    ['does not know the method', {error: {code: -32601, message: 'Method not found'}}],
    ['flags an error', {result: {isError: true}}],
  ])('opens a new window when the host %s', (_, reply) => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    card.element('link').click();
    card.deliver({id: card.linkRequests()[0]?.id, ...reply});
    expect(card.opened).toMatchObject([{url: jobUrl, target: '_blank', popup: {opener: null}}]);
    expect(card.navigations).toEqual([]);
  });

  it('opens a new window when the host does not answer in time', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    card.element('link').click();
    vi.advanceTimersByTime(1499);
    expect(card.opened).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(card.opened).toMatchObject([{url: jobUrl, target: '_blank', popup: {opener: null}}]);
    card.deliver({id: card.linkRequests()[0]?.id, result: {}});
    expect(card.opened).toHaveLength(1);
  });

  it('does not open a window after the host answers in time', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    card.element('link').click();
    card.deliver({id: card.linkRequests()[0]?.id, result: {}});
    vi.advanceTimersByTime(5000);
    expect(card.opened).toEqual([]);
    expect(card.navigations).toEqual([]);
  });

  it('follows the plain link when the host and the popup both fail', () => {
    const card = runCard(script, {popups: false});
    card.initialize();
    card.notify(result());
    card.element('link').click();
    card.deliver({id: card.linkRequests()[0]?.id, error: {code: -32601, message: 'Method not found'}});
    expect(card.navigations).toEqual([jobUrl]);
    expect(card.linkRequests()).toHaveLength(1);
  });

  it('ignores a reply to a link request that was already handled', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    card.element('link').click();
    const id = card.linkRequests()[0]?.id;
    card.deliver({id, result: {}});
    card.deliver({id, error: {code: -32000, message: 'Late'}});
    expect(card.opened).toEqual([]);
  });

  it.each([
    ['has not answered ui/initialize', undefined],
    ['turns off openLinks', {serverTools: {}, openLinks: false}],
  ])('uses the plain link when the host %s', (_, capabilities) => {
    const card = runCard(script);
    if (capabilities) card.initialize(capabilities);
    card.notify(result());
    expect(card.element('link').click()).toBe(true);
    expect(card.linkRequests()).toEqual([]);
    expect(card.navigations).toEqual([jobUrl]);
  });

  it('uses the plain link when ui/initialize times out', () => {
    const card = runCard(script);
    vi.advanceTimersByTime(20000);
    card.notify(result());
    expect(card.element('link').click()).toBe(true);
    expect(card.linkRequests()).toEqual([]);
  });

  it('ignores messages from another window', () => {
    const card = runCard(script);
    const foreign = {postMessage() {}};
    card.deliver({id: 1, result: {hostCapabilities: {serverTools: {}}}}, foreign);
    card.deliver({method: 'ui/notifications/tool-result', params: result()}, foreign);
    vi.advanceTimersByTime(3000);
    expect(card.sent).toHaveLength(1);
    expect(card.element('title').textContent).toBe('');
    card.initialize();
    card.notify(result());
    vi.advanceTimersByTime(3000);
    card.deliver({id: card.calls()[0]?.id, result: result({...submitted, state: 'canceled'})}, foreign);
    expect(card.element('state').textContent).toContain('Submitted');
  });

  it('pauses while hidden and stops at the one-hour deadline', () => {
    const card = runCard(script);
    card.initialize();
    card.notify(result());
    card.setHidden(true);
    vi.advanceTimersByTime(60000);
    expect(card.calls()).toHaveLength(0);
    card.setHidden(false);
    vi.advanceTimersByTime(3000);
    expect(card.calls()).toHaveLength(1);
    card.deliver({id: card.calls()[0]?.id, result: result(working)});
    card.setHidden(true);
    vi.advanceTimersByTime(3537000);
    expect(card.element('notice').textContent).toBe('Still running. Open the job for live updates.');
    card.setHidden(false);
    vi.advanceTimersByTime(60000);
    expect(card.calls()).toHaveLength(1);
  });
});

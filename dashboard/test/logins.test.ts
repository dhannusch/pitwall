import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderLogins } from "../src/ui/logins/index.ts";
import { openLink, ownerStorage, pairDaemon, signIn, startDashboard, type Dashboard } from "./harness.ts";
let dashboard: Dashboard, origin: string, cookie: string;
beforeAll(async () => { dashboard = await startDashboard(); origin = dashboard.origin; cookie = await signIn(origin); });
afterAll(() => dashboard?.server.close());
const command = (body: unknown, headers: Record<string,string> = { cookie, origin }) => fetch(origin + '/api/logins/command', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const view = (daemon: string) => fetch(origin + '/api/logins/view?daemon=' + daemon, { headers: {cookie} }).then(r=>r.text());
const worker = { id: 'codex', tool: 'codex', plan: 'unknown', login: 'missing', limits: [] };
const claudeWorker = (login: string) => ({ id: 'claude', tool: 'claude', plan: 'unknown', login, limits: [] });
describe('tool sign-in', () => {
  it('shows the real device flow, clears the code on success and rejects late frames', async () => {
    const {daemonId, key} = await pairDaemon(origin,cookie);
    const link = await openLink(origin,key); await link.next();
    link.send({type:'hello',seq:1,daemonId,version:'0.0.0',workers:[worker]}); await link.next();
    expect((await command({daemon:daemonId,tool:'codex',action:'start'})).status).toBe(202);
    const start = await link.next() as {flow:string};
    const waiting = {state:'waiting',id:start.flow,at:new Date().toISOString(),url:'https://auth.openai.com/codex/device',code:'ABCD-EFGHJ',expiresAt:new Date(Date.now()+900000).toISOString()};
    link.send({type:'login.flow',seq:2,tool:'codex',flow:waiting}); await link.next();
    expect(await view(daemonId)).toContain('ABCD-EFGHJ');
    expect((await command({daemon:daemonId,tool:'codex',action:'start'})).status).toBe(202);
    link.send({type:'worker.update',seq:3,worker:{...worker,login:'ok'}}); await link.next();
    link.send({type:'login.flow',seq:4,tool:'codex',flow:{state:'succeeded',id:start.flow,at:new Date().toISOString()}}); await link.next();
    expect(await view(daemonId)).toContain('Sign-in confirmed');
    link.send({type:'login.flow',seq:5,tool:'codex',flow:waiting}); await link.next();
    expect(await view(daemonId)).not.toContain('ABCD-EFGHJ');
    const rows = await (await ownerStorage(dashboard)).exec<{data:string}>('SELECT data FROM login_flows WHERE daemon = ?',daemonId);
    expect(JSON.stringify(rows)).not.toContain('ABCD-EFGHJ');
    await link.close();
  });
  it('cancels, expires and interrupts a code without retaining it', async () => {
    const {daemonId,key} = await pairDaemon(origin,cookie); const link=await openLink(origin,key);await link.next();
    let seq=0;
    const start=async()=>{await command({daemon:daemonId,tool:'codex',action:'start'});return (await link.next() as {flow:string}).flow;};
    const wait=async(id:string,expiresAt:string)=>{link.send({type:'login.flow',seq:++seq,tool:'codex',flow:{state:'waiting',id,at:new Date().toISOString(),url:'https://auth.openai.com/codex/device',code:'QRST-UVWXY',expiresAt}});await link.next();};
    const first=await start();await wait(first,new Date(Date.now()+900000).toISOString());
    expect((await command({daemon:daemonId,tool:'codex',action:'cancel',flow:crypto.randomUUID()})).status).toBe(409);
    await command({daemon:daemonId,tool:'codex',action:'cancel',flow:first});expect(await link.next()).toMatchObject({type:'login.cancel',flow:first});
    expect(await view(daemonId)).not.toContain('QRST-UVWXY');
    const second=await start();await wait(second,new Date(Date.now()-1000).toISOString());
    expect(await view(daemonId)).toContain('code expired');
    const third=await start();await wait(third,new Date(Date.now()+900000).toISOString());
    link.send({type:'hello',seq:++seq,daemonId,version:'0.0.0',workers:[worker]});await link.next();
    const html=await view(daemonId);expect(html).toContain('restarted');expect(html).not.toContain('QRST-UVWXY');
    await link.close();
  });
  it('stores the GitHub status and flow, and refuses GitHub sign-in until the daemon reports it',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();
    const storage=await ownerStorage(dashboard);
    link.send({type:'hello',seq:1,daemonId,version:'0.2.1',workers:[worker]});await link.next();
    expect((await command({daemon:daemonId,tool:'github',action:'start'})).status).toBe(409);
    // A status this dashboard cannot read is dropped but still acked, as an older dashboard treats any new message.
    link.send({type:'integration.update',seq:2,name:'github',login:'octocat'});expect(await link.next()).toEqual({type:'ack',upTo:2});
    link.send({type:'integration.update',seq:3,name:'github',login:'not-installed'});expect(await link.next()).toEqual({type:'ack',upTo:3});
    link.send({type:'integration.update',seq:4,name:'github',login:'missing'});await link.next();
    // A replayed frame changes nothing.
    link.send({type:'integration.update',seq:3,name:'github',login:'not-installed'});await link.next();
    expect(await storage.exec('SELECT name, login FROM integrations WHERE daemon = ?',daemonId)).toEqual([{name:'github',login:'missing'}]);
    expect((await command({daemon:daemonId,tool:'github',action:'start'})).status).toBe(202);
    const start=await link.next() as {type:string;tool:string;flow:string};
    expect(start).toMatchObject({type:'login.start',tool:'github'});
    const waiting={state:'waiting',id:start.flow,at:new Date().toISOString(),url:'https://github.com/login/device',code:'ABCD-1234',expiresAt:new Date(Date.now()+900000).toISOString()};
    link.send({type:'login.flow',seq:5,tool:'github',flow:{...waiting,url:'https://auth.openai.com/codex/device'}});await link.next();
    expect(JSON.stringify(await storage.exec('SELECT data FROM login_flows WHERE daemon = ?',daemonId))).not.toContain('ABCD-1234');
    link.send({type:'login.flow',seq:6,tool:'github',flow:waiting});await link.next();
    expect(JSON.stringify(await storage.exec('SELECT data FROM login_flows WHERE daemon = ? AND tool = ?',daemonId,'github'))).toContain('ABCD-1234');
    // The Codex row is untouched, and a restart interrupts the GitHub flow and drops its code.
    expect(await storage.exec('SELECT tool FROM login_flows WHERE daemon = ?',daemonId)).toEqual([{tool:'github'}]);
    link.send({type:'hello',seq:7,daemonId,version:'0.2.1',workers:[worker]});await link.next();
    const rows=JSON.stringify(await storage.exec('SELECT data FROM login_flows WHERE daemon = ? AND tool = ?',daemonId,'github'));
    expect(rows).toContain('interrupted');expect(rows).not.toContain('ABCD-1234');
    link.send({type:'integration.update',seq:8,name:'github',login:'ok'});await link.next();
    expect(await storage.exec('SELECT login FROM integrations WHERE daemon = ?',daemonId)).toEqual([{login:'ok'}]);
    expect((await command({daemon:daemonId,tool:'github',action:'check'})).status).toBe(202);
    expect(await link.next()).toMatchObject({type:'login.check',tool:'github'});
    await link.close();
  });
  it('requires sign-in and same origin, validates commands, and handles offline computers',async()=>{
    const {daemonId}=await pairDaemon(origin,cookie);
    const body={daemon:daemonId,tool:'codex',action:'start'};
    expect((await command(body, {origin})).status).toBe(401);
    expect((await command(body,{cookie,origin:'https://elsewhere.test'})).status).toBe(403);
    expect((await command({...body,tool:'other'})).status).toBe(400);
    expect((await command(body)).status).toBe(503);
    expect((await command({...body,daemon:'unknown'})).status).toBe(404);
    expect(await view(daemonId)).toContain('Computer offline');
    expect(await view(daemonId)).not.toContain('device-code');
  });
  it('guides an older daemon to update instead of sending the owner to a terminal',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();
    expect((await command({daemon:daemonId,tool:'claude',action:'start'})).status).toBe(409);
    const html=await view(daemonId);expect(html).toContain('Update Pitwall');expect(html).not.toContain('Open a terminal');
    expect((await command({daemon:daemonId,tool:'claude',action:'check'})).status).toBe(202);
    expect(await link.next()).toMatchObject({type:'login.check',tool:'claude'});await link.close();
  });
  it('forwards only encrypted Claude completion to the live daemon and never stores it',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();
    link.send({type:'hello',seq:1,daemonId,version:'0.2.1',workers:[worker,claudeWorker('missing')],capabilities:['claude-browser-login']});await link.next();
    expect((await command({daemon:daemonId,tool:'claude',action:'start'})).status).toBe(202);
    const start=await link.next() as {flow:string};
    const waiting={state:'browser',id:start.flow,at:new Date().toISOString(),url:'https://claude.ai/oauth/authorize?code=true',publicKey:'A'.repeat(87),expiresAt:new Date(Date.now()+600000).toISOString()};
    link.send({type:'login.flow',seq:2,tool:'claude',flow:waiting});await link.next();
    const html=await view(daemonId);expect(html).toContain('One-time completion code');expect(html).toContain('type="password"');expect(html).not.toContain('Open a terminal');
    const envelope={request:crypto.randomUUID(),publicKey:'B'.repeat(87),iv:'C'.repeat(16),ciphertext:'D'.repeat(64)};
    const body={daemon:daemonId,flow:start.flow,envelope};
    const complete=(raw:unknown,headers:Record<string,string>={cookie,origin})=>fetch(origin+'/api/logins/claude/complete',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(raw)});
    expect((await complete(body,{origin})).status).toBe(401);
    expect((await complete(body,{cookie,origin:'https://elsewhere.test'})).status).toBe(403);
    expect((await complete({...body,code:'PRIVATE-COMPLETION-CANARY'})).status).toBe(400);
    expect((await complete({...body,flow:crypto.randomUUID()})).status).toBe(409);
    expect((await complete(body)).status).toBe(202);
    expect(await link.next()).toMatchObject({type:'login.complete',tool:'claude',flow:start.flow,envelope});
    const storage=await ownerStorage(dashboard);
    const rows=[...await storage.exec('SELECT * FROM login_flows WHERE daemon = ?',daemonId),...await storage.exec('SELECT * FROM job_commands WHERE daemon = ?',daemonId)];
    expect(JSON.stringify(rows)).not.toContain(envelope.ciphertext);
    expect(JSON.stringify(rows)).not.toContain('PRIVATE-COMPLETION-CANARY');
    link.send({type:'worker.update',seq:3,worker:claudeWorker('ok')});await link.next();
    link.send({type:'login.flow',seq:4,tool:'claude',flow:{state:'succeeded',id:start.flow,at:new Date().toISOString()}});await link.next();
    expect((await complete(body)).status).toBe(409);
    expect(await view(daemonId)).toContain('Connected');
    expect(await view(daemonId)).not.toContain('data-public-key');
    await link.close();
  });
  it('shows Connected only while the worker login stays ok, and clears a stale succeeded flow',async()=>{
    const {daemonId,key}=await pairDaemon(origin,cookie);const link=await openLink(origin,key);await link.next();
    let seq=0;
    link.send({type:'hello',seq:++seq,daemonId,version:'0.2.1',workers:[worker,claudeWorker('missing')],capabilities:['claude-browser-login']});await link.next();
    const stored=async(tool:string)=>(await (await ownerStorage(dashboard)).exec<{data:string}>('SELECT data FROM login_flows WHERE daemon = ? AND tool = ?',daemonId,tool)).map(r=>JSON.parse(r.data).state);
    const section=(html:string,tool:string)=>html.slice(html.indexOf('data-tool-state="'+tool+'"')).split('</section>')[0];
    const succeed=async()=>{
      await command({daemon:daemonId,tool:'claude',action:'start'});const id=(await link.next() as {flow:string}).flow;
      link.send({type:'worker.update',seq:++seq,worker:claudeWorker('ok')});await link.next();
      link.send({type:'login.flow',seq:++seq,tool:'claude',flow:{state:'succeeded',id,at:new Date().toISOString()}});await link.next();
      const html=section(await view(daemonId),'claude');
      expect(html).toContain('Connected');expect(html).toContain('Sign-in confirmed');expect(html).toContain('data-state="succeeded" data-login="ok"');
    };
    for(const [login,label] of [['missing','Sign-in needed'],['expired','Sign-in expired']] as const){
      await succeed();
      await command({daemon:daemonId,tool:'codex',action:'start'});const codexFlow=(await link.next() as {flow:string}).flow;
      link.send({type:'login.flow',seq:++seq,tool:'codex',flow:{state:'waiting',id:codexFlow,at:new Date().toISOString(),url:'https://auth.openai.com/codex/device',code:'WXYZ-KLMNP',expiresAt:new Date(Date.now()+900000).toISOString()}});await link.next();
      link.send({type:'worker.update',seq:++seq,worker:claudeWorker(login)});await link.next();
      link.send({type:'worker.update',seq:++seq,worker});await link.next();
      const html=await view(daemonId),claude=section(html,'claude');
      expect(claude).toContain(label);expect(claude).not.toContain('Connected');expect(claude).not.toContain('Sign-in confirmed');
      expect(claude).toContain('data-state="idle" data-login="'+login+'"');
      expect(await stored('claude')).toEqual([]);
      expect(section(html,'codex')).toContain('WXYZ-KLMNP');expect(await stored('codex')).toEqual(['waiting']);
      await command({daemon:daemonId,tool:'codex',action:'cancel',flow:codexFlow});await link.next();
    }
    await link.close();
  });
  it('ignores a succeeded flow in the view when the worker login is not ok',()=>{
    const flows={claude:{state:'succeeded',id:crypto.randomUUID(),at:new Date().toISOString()},codex:null};
    const render=(login:'ok'|'missing'|'expired')=>renderLogins({daemons:[{id:'d',name:'Mac',connected:true}],daemon:'d',workers:[claudeWorker(login)],claudeBrowser:true,flows});
    expect(render('ok')).toContain('Connected');
    expect(render('missing')).toContain('Sign-in needed');expect(render('missing')).not.toContain('Connected');
    expect(render('expired')).toContain('Sign-in expired');expect(render('expired')).not.toContain('Sign-in confirmed');
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { RemoteCommands } from './remote.ts';
import { Store } from './store/store.ts';
let store: Store, home: string;
beforeEach(()=>{home=mkdtempSync(join(tmpdir(),'pw-remote-'));store=Store.open(join(home,'store.db'))});
afterEach(()=>{store.close();rmSync(home,{recursive:true,force:true})});
const request=()=>({type:'remote.request' as const,seq:1,request:crypto.randomUUID(),agent:'connector:a',command:{op:'run' as const,worker:'auto' as const,task:'tiny'}});
it('runs a repeated concurrent mutation once and replays the same result',async()=>{
  let runs=0;const service=new RemoteCommands({store,execute:async()=>{runs++;return {ok:true,result:{job_id:'job-1'}}}});
  const command=request();service.handle(command);service.handle(command);await service.close();await new Promise(resolve=>setTimeout(resolve,0));
  service.handle(command);await service.close();expect(runs).toBe(1);
  expect(store.changesAfter(0).filter(c=>c.message.type==='remote.result')).toHaveLength(3);
});
it('rejects reusing an id for another intent',async()=>{
  const service=new RemoteCommands({store,execute:async()=>({ok:true,result:{}})});const command=request();service.handle(command);await service.close();service.handle({...command,agent:'connector:b'});
  expect(store.changesAfter(0).at(-1)?.message).toMatchObject({type:'remote.result',result:{ok:false,error:{code:'request_conflict'}}});
});
it('never re-executes a request interrupted before its result was saved',async()=>{
  const command=request();store.database.exec('CREATE TABLE remote_requests (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT) STRICT');
  const {createHash}=await import('node:crypto');const fingerprint=createHash('sha256').update(JSON.stringify({agent:command.agent,command:command.command})).digest('hex');
  store.database.prepare('INSERT INTO remote_requests (id,fingerprint) VALUES (?,?)').run(command.request,fingerprint);
  let ran=false;const service=new RemoteCommands({store,execute:async()=>{ran=true;return {ok:true,result:{}}}});service.handle(command);
  expect(ran).toBe(false);expect(store.changesAfter(0).at(-1)?.message).toMatchObject({result:{ok:false,error:{code:'interrupted'}}});
});
it('masks results before persistence and never forwards exception text',async()=>{
  const secret='sk-proj-'+'x'.repeat(48);const service=new RemoteCommands({store,execute:async command=>{if(command.op==='usage')throw Error(secret);return {ok:true,result:{text:secret}}}});
  service.handle(request());await service.close();service.handle({...request(),command:{op:'usage'}});await service.close();
  const data=JSON.stringify(store.changesAfter(0));expect(data).not.toContain(secret);expect(data).toContain('masked OpenAI key');
});

it('bounds a CLI error before parsing or caching the response',async()=>{
  const service=new RemoteCommands({store,execute:async()=>({ok:false,error:{code:'bad_args',message:'x'.repeat(4096)}})});
  service.handle(request());await service.close();
  const result=store.changesAfter(0).at(-1)?.message;
  expect(result).toMatchObject({type:'remote.result',result:{ok:false,error:{code:'bad_args',message:'x'.repeat(2000)}}});
});

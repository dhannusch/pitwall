import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type LoginFlow, type LoginEnvelope } from '@pitwall/protocol';
import { ClaudeBrowserLogin, readClaudeApproval } from './claude-login.ts';
import { encryptCompletionScript } from '../../dashboard/src/ui/logins/encryption.ts';

const code='PITWALL_APPROVAL_PROBE#PITWALL_STATE_PROBE';
const eventual=(check:()=>void,options={timeout:5000})=>vi.waitFor(check,options);
const fixture=fileURLToPath(new URL('./fixtures/claude-browser-login.mjs',import.meta.url));
const controllers:ClaudeBrowserLogin[]=[];
afterEach(async()=>{await Promise.all(controllers.splice(0).map(c=>c.close()));});
const encrypt=runInNewContext(encryptCompletionScript+';encryptCompletion',{crypto,TextEncoder,Uint8Array,btoa,atob}) as (key:string,flow:string,code:string)=>Promise<LoginEnvelope>;
function setup(options: Partial<ConstructorParameters<typeof ClaudeBrowserLogin>[0]> = {}) {
  const flows:LoginFlow[]=[];const confirmed=vi.fn(async()=>true);
  const controller=new ClaudeBrowserLogin({command:[process.execPath,fixture],publish:flow=>flows.push(flow),confirmed,...options});controllers.push(controller);
  const id=crypto.randomUUID();controller.handle({type:'login.start',seq:1,tool:'claude',flow:id});
  const waiting=async()=>{await eventual(()=>expect(flows.at(-1)?.state).toBe('browser'));return flows.at(-1) as Extract<LoginFlow,{state:'browser'}>};
  const send=(envelope:LoginEnvelope,flow=id)=>controller.handle({type:'login.complete',seq:1,tool:'claude',flow,envelope});
  return {flows,controller,id,waiting,send,confirmed};
}
describe('Claude browser login',()=>{
  it('completes the official-process handoff using the real browser encryption script, without recording the code',async()=>{
    const t=setup(),flow=await t.waiting();const envelope=await encrypt(flow.publicKey,t.id,code);
    expect(JSON.stringify(envelope)).not.toContain(code);
    t.send(envelope);t.send(envelope);
    await eventual(()=>expect(t.flows.at(-1)?.state).toBe('succeeded'));
    expect(t.confirmed).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(t.flows)).not.toContain(code);
    expect(t.flows.at(-1)).not.toHaveProperty('publicKey');
  },15000);
  it('rejects tampering and a different flow, then allows a fresh valid submission',async()=>{
    const t=setup(),flow=await t.waiting();const bad=await encrypt(flow.publicKey,t.id,code);
    t.send(bad,crypto.randomUUID());expect(t.flows.at(-1)?.state).toBe('browser');
    t.send({...bad,ciphertext:'A'.repeat(bad.ciphertext.length)});
    await eventual(()=>expect(t.flows.at(-1)).toMatchObject({state:'browser',invalidCode:true}));
    t.send(await encrypt(flow.publicKey,t.id,code));
    await eventual(()=>expect(t.flows.at(-1)?.state).toBe('succeeded'));
  },15000);
  it('lets an invalid code be corrected without persisting either attempt',async()=>{
    const t=setup(),flow=await t.waiting();t.send(await encrypt(flow.publicKey,t.id,'NOT_A_FULL_CODE'));
    await eventual(()=>expect(t.flows.at(-1)).toMatchObject({state:'browser',invalidCode:true}));
    t.send(await encrypt(flow.publicKey,t.id,code));
    await eventual(()=>expect(t.flows.at(-1)?.state).toBe('succeeded'));
  },15000);
  it('clears the private key on cancel and cannot use it in a later sign-in',async()=>{
    const t=setup(),flow=await t.waiting(),old=await encrypt(flow.publicKey,t.id,code);
    t.controller.handle({type:'login.cancel',seq:1,tool:'claude',flow:t.id});t.send(old);
    await t.controller.close();expect(t.confirmed).not.toHaveBeenCalled();
    expect(t.flows.at(-1)).toMatchObject({state:'failed',reason:'canceled'});
    const next=crypto.randomUUID();t.controller.handle({type:'login.start',seq:1,tool:'claude',flow:next});
    const newer=await t.waiting();expect(newer.publicKey).not.toBe(flow.publicKey);
    t.send(old,next);await eventual(()=>expect(t.flows.at(-1)).toMatchObject({state:'browser',invalidCode:true}));
  },15000);
  it('expires a pending sign-in and reports an unsupported CLI without suggesting a terminal',async()=>{
    const t=setup({lifeMs:5000}),flow=await t.waiting();
    await eventual(()=>expect(t.flows.at(-1)).toMatchObject({state:'failed',reason:'expired'}),{timeout:6000});
    t.send(await encrypt(flow.publicKey,t.id,code));expect(t.confirmed).not.toHaveBeenCalled();
    const old=setup({env:{MODE:'old'},startupMs:100});
    await eventual(()=>expect(old.flows.at(-1)).toMatchObject({state:'failed',reason:'update-required'}));
  },15000);
  it('only accepts the exact official approval origins and routes',()=>{
    expect(readClaudeApproval('https://claude.ai/oauth/authorize?code=true\n')).toContain('claude.ai');
    for(const url of ['https://claude.ai.evil.test/oauth/authorize','https://owner@claude.ai/oauth/authorize','https://claude.ai/oauth/authorize#secret','http://claude.ai/oauth/authorize'])expect(readClaudeApproval(url)).toBeUndefined();
  },15000);
});

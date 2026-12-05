// Local review with the real Worker, daemon link and encryption. The CLI is a synthetic fixture.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkerId } from '@pitwall/protocol';
import { Store } from '../../daemon/src/store/store.ts';
import { Logins } from '../../daemon/src/logins.ts';
import { pair, startLink } from '../../daemon/src/link/index.ts';
import { startDashboard, signIn } from '../test/harness.ts';
import { approve, ownerLink } from './dev.ts';

const dashboard=await startDashboard(), {origin}=dashboard, cookie=await signIn(origin);
const home=mkdtempSync(join(tmpdir(),'pw-claude-review-'));
const store=Store.open(join(home,'store.db'));
for(const tool of ['claude','codex'] as const)store.upsertWorker({id:WorkerId.parse(tool),tool,login:'missing',plan:'unknown',limits:[]});
const logins=new Logins({store,check:async()=>store.savedClaudeLogin?'present':'absent',claude:[process.execPath,fileURLToPath(new URL('../../daemon/src/fixtures/claude-browser-login.mjs',import.meta.url))]});
const approvals:Promise<void>[]=[];
await pair({home,dashboardUrl:origin,name:'Simulated sign-in review',pollMs:100,showCode:code=>{approvals.push(approve(origin,cookie,code))}});await Promise.all(approvals);
const link=startLink({store,home,dashboardUrl:origin,followStore:true,onCommand:message=>{logins.handle(message)}});
const {url}=await ownerLink(origin,cookie);
writeFileSync('/tmp/pitwall-claude-review-private.json',JSON.stringify({origin,signInUrl:url}),{mode:0o600});
console.log('Local simulated Claude sign-in review: '+origin);
console.log('Private local owner link: /tmp/pitwall-claude-review-private.json');
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void(async()=>{link.close();await logins.close();store.close();await dashboard.server.close();process.exit(0)})()});
await new Promise(()=>{});

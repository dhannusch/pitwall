import { noComputers } from '../material/empty.ts';
import { z } from "zod";
import { GithubLogin, LoginFlow, LoginTarget, Worker } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";
import { logos } from "../floor/logos.ts";
import { page } from "../material/shell.ts";
import { pwaHead } from "../pwa/index.ts";
import { encryptCompletionScript } from "./encryption.ts";

export const LoginCommand = z.object({ daemon: z.string().min(1).max(100), tool: LoginTarget, action: z.enum(["start", "cancel", "check"]), flow: z.uuid().optional() });
const State = z.object({
  daemons: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })), daemon: z.string().nullable(),
  workers: z.array(Worker), claudeBrowser: z.boolean().default(false),
  // `github` is null until the daemon reports the GitHub CLI's status. Older daemons never do.
  github: GithubLogin.nullable().default(null),
  flows: z.object({ claude: LoginFlow.nullable(), codex: LoginFlow.nullable(), github: LoginFlow.nullable().default(null) }),
});
const reasons = { canceled: "Sign-in canceled.", expired: "This code expired. Start again for a new code.", unreadable: "The tool did not show a sign-in code. Try again.", "tool-error": "The tool could not confirm sign-in. Start again for a new code.", unsupported: "Update Pitwall on this computer to enable browser sign-in.", interrupted: "The computer restarted during sign-in. Start again.", "update-required": "Update Claude Code to 2.1.332 or later, then try again. Ask your agent to update it.", "invalid-code": "That code could not be confirmed. Start sign-in again." };
const githubReasons: Partial<Record<keyof typeof reasons, string>> = { unreadable: "The GitHub CLI did not show a sign-in code. Try again.", "tool-error": "The GitHub CLI could not confirm sign-in. Start again for a new code.", unsupported: "Update Pitwall on this computer to connect GitHub." };
const githubLabels: Record<GithubLogin, string> = { ok: "Signed in", missing: "Sign-in needed", "not-installed": "GitHub CLI not installed" };
const inFlight = (flow: LoginFlow | null) => !!flow && ["starting", "waiting", "browser", "completing"].includes(flow.state);

// GitHub is not a worker. Its login is the GitHub CLI's, which workers use to push branches and open pull requests.
function githubCard(state: z.infer<typeof State>, disabled: string): string {
  const login = state.github;
  // The reported login is the truth. A succeeded flow only counts while it is ok.
  const flow = state.flows.github?.state === "succeeded" && login !== "ok" ? null : state.flows.github;
  const active = inFlight(flow);
  const command = (action: string, text: string) => `<button type="button" data-action="${action}" data-tool="github"${flow ? ` data-flow="${esc(flow.id)}"` : ""}${disabled}>${text}</button>`;
  const label = login === null ? "Update needed" : githubLabels[login];
  const about = '<p>Workers use this login to push branches and open pull requests. The login stays with the GitHub CLI on this computer.</p>';
  let detail = login === null ? '<p>Update Pitwall on this computer to connect GitHub. Ask your agent to install the latest version and restart its idle Pitwall service.</p>'
    : login === "not-installed" ? `${about}<p>Install the GitHub CLI from <a href="https://cli.github.com" target="_blank" rel="noopener noreferrer">cli.github.com</a> on this computer, then press Check sign-in.</p>`
    : `${about}<p>Open the sign-in page on any computer or phone and enter the code shown here.</p>`;
  if (flow?.state === "waiting") detail += `<div class="device"><span>Your one-time code</span><strong class="device-code">${esc(flow.code)}</strong><a href="${esc(flow.url)}" target="_blank" rel="noopener noreferrer">Open GitHub sign-in ↗</a><p>Expires <time datetime="${flow.expiresAt.toISOString()}" data-local>${esc(flow.expiresAt.toUTCString())}</time></p></div>`;
  if (flow?.state === "starting") detail += '<p role="status">Waiting for the GitHub CLI to show a code…</p>';
  if (flow?.state === "completing") detail += '<p role="status">Confirming sign-in with GitHub…</p>';
  if (flow?.state === "failed") detail += `<p role="status">${githubReasons[flow.reason] ?? reasons[flow.reason]}</p>`;
  if (flow?.state === "succeeded") detail = `<p role="status">Sign-in confirmed. New jobs can push to GitHub.</p>${about}`;
  const start = login === "ok" || login === "missing" ? command("start", login === "ok" ? "Sign in again" : "Sign in to GitHub") : "";
  const check = login === null ? "" : command("check", "Check sign-in");
  return `<section class="well signin" data-tool-state="github" data-state="${flow?.state ?? "idle"}" data-login="${login ?? "unknown"}"><h2><img src="${logos.github}" width="25" height="25" alt="">GitHub</h2><p class="login-label">${flow?.state === "succeeded" ? "Connected" : label}</p>${detail}<div class="signin-actions">${active ? command("cancel", "Cancel sign-in") : start + check}</div></section>`;
}
export function renderLogins(raw: unknown): string {
  const state = State.parse(raw);
  const computer = state.daemons.find(d => d.id === state.daemon);
  if (!computer) return noComputers("Tool sign-in", "Manage Claude Code, Codex and GitHub sign-ins on your computers.");
  const disabled = computer.connected ? "" : " disabled";
  return `<div data-daemon="${esc(computer.id)}"><header class="overview"><div><h1>Tool sign-in</h1><p class="lede">Logins stay with the tools on your computer.</p></div><label class="computer">Computer<select id="computer">${state.daemons.map(d => `<option value="${esc(d.id)}"${d.id === computer.id ? " selected" : ""}>${esc(d.name)}${d.connected ? "" : " · Offline"}</option>`).join("")}</select></label></header>${computer.connected ? "" : '<p class="notice">Computer offline. Showing its last known sign-in state.</p>'}<div class="signin-grid">${(["claude", "codex", "github"] as const).map(tool => {
    if (tool === "github") return githubCard(state, disabled);
    const name = tool === "claude" ? "Claude Code" : "Codex";
    const worker = state.workers.find(w => w.tool === tool);
    const label = worker?.login === "ok" ? "Signed in" : worker?.login === "expired" ? "Sign-in expired" : worker ? "Sign-in needed" : "Not checked yet";
    // The worker's reported login is the truth. A succeeded flow only counts while it is ok.
    const stored = state.flows[tool];
    const flow = stored?.state === "succeeded" && worker?.login !== "ok" ? null : stored;
    const running = flow && ["starting", "waiting", "browser", "completing"].includes(flow.state);
    const command = (action: string, text: string) => `<button type="button" data-action="${action}" data-tool="${tool}"${flow ? ` data-flow="${esc(flow.id)}"` : ""}${disabled}>${text}</button>`;
    let detail = tool === "claude" ? state.claudeBrowser ? '<p>Approve sign-in on Claude’s website, then return here with its one-time code. Your login stays with Claude Code on this computer.</p>' : '<p>Update Pitwall on this computer to enable Claude browser sign-in. Ask your agent to install the latest version and restart its idle Pitwall service.</p>' : '<p>Open the sign-in page on any computer or phone and enter the code shown here.</p>';
    if (flow?.state === "browser") detail = `<div class="device"><a class="button" href="${esc(flow.url)}" target="_blank" rel="noopener noreferrer">Open Claude sign-in ↗</a><p>Approve access on Claude’s website, then paste its complete code below.</p><form data-claude-completion data-flow="${esc(flow.id)}" data-public-key="${esc(flow.publicKey)}"><label for="claude-completion">One-time completion code</label><input id="claude-completion" type="password" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="2050" required aria-describedby="claude-code-help"${disabled}><p id="claude-code-help" class="code-help">Include the # in the middle. This code is sent privately to your computer and isn’t saved by the dashboard.</p>${flow.invalidCode ? '<p role="status">That code wasn’t accepted. Copy the complete code from Claude and try again.</p>' : ''}<button type="submit" disabled>Complete sign-in</button></form><p>Expires <time datetime="${flow.expiresAt.toISOString()}" data-local>${esc(flow.expiresAt.toUTCString())}</time></p></div>`;
    if (flow?.state === "completing") detail += '<p role="status">Confirming sign-in with Claude…</p>';
    if (flow?.state === "waiting") detail += `<div class="device"><span>Your one-time code</span><strong class="device-code">${esc(flow.code)}</strong><a href="${esc(flow.url)}" target="_blank" rel="noopener noreferrer">Open Codex sign-in ↗</a><p>Expires <time datetime="${flow.expiresAt.toISOString()}" data-local>${esc(flow.expiresAt.toUTCString())}</time></p></div>`;
    if (flow?.state === "starting") detail += `<p role="status">${tool === "claude" ? 'Opening Claude’s sign-in…' : 'Waiting for Codex to show a code…'}</p>`;
    if (flow?.state === "failed") detail += `<p role="status">${reasons[flow.reason]}</p>`;
    if (flow?.state === "succeeded") detail = '<p role="status">Sign-in confirmed. New jobs can use this login.</p><p>Your login stays with the tool on this computer.</p>';
    return `<section class="well signin" data-tool-state="${tool}" data-state="${flow?.state ?? 'idle'}" data-login="${worker?.login ?? 'unknown'}"><h2><img src="${logos[tool]}" width="25" height="25" alt="">${name}</h2><p class="login-label">${flow?.state === 'succeeded' ? 'Connected' : label}</p>${detail}<div class="signin-actions">${running ? command("cancel", "Cancel sign-in") : tool === "codex" || state.claudeBrowser ? command("start", worker?.login === "ok" ? "Sign in again" : "Sign in to " + name) : ""}${running ? "" : command("check", tool === 'claude' ? 'Check sign-in' : 'I signed in')}</div></section>`;
  }).join("")}</div></div>`;
}
const style = `#claude-completion{display:block;width:100%;margin-top:8px;border:1px solid var(--muted);background:var(--raised);box-shadow:var(--well-shadow)}#claude-completion:focus-visible{outline:2px solid var(--pend);outline-offset:2px}.signin-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:22px;margin-top:25px}.signin{padding:28px;min-width:0}.signin h2{display:flex;gap:10px;align-items:center;font-size:21px}.signin p{line-height:1.7;margin:14px 0}.login-label{font-weight:650}.signin-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:24px}.device{margin:24px 0;padding:22px;border:1px solid var(--line);border-radius:10px}.device-code{display:block;font-family:monospace;font-size:30px;letter-spacing:.07em;margin:12px 0;overflow-wrap:anywhere}.computer{display:flex;flex-direction:column;gap:8px}.computer select{max-width:100%}#login-notice:empty{display:none}@media(max-width:720px){.signin-grid{grid-template-columns:1fr}.signin{padding:22px}.overview{align-items:start;gap:20px;flex-direction:column}}`;
const client = `{
${encryptCompletionScript}
const root=document.querySelector('#logins'),notice=document.querySelector('#login-notice');let busy=false,polling=false;
const completionButton=()=>{const form=root.querySelector('[data-claude-completion]');if(!form)return;const input=form.querySelector('input');form.querySelector('button').disabled=busy||input.disabled||!input.value.trim()};
root.addEventListener('input',e=>{if(e.target.id==='claude-completion')completionButton()});
const update=async signal=>{if(polling||busy)return;polling=true;try{const focused=document.activeElement;const focus=focused?.dataset?.action;const tool=focused?.dataset?.tool;const r=await fetch('/api/logins/view'+location.search,{cache:'no-store',signal});if(!r.ok)throw Error('Could not refresh sign-ins.');const html=await r.text();const entry=root.querySelector('[data-claude-completion]');const editing=entry&&(entry.contains(focused)||entry.querySelector('input').value)?entry.dataset.flow:null;if(editing&&html.includes('data-state="browser"')&&html.includes('data-flow="'+editing+'"'))return;if(root.innerHTML!==html){root.innerHTML=html;if(focus)root.querySelector('[data-action="'+focus+'"][data-tool="'+tool+'"]')?.focus()}const claude=root.querySelector('[data-tool-state="claude"]')?.dataset;if(claude?.state==='succeeded'&&claude.login==='ok')notice.textContent='Claude Code is connected.';else if(claude?.state==='failed'||notice.textContent==='Claude Code is connected.')notice.textContent='';completionButton()}finally{polling=false}};
const lostText='Connection lost. Showing the last known state.';
const live=pitwallLive(update,1500,lost=>{if(lost)notice.textContent=lostText;else if(notice.textContent===lostText)notice.textContent=''});
const refresh=()=>live.refresh();
root.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-claude-completion]');if(!form)return;e.preventDefault();if(busy)return;
  const input=form.querySelector('input');let code=input.value.trim();
  if(!/^[A-Za-z0-9_-]{8,1024}#[A-Za-z0-9_-]{8,1024}$/.test(code)){notice.textContent='Paste the complete code from Claude, including the # in the middle.';input.focus();return}
  busy=true;const button=form.querySelector('button');button.disabled=true;input.value='';notice.textContent='Sending your code privately…';
  try{const envelope=await encryptCompletion(form.dataset.publicKey,form.dataset.flow,code);code='';const r=await fetch('/api/logins/claude/complete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({daemon:root.querySelector('[data-daemon]').dataset.daemon,flow:form.dataset.flow,envelope})});if(!r.ok){const b=await r.json();throw Error(b.error||'Could not complete sign-in.')}notice.textContent='Code sent. Waiting for Claude to confirm…'}catch(error){notice.textContent=error.message||'Could not send the code. Try again.'}finally{code='';busy=false;completionButton();button.focus();await refresh()}
});
root.addEventListener('change',e=>{if(e.target.id==='computer')location.href='/logins?daemon='+encodeURIComponent(e.target.value)});
root.addEventListener('click',async e=>{const button=e.target.closest('button[data-action]');if(!button||busy)return;busy=true;button.disabled=true;notice.textContent='';try{const r=await fetch('/api/logins/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({daemon:root.querySelector('[data-daemon]').dataset.daemon,tool:button.dataset.tool,action:button.dataset.action,flow:button.dataset.flow})});if(!r.ok){const b=await r.json();throw Error(b.error||'Could not send sign-in request.')}notice.textContent=button.dataset.action==='check'?'Sign-in check requested.':''}catch(error){notice.textContent=error.message}finally{busy=false;button.disabled=false;await refresh()}});
}`;
export const loginFragment = (raw: unknown) => new Response(renderLogins(raw), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
export const loginPage = (raw: unknown) => page({ title: "Tool sign-in", current: "logins", live: true, head: pwaHead, style, script: client, body: `<p id="login-notice" class="notice" role="status" aria-live="polite"></p><div id="logins">${renderLogins(raw)}</div>` });

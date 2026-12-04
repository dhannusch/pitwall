import { z } from "zod";
import { LoginFlow, Tool, Worker } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";
import { logos } from "../floor/logos.ts";
import { page } from "../material/shell.ts";
import { pwaHead } from "../pwa/index.ts";

export const LoginCommand = z.object({ daemon: z.string().min(1).max(100), tool: Tool, action: z.enum(["start", "cancel", "check"]), flow: z.uuid().optional() });
const State = z.object({
  daemons: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })), daemon: z.string().nullable(),
  workers: z.array(Worker), flows: z.object({ claude: LoginFlow.nullable(), codex: LoginFlow.nullable() }),
});
const reasons = { canceled: "Sign-in canceled.", expired: "This code expired. Start again for a new code.", unreadable: "The tool did not show a sign-in code. Try again.", "tool-error": "The tool could not confirm sign-in. Try again.", unsupported: "Sign in at the computer.", interrupted: "The computer restarted during sign-in. Start again." };
export function renderLogins(raw: unknown): string {
  const state = State.parse(raw);
  const computer = state.daemons.find(d => d.id === state.daemon);
  if (!computer) return '<h1>Tool sign-in</h1><section class="well signin"><h2>Pair a computer</h2><p>Connect the computer where your tools run.</p><a href="/pair">Pair a computer</a></section>';
  const disabled = computer.connected ? "" : " disabled";
  return `<div data-daemon="${esc(computer.id)}"><header class="overview"><div><h1>Tool sign-in</h1><p class="lede">Logins stay with the tools on your computer.</p></div><label class="computer">Computer<select id="computer">${state.daemons.map(d => `<option value="${esc(d.id)}"${d.id === computer.id ? " selected" : ""}>${esc(d.name)}${d.connected ? "" : " · Offline"}</option>`).join("")}</select></label></header>${computer.connected ? "" : '<p class="notice">Computer offline. Showing its last known sign-in state.</p>'}<div class="signin-grid">${(["claude", "codex"] as const).map(tool => {
    const name = tool === "claude" ? "Claude Code" : "Codex";
    const worker = state.workers.find(w => w.tool === tool);
    const label = worker?.login === "ok" ? "Signed in" : worker?.login === "expired" ? "Sign-in expired" : worker ? "Sign-in needed" : "Not checked yet";
    const flow = state.flows[tool];
    const running = flow?.state === "starting" || flow?.state === "waiting";
    const command = (action: string, text: string) => `<button type="button" data-action="${action}" data-tool="${tool}"${flow ? ` data-flow="${esc(flow.id)}"` : ""}${disabled}>${text}</button>`;
    let detail = tool === "claude" ? '<p>Claude Code needs the keyboard on this computer. Open a terminal, run <code>claude</code>, and use <code>/login</code>. Then return here.</p>' : '<p>Open the sign-in page on any computer or phone and enter the code shown here.</p>';
    if (flow?.state === "waiting") detail += `<div class="device"><span>Your one-time code</span><strong class="device-code">${esc(flow.code)}</strong><a href="${esc(flow.url)}" target="_blank" rel="noopener noreferrer">Open Codex sign-in ↗</a><p>Expires <time datetime="${flow.expiresAt.toISOString()}" data-local>${esc(flow.expiresAt.toUTCString())}</time></p></div>`;
    if (flow?.state === "starting") detail += '<p role="status">Waiting for Codex to show a code…</p>';
    if (flow?.state === "failed") detail += `<p role="status">${reasons[flow.reason]}</p>`;
    if (flow?.state === "succeeded") detail += '<p role="status">Sign-in confirmed. New jobs can use this login.</p>';
    return `<section class="well signin"><h2><img src="${logos[tool]}" width="25" height="25" alt="">${name}</h2><p class="login-label">${label}</p>${detail}<div class="signin-actions">${running ? command("cancel", "Cancel sign-in") : tool === "codex" ? command("start", worker?.login === "ok" ? "Sign in again" : "Sign in to Codex") : ""}${running ? "" : command("check", "I signed in")}</div></section>`;
  }).join("")}</div></div>`;
}
const style = `.signin-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;margin-top:25px}.signin{padding:28px;min-width:0}.signin h2{display:flex;gap:10px;align-items:center;font-size:21px}.signin p{line-height:1.7;margin:14px 0}.login-label{font-weight:650}.signin-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:24px}.device{margin:24px 0;padding:22px;border:1px solid var(--line);border-radius:10px}.device-code{display:block;font-family:monospace;font-size:30px;letter-spacing:.07em;margin:12px 0;overflow-wrap:anywhere}.computer{display:flex;flex-direction:column;gap:8px}.computer select{max-width:100%}#login-notice:empty{display:none}@media(max-width:720px){.signin-grid{grid-template-columns:1fr}.signin{padding:22px}.overview{align-items:start;gap:20px;flex-direction:column}}`;
const client = `{
const root=document.querySelector('#logins'),notice=document.querySelector('#login-notice');let busy=false,polling=false;
const refresh=async()=>{if(polling||busy||document.hidden)return;polling=true;try{const focused=document.activeElement;const focus=focused?.dataset?.action;const tool=focused?.dataset?.tool;const r=await fetch('/api/logins/view'+location.search);if(!r.ok)throw Error('Could not refresh sign-ins.');const html=await r.text();if(root.innerHTML!==html){root.innerHTML=html;if(focus)root.querySelector('[data-action="'+focus+'"][data-tool="'+tool+'"]')?.focus()}}catch{notice.textContent='Connection lost. Showing the last known state.'}finally{polling=false}};
root.addEventListener('change',e=>{if(e.target.id==='computer')location.href='/logins?daemon='+encodeURIComponent(e.target.value)});
root.addEventListener('click',async e=>{const button=e.target.closest('button[data-action]');if(!button||busy)return;busy=true;button.disabled=true;notice.textContent='';try{const r=await fetch('/api/logins/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({daemon:root.querySelector('[data-daemon]').dataset.daemon,tool:button.dataset.tool,action:button.dataset.action,flow:button.dataset.flow})});if(!r.ok){const b=await r.json();throw Error(b.error||'Could not send sign-in request.')}notice.textContent=button.dataset.action==='check'?'Sign-in check requested.':''}catch(error){notice.textContent=error.message}finally{busy=false;button.disabled=false;await refresh()}});
setInterval(refresh,1500);
}`;
export const loginFragment = (raw: unknown) => new Response(renderLogins(raw), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
export const loginPage = (raw: unknown) => page({ title: "Tool sign-in", current: "logins", head: pwaHead, style, script: client, body: `<p id="login-notice" class="notice" role="status" aria-live="polite"></p><div id="logins">${renderLogins(raw)}</div>` });

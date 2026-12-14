import { codeInput } from '../material/code-input.ts';
import qr from "qrcode-generator";
import { page } from "../material/shell.ts";
import { esc } from "../floor/html.ts";
import { connectReturn } from "../../access/connect-return.ts";
import type { AccessNotice, Device } from "../../access/store.ts";

const head =
  '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/180.png">';
const style = `
.access{max-width:900px}.access h1{margin-bottom:12px}.access>p{color:var(--muted);max-width:65ch}.access h2{margin:20px 0 8px}.access .actions{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}.access .access-notice{padding:18px 20px;border-radius:16px;background:var(--raised);box-shadow:var(--raised-shadow);margin:18px 0}.access-notice p{color:var(--muted);margin-top:6px}.access label{display:block;margin:22px 0 8px}.access input,.access textarea{width:100%;min-height:48px;padding:12px 14px}.access textarea{font-family:var(--mono);font-size:12px;resize:vertical}.access .device-row{display:flex;gap:20px;align-items:center;padding:24px 0;border-bottom:1px solid var(--dash)}.device-row>div{flex:1}.device-row p{color:var(--muted);font-size:13px;margin-top:6px}.device-row .badge{margin-left:8px}.access .fine{font-size:12px;color:var(--muted);margin-top:14px}.access .codebox{font:500 28px var(--mono);letter-spacing:.08em;text-align:center;border-radius:14px;background:var(--well);padding:25px 10px;margin:22px 0}.access .section-rule{border-top:1px solid var(--dash);padding-top:22px;margin-top:28px}.access a:not(.button){display:inline-block;min-height:36px;padding-top:7px}.access .button,.access button{text-align:center}.access ol{padding-left:22px;color:var(--muted)}.access li{margin-top:14px}.access #qr{background:white;color:#141b2d;border-radius:12px;padding:16px;width:fit-content;margin:20px auto}.access #qr svg{display:block;width:210px;height:210px}.access .code-input{text-transform:uppercase;letter-spacing:.12em;font-family:var(--mono)}.access #feedback{color:var(--muted);min-height:24px;margin-top:18px}.access dialog{border:1px solid var(--edge);border-radius:22px;padding:28px;max-width:450px;background:var(--frame);color:var(--text);box-shadow:var(--float-shadow)}.access dialog::backdrop{background:var(--backdrop)}.access dialog p{margin-top:12px;color:var(--muted)}.solo-card .access h1{font-size:32px}.solo-card .access .primary{width:100%}@media(max-width:600px){.access h1{font-size:32px}.access .device-row{flex-wrap:wrap}.device-row button{margin-left:auto}.device-row h3 .badge{margin:6px 0}.access #qr svg{width:190px;height:190px}}
`;
const common = `
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
const feedback=document.querySelector('#feedback');
const say=text=>{if(feedback)feedback.textContent=text};
const post=async(path,body)=>{const res=await fetch('/api/access/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await res.json();if(!res.ok)throw Error(data.error||'Try again.');return data};
const run=fn=>async event=>{event?.preventDefault();const b=event?.submitter||event?.currentTarget; if(b)b.disabled=true;try{await fn(event)}catch(e){say(e.message)}finally{if(b)b.disabled=false}};
const copy=async value=>{try{await navigator.clipboard.writeText(value);say('Copied. Keep it private.')}catch{say('Select the value and copy it manually.')}};
`;
function solo(title: string, body: string, script = "", status = 200, first = "") {
  return page({
    title,
    first,
    style,
    head,
    status,
    body: `<div class="access">${body}<p id="feedback" role="status" aria-live="polite"></p></div>`,
    script: common + codeInput + script,
  });
}
const appOnly = `document.querySelectorAll('[data-app-only]').forEach(el=>el.hidden=!standalone());document.querySelectorAll('[data-browser-only]').forEach(el=>el.hidden=standalone());`;
export function signedOut(): Response {
  return solo(
    "Sign in",
    `<h1>Sign in to Pitwall</h1><div data-browser-only><h2>Set up on iPhone</h2><ol><li>In Safari, choose Share → Add to Home Screen.</li><li>Open Pitwall from its new Home Screen icon.</li><li>Choose Sign in with a device. Approve its code from Devices on your signed-in laptop.</li></ol><h2>Sign in on this browser</h2><p>On a signed-in device, open Devices to create a private sign-in link, then open that link here.</p></div><div data-app-only hidden><p>This Home Screen app signs in separately from Safari.</p><div class="actions"><a class="button primary" href="/device-sign-in">Sign in with a device</a></div></div><div class="actions"><a href="/recover">Recover access</a></div>`,
    appOnly,
    401,
  );
}
const expiredText = `<h1>This sign-in has expired.</h1><p>Links and codes work once and expire after five minutes. On a signed-in device, open Devices to create a new link.</p><div data-app-only hidden><a class="button primary" href="/device-sign-in">Get a new device code</a></div><div class="actions"><a href="/recover">Recover access</a></div>`;
export function expired(): Response {
  return solo("Sign-in ended", expiredText, appOnly, 410);
}
// Runs first on the sign-in page, before theme setup or any other script. It takes the link
// secret from the fragment and removes it from the address bar and history at once. A link opened
// in a tab already on /auth arrives as a hashchange, which replaces any earlier secret. The secret
// leaves the page only in the same-origin POST body.
export const takeLinkSecret = `{
let secret='';
const show=()=>{const ready=document.getElementById('sign-in-ready');if(!ready)return;document.getElementById('link-token').value=secret;ready.hidden=!secret;document.getElementById('no-link').hidden=!!secret};
const take=()=>{const fragment=location.hash.slice(1);history.replaceState(null,'',location.pathname+location.search);secret=/^[A-Za-z0-9_-]{20,128}$/.test(fragment)?fragment:'';show()};
take();addEventListener('hashchange',take);document.addEventListener('DOMContentLoaded',show);
}`;
/**
 * The /auth page. When a press was refused, it says the link expired. Either way it keeps the
 * fragment script and the form, so a fresh link opened in the same tab can still sign in.
 */
export function signIn(state: "new" | "expired" = "new"): Response {
  const missing = state === "expired"
    ? expiredText
    : `<h1>Sign in to Pitwall</h1><p>This page needs the full private link. Open the link again, or request a new one from a signed-in device.</p><div class="actions"><a href="/recover">Recover access</a></div>`;
  return solo(
    state === "expired" ? "Sign-in ended" : "Sign in",
    `<section id="sign-in-ready" hidden><h1>Sign in to Pitwall</h1><p>This private link works once and expires after five minutes.</p><form method="post" action="/auth" id="sign-in-form"><input type="hidden" name="token" id="link-token"><div class="actions"><button class="primary">Sign in</button></div></form><p class="fine">First sign-in permanently disables the installation admin key.</p></section><section id="no-link">${missing}</section>`,
    state === "expired" ? appOnly : "",
    state === "expired" ? 410 : 200,
    takeLinkSecret,
  );
}
export function oldLink(): Response {
  return solo(
    "Request a new link",
    `<h1>Request a new sign-in link.</h1><p>This link uses an older format that Pitwall no longer accepts. On a signed-in device, open Devices to create a new link.</p><div data-app-only hidden><a class="button primary" href="/device-sign-in">Get a new device code</a></div><div class="actions"><a href="/recover">Recover access</a></div>`,
    appOnly,
    410,
  );
}
const date = (at: number) =>
  `<time datetime="${new Date(at).toISOString()}">${esc(new Date(at).toISOString().slice(0, 10))}</time>`;
export function devices(state: {
  devices: Device[];
  notices: AccessNotice[];
}, recovered = false): Response {
  const rows = state.devices
    .map(
      (d) =>
        `<div class="device-row"><div><h3>${esc(d.name)} ${d.current ? '<span class="badge">This device</span>' : ""}</h3><p>Last used ${date(d.lastUsedAt)} · Signed in ${date(d.createdAt)}</p><p>Idle expiry ${date(d.idleAt)} · Renew before ${date(d.hardAt)}</p>${d.current && !d.notificationsEnabled ? '<a href="/notifications">Enable notifications on this device</a>' : ""}${d.current && d.renewalDue ? '<a href="/renew">Renew this device</a>' : ""}</div>${d.current ? '<a class="button" href="/sign-out">Sign out</a>' : `<button data-revoke="${d.id}">Revoke</button>`}</div>`,
    )
    .join("");
  return page({
    title: "Devices",
    current: "devices",
    mainClass: "access",
    head,
    style,
    body: `<h1>Devices</h1>${recovered?'<section class="access-notice" role="status"><h2>Recovery complete</h2><p>You’re signed in on this browser. Your other devices were signed out. To reconnect your phone, open the Home Screen app and approve its new code here, then re-enable notifications.</p></section>':''}<p>Manage browsers and apps signed in to Pitwall.</p><div class="actions"><a class="button primary" href="/devices/approve">Approve a device</a><button id="make-link">Create sign-in link</button><a class="button" href="/renew">Renew this device</a></div><section id="shared-link" hidden><h2>Sign in another browser</h2><div id="qr"></div><p id="link-expiry"></p><textarea id="private-link" readonly aria-label="Private sign-in link"></textarea><div class="actions"><button id="copy-link">Copy private link</button></div><p class="fine">Anyone with this unused link can access Pitwall. For the iPhone Home Screen app, approve a code inside the app instead.</p></section>${state.notices.map((n) => `<section class="access-notice"><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p></section>`).join("")}${rows}<p class="fine">Using Pitwall extends your session by 30 days, up to its hard deadline. Deadlines are staggered by device, no later than 180 days. Background polling and notifications do not extend sessions.</p><section class="section-rule"><h2>Set up the iPhone app</h2><ol><li>Open this dashboard in Safari. Choose Share → Add to Home Screen.</li><li>Open Pitwall from the Home Screen and choose Sign in with a device.</li><li>Approve the displayed code here, or in Safari on the same phone.</li></ol><a href="/notifications">Notification settings</a></section><section class="section-rule"><h2>Sign out everywhere</h2><p>Ends every owner session and cancels pending sign-ins. Computers and running jobs stay connected.</p><div class="actions"><button id="all" class="danger">Sign out everywhere</button></div></section><p id="feedback" role="status" aria-live="polite"></p><dialog id="confirm"><h2 id="confirm-title"></h2><p id="confirm-text"></p><div class="actions"><button id="yes" class="danger">Confirm</button><button id="no">Cancel</button></div></dialog>`,
    script:
      common + codeInput +
      `
let linkRequest=null;document.querySelector('#make-link').onclick=run(async()=>{linkRequest??=crypto.randomUUID();const data=await post('link',{request:linkRequest});document.querySelector('#shared-link').hidden=false;document.querySelector('#private-link').value=data.url;document.querySelector('#qr').innerHTML=data.qr;const expiry=document.querySelector('#link-expiry');const tick=()=>{const seconds=Math.max(0,Math.ceil((data.expiresAt-Date.now())/1000));expiry.textContent=seconds?'Private · One use · Expires in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'Expired. Create another link.';if(!seconds){clearInterval(timer);document.querySelector('#private-link').value='';document.querySelector('#qr').replaceChildren();linkRequest=null}};const timer=setInterval(tick,1000);tick()});document.querySelector('#copy-link').onclick=()=>copy(document.querySelector('#private-link').value);
const dialog=document.querySelector('#confirm');let operation;
const confirm=(title,text,fn)=>{document.querySelector('#confirm-title').textContent=title;document.querySelector('#confirm-text').textContent=text;operation=fn;dialog.showModal()};document.querySelector('#no').onclick=()=>dialog.close();document.querySelector('#yes').onclick=run(async()=>{await operation();dialog.close()});
document.querySelectorAll('[data-revoke]').forEach(button=>button.onclick=()=>confirm('Revoke this device?','It will be signed out immediately and stop receiving notifications. Other devices and jobs keep working.',async()=>{await post('revoke',{id:button.dataset.revoke});location.reload()}));document.querySelector('#all').onclick=()=>confirm('Sign out every device?','This includes this browser. You will need a newly set Cloudflare recovery key to sign in again.',async()=>{await post('everywhere',{});location.href='/'});
`,
  });
}
export function approvePage(): Response {
  return page({
    title: "Approve a device",
    current: "devices",
    mainClass: "access",
    style,
    body: `<h1>Approve a device</h1><p>Enter the code shown in Pitwall on your phone or another browser. This approves dashboard sign-in or renewal.</p><form id="review-form"><label for="code">Sign-in code</label><input data-code-input class="code-input" id="code" autocapitalize="characters" spellcheck="false" maxlength="9" autocomplete="off" placeholder="ABCD-EFGH" required><div class="actions"><button class="primary">Review device</button></div></form><p class="fine">Only approve a code from your own device. Browser details are reported by the browser and cannot prove identity.</p><section id="review" hidden><h2 id="review-title"></h2><p id="review-detail"></p><div class="actions"><button id="approve" class="primary">Approve</button><button id="deny">Deny</button></div></section><p id="feedback" role="status"></p>`,
    script:
      common + codeInput +
      `
let code;document.querySelector('#review-form').onsubmit=run(async()=>{code=document.querySelector('#code').value;const d=await post('review',{code});document.querySelector('#review').hidden=false;document.querySelector('#review-title').textContent=d.renew?'Renew this device?':'Sign in this device?';document.querySelector('#review-detail').textContent=d.name+' · '+d.code+'. Check that this matches the device you are holding.'});for(const deny of [false,true])document.querySelector(deny?'#deny':'#approve').onclick=run(async()=>{await post('approve',{code,deny});document.querySelector('#review').hidden=true;say(deny?'Request denied.':'Approved. Return to the waiting device.')});
`,
  });
}
export function deviceSignIn(renew = false, url?: URL): Response {
  const target = !renew && url ? connectReturn(url.searchParams.get("return"), url.origin) : null;
  const destination = target === null
    ? JSON.stringify(renew ? "/devices" : "/notifications")
    : `(${connectReturn.toString()})(${JSON.stringify(target).replaceAll("<", "\\u003c")}, location.origin) ?? "/notifications"`;
  const body = `<h1>${renew ? "Renew this device" : "Sign in with a device"}</h1><p>${renew ? "Another signed-in device must approve renewal. This device cannot approve itself." : "Approve this app from a device where you are already signed in."}</p><div class="actions"><button class="primary" id="start">${renew ? "Get renewal code" : "Get sign-in code"}</button></div><section id="waiting" hidden><div class="codebox" id="device-code"></div><p>On your other signed-in device, open <b>Settings → Devices → Approve a device</b> and enter this code.</p><p id="remaining" role="status"></p></section><p class="fine">Keep this app open while waiting. Codes expire after five minutes.</p><a href="${renew ? "/devices" : "/recover"}">${renew ? "Back to Devices" : "Recover access"}</a><p id="feedback" role="status"></p>`;
  const script =
    common +
    `
let active=false;document.querySelector('#start').onclick=run(async()=>{if(active)return;const data=await post('start',{request:Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''),standalone:standalone(),renew:${renew}});active=true;document.querySelector('#device-code').textContent=data.code;document.querySelector('#waiting').hidden=false;document.querySelector('#start').hidden=true;const poll=async()=>{if(Date.now()>=data.expiresAt){active=false;location.href='/sign-in-expired';return}document.querySelector('#remaining').textContent='Waiting for approval · '+Math.ceil((data.expiresAt-Date.now())/1000)+' seconds left';try{const result=await post('claim',{claim:data.claim});if(result.state==='done'){active=false;location.href=${destination};return}if(result.state==='gone'){active=false;location.href='/sign-in-expired';return}}catch(e){say(e.message)}if(active)setTimeout(poll,2000)};poll()});
`;
  return renew
    ? page({
        title: "Renew this device",
        current: "devices",
        mainClass: "access",
        head,
        style,
        body,
        script,
      })
    : solo("Sign in with a device", body, script.slice(common.length));
}
export function signOutPage(last: boolean): Response {
  return page({
    title: "Sign out",
    current: "devices",
    mainClass: "access",
    style,
    body: `<h1>Sign out this device?</h1><p>${last ? "This is your last signed-in device. You will need to set a new Cloudflare recovery key to sign in again." : "You can sign in again with approval from another signed-in device."}</p><form method="post" action="/auth/sign-out"><div class="actions"><button class="danger">Sign out</button><a href="/devices">Cancel</a></div></form>`,
  });
}
export function recoveryPage(): Response {
  return solo(
    "Recover access",
    `<h1>Recover access</h1><p>Create a key here, set it in Cloudflare, then return to authorize recovery.</p><label for="recovery-key">New recovery key</label><textarea id="recovery-key" readonly autocomplete="off" spellcheck="false"></textarea><div class="actions"><button id="copy-key">Copy key</button><button id="generate">Generate another</button></div><ol><li>Open your Cloudflare account → Workers & Pages → your Pitwall Worker → Settings.</li><li>Under <b>Runtime variables and secrets</b>, find <code>PITWALL_ADMIN_KEY</code> and choose <b>Edit</b>.</li><li>Choose <b>Rotate</b>, paste the copied key, then choose <b>Deploy</b>. Saving a version alone does not activate recovery.</li><li>Return here and continue below.</li></ol><div class="access-notice">Recovery signs out every owner device and cancels pending sign-ins. Paired computers and jobs stay connected.</div><button class="primary" id="recover">I deployed this key. Recover access</button><section id="recovered" hidden><h2>Key accepted. Finish signing in.</h2><p>All previous device sessions have ended. Use the button below to finish recovery on this browser.</p><p id="expires"></p><form method="post" action="/auth" id="finish-recovery"><input type="hidden" name="token" id="recovery-token"><button class="primary" id="open-link">Finish recovery and sign in</button></form><button id="copy-recovery">Copy private sign-in link</button><p class="fine">The key is consumed. If the link expires, generate and deploy another new key.</p></section>`,
    `
const key=document.querySelector('#recovery-key');let request=crypto.randomUUID();const generate=()=>{key.value=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');request=crypto.randomUUID()};generate();document.querySelector('#generate').onclick=generate;document.querySelector('#copy-key').onclick=()=>copy(key.value);document.querySelector('#recover').onclick=run(async()=>{const data=await post('recover',{key:key.value,request});key.value='';document.querySelector('#recover').hidden=true;document.querySelector('#generate').hidden=true;document.querySelector('#copy-key').hidden=true;document.querySelector('#recovered').hidden=false;const link=document.querySelector('#open-link');document.querySelector('#recovery-token').value=new URL(data.url).hash.slice(1);document.querySelector('#copy-recovery').onclick=()=>copy(data.url);const timer=setInterval(()=>{const left=Math.max(0,Math.ceil((data.expiresAt-Date.now())/1000));document.querySelector('#expires').textContent=left?'One use · Expires in '+left+' seconds':'Expired. Generate and deploy a new key to recover again.';if(!left){clearInterval(timer);link.disabled=true;document.querySelector('#copy-recovery').disabled=true}},1000)});
`,
  );
}
export function qrSvg(url: string): string {
  const code = qr(0, "M");
  code.addData(url);
  code.make();
  return code.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}

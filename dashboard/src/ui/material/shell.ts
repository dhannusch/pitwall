import { settingsGear } from './icons.ts';
import { symbol } from "../floor/identity.ts";
import { esc } from "../floor/html.ts";
import { fonts } from "./fonts.ts";
import { material } from "./style.ts";
import { notificationNavigation } from "../pwa/navigation.ts";
import { liveIndicator, liveScript, liveStyle } from "./live.ts";

export type Destination = "floor" | "connectors" | "logins" | "loadout" | "notifications" | "pair" | "devices" | "settings";

const icon = (paths: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const destinations: readonly { id: Destination; href: string; label: string; icon: string }[] = [
  { id: "floor", href: "/", label: "Jobs", icon: icon('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>') },
  { id: "loadout", href: "/loadout", label: "Loadout", icon: icon('<path d="M4 6h9M19 6h1M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="16" cy="6" r="2.2"/><circle cx="9" cy="12" r="2.2"/><circle cx="17" cy="18" r="2.2"/>') },
  { id: "settings", href: "/settings", label: "Settings", icon: settingsGear },
];
const moon = icon('<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>');
const sun = icon('<circle cx="12" cy="12" r="3.8"/><path d="M12 2.5v2.3M12 19.2v2.3M2.5 12h2.3M19.2 12h2.3M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>');


// Runs in <head> so a saved choice applies before the first paint. With no saved choice the
// stylesheet follows prefers-color-scheme.
const themeInit = "try{const t=localStorage.getItem('pitwall-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}";
const themeToggle = `{
const buttons=[...document.querySelectorAll('[data-theme-toggle]')];
const current=()=>document.documentElement.dataset.theme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
const show=()=>{const dark=current()==='dark';for(const button of buttons){const text=button.classList.contains('rail-utility')?'Theme':dark?'Use Frost':'Use Night';button.innerHTML=(dark?${JSON.stringify(sun)}:${JSON.stringify(moon)})+(button.classList.contains('rail-utility')?'':'<span>'+text+'</span>');const label=dark?'Switch to light theme':'Switch to dark theme';button.setAttribute('aria-label',label);button.title=label}};
show();matchMedia('(prefers-color-scheme: dark)').addEventListener('change',show);
for(const button of buttons)button.addEventListener('click',()=>{const value=current()==='dark'?'light':'dark';document.documentElement.dataset.theme=value;try{localStorage.setItem('pitwall-theme',value)}catch{}show()});
}`;

// The Worker doesn't know the viewer's time zone, so pages render UTC and this rewrites each
// <time data-local> into local time, including ones a page adds later while polling.
const localTimes = `{
const day=d=>d.toDateString();
const clock=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'});
const dated=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const full=new Intl.DateTimeFormat(undefined,{dateStyle:'full',timeStyle:'long'});
const run=()=>{for(const el of document.querySelectorAll('time[datetime]')){if(el.dataset.shown===el.dateTime)continue;const d=new Date(el.dateTime);if(Number.isNaN(d.getTime()))continue;el.dataset.shown=el.dateTime;el.title=full.format(d);if(el.hasAttribute('data-local'))el.textContent=day(d)===day(new Date())?clock.format(d):dated.format(d)}};
run();new MutationObserver(run).observe(document.body,{childList:true,subtree:true});
}`;

function rail(current: Destination): string {
  const active = current === "floor" || current === "loadout" ? current : "settings";
  const items = destinations.map(d => `<a data-primary-nav class="rail-item" href="${d.href}" aria-label="${d.label}" title="${d.label}"${d.id === active ? ' aria-current="page"' : ""}>${d.icon}<span class="rail-label">${d.label}</span></a>`).join("");
  return `<nav class="rail" aria-label="Main"><div class="rail-inner"><a class="rail-mark" href="/" aria-label="Pitwall home">${symbol}</a><span class="rail-rule" aria-hidden="true"></span>${items}<span class="rail-gap" aria-hidden="true"></span>
<button type="button" class="rail-item rail-utility" data-theme-toggle aria-label="Switch theme">${moon}</button>
<a class="rail-item rail-utility" href="/sign-out" aria-label="Sign out" title="Sign out"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H10M9 12h11m-4-4 4 4-4 4"/></svg></a></div></nav>`;
}

const accessActivity = `{
let last=0;
const touch=async()=>{if(document.visibilityState!=='visible'||Date.now()-last<60000)return;last=Date.now();try{const r=await fetch('/api/access/touch',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});if(r.status===401)location.href='/sign-in-expired'}catch{}};
touch();for(const event of ['pointerdown','keydown','touchstart'])addEventListener(event,e=>{if(e.isTrusted)touch()},{passive:true});document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')touch()});
const check=()=>{if(document.visibilityState!=='visible')return;fetch('/api/access/state').then(r=>{if(r.status===401){location.href='/sign-in-expired';return null}return r.ok?r.json():null}).then(state=>{const current=state?.devices?.find(d=>d.current),box=document.querySelector('#access-warning');if(!box)return;box.hidden=!current?.renewalDue;if(current?.renewalDue){box.textContent='Renew this device before '+new Date(current.hardAt).toLocaleDateString()+'.';const link=document.createElement('a');link.href='/renew';link.textContent='Renew sign-in';box.append(link)}}).catch(()=>{})};check();setInterval(check,60000);
}`;

type Page = {
  title: string;
  body: string;
  /** Signed-in pages show the rail with this destination current. */
  current?: Destination;
  /** Markup at the right of the wordmark line, such as a back link. */
  aside?: string;
  /** The page refreshes itself through pitwallLive and shows the live indicator in its header. */
  live?: boolean;
  style?: string;
  script?: string;
  /** Runs before any other script on the page, including theme setup. */
  first?: string;
  head?: string;
  mainClass?: string;
  /** OAuth consent may redirect a submitted form to this validated client origin. */
  formActionOrigins?: readonly string[];
  status?: number;
};

/** One HTML document in the material. Signed-out pages render as a single tile without the rail. */
export function page({ title, body, current, aside = "", live = false, style = "", script = "", first = "", head = "", mainClass = "", formActionOrigins = [], status = 200 }: Page): Response {
  const nonce = crypto.randomUUID();
  const formActions = formActionOrigins.map(value => {
    const origin = new URL(value).origin;
    if (!/^https?:\/\//.test(origin) || /[\s;']/.test(origin)) throw new Error("Invalid form callback origin");
    return origin;
  });
  const brand = `<a href="/" class="brand" aria-label="Pitwall home">${symbol}<span class="wordmark">Pitwall</span></a>`;
  const content = current === undefined
    ? `<main class="solo"><div class="solo-card">${brand}${body}</div></main>`
    : `<div class="app">${rail(current)}<main><div class="content ${mainClass}"><div class="topline${aside || live ? "" : " brand-only"}">${brand}${live ? `<span class="topline-end">${aside}${liveIndicator}</span>` : aside}</div><aside id="access-warning" hidden class="access-session-note" role="status"></aside>${body}</div></main></div>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">${first ? `<script nonce="${nonce}">${first}</script>` : ""}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#E6EBF0" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#141921" media="(prefers-color-scheme: dark)">
<title>${esc(title)} · Pitwall</title>${head}<script nonce="${nonce}">${themeInit}</script><style>${material}.access-session-note{padding:16px 20px;border-radius:14px;background:var(--raised);box-shadow:var(--raised-shadow);margin-bottom:20px}.access-session-note a{margin-left:12px}${live ? liveStyle : ""}${style}</style></head>
<body>${content}<script nonce="${nonce}">${notificationNavigation}${current === undefined ? "" : themeToggle+accessActivity}${localTimes}${live ? liveScript : ""}${script}</script></body></html>`;
  return new Response(html, { status, headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'${formActions.length ? ' ' + formActions.join(' ') : ''}; frame-ancestors 'none'; base-uri 'none'`,
    "referrer-policy": "strict-origin", "x-content-type-options": "nosniff",
  } });
}

/** The bundled fonts. Their paths carry a version, so browsers may keep them. */
export function fontAsset(path: string): Response | undefined {
  const name = path.slice("/fonts/".length);
  if (!path.startsWith("/fonts/") || !Object.hasOwn(fonts, name)) return undefined;
  const font = fonts[name]!;
  return new Response(Uint8Array.from(atob(font.data), c => c.charCodeAt(0)), { headers: {
    "content-type": font.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff",
  } });
}

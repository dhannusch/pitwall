import { page } from "../material/shell.ts";
import { client } from "./client.ts";
import { serviceWorker } from "./service-worker.ts";
import { icons } from "./icons.ts";

export const pwaHead = '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/180.png">';

export function pwaAsset(path: string): Response | undefined {
  if (path === "/manifest.webmanifest") return new Response(JSON.stringify({ id: "/", name: "Pitwall", short_name: "Pitwall", start_url: "/", scope: "/", display: "standalone", background_color: "#0B0E12", theme_color: "#141B2D", icons: [192, 512].map(size => ({ src: `/icons/${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose: "any maskable" })) }), { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" } });
  if (path === "/sw.js") return new Response(serviceWorker, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "service-worker-allowed": "/", "x-content-type-options": "nosniff" } });
  const size = /^\/icons\/(180|192|512)\.png$/.exec(path)?.[1];
  if (size && icons[size]) return new Response(Uint8Array.from(atob(icons[size]), c => c.charCodeAt(0)), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
}

const style = `
.settings{max-width:720px}.settings h1{margin-bottom:12px}.intro-text{color:var(--muted);font-size:15px;margin-bottom:24px;max-width:58ch}
.settings section{padding:22px;margin-bottom:16px}.settings h2{margin-bottom:8px}.settings p{overflow-wrap:anywhere}.settings .status{margin-bottom:12px}
.buttons{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.settings fieldset{padding:0;margin:0;border:0}.settings legend{font-weight:500;font-size:16px;margin-bottom:8px;padding:0}
.options{display:grid;gap:6px;padding:6px;border-radius:18px;background:var(--well);box-shadow:var(--well-shadow)}
.option{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border-radius:13px;background:var(--raised);border:1px solid var(--edge);box-shadow:var(--raised-shadow);cursor:pointer}
.option strong{display:block;font-weight:500}.option small{display:block;margin-top:2px;color:var(--muted);font-size:13px}
.help{color:var(--muted)}.help h2{color:var(--text)}.settings ol{padding-left:20px;margin:10px 0}.settings li{margin:6px 0}
`;

export function notificationPage(): Response {
  const option = (name: string, title: string, about: string) => `<label class="option"><span><strong>${title}</strong><small>${about}</small></span><input class="toggle" type="checkbox" name="${name}" checked></label>`;
  return page({ title: "Notifications", current: "notifications", head: pwaHead, style, script: client, mainClass: "settings",
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<h1>Notifications</h1><p class="intro-text">Know when work finishes or needs attention. Choose job alerts for this device. Security and session-expiry alerts are always included when notifications are enabled.</p><p id="message" role="status"></p>
    <section class="tile"><h2>This device</h2><p class="status" id="status" role="status">Checking notification support…</p><p class="muted">Lock-screen alerts use short summaries. Task text and transcripts stay out of notifications.</p><div class="buttons"><button type="button" id="enable" class="primary">Enable notifications</button><button type="button" id="disable" hidden>Turn off</button><button type="button" id="test-push" hidden>Send test notification</button></div></section>
    <section class="tile"><form id="preferences"><fieldset><legend>Notify me when</legend><div class="options">${option("completed", "A job completes", "Open its result from the notification.")}${option("failed", "A job fails", "Find work that needs attention.")}${option("login", "A worker sign-in expires", "Sign in again on its computer.")}${option("usage", "Reported usage passes 80%", "For each measured 5-hour or weekly window. Unknown usage stays unknown.")}</div></fieldset><div class="buttons"><button type="submit" id="save" disabled>Save preferences</button></div></form></section>
    <section class="tile help"><h2>Set up on iPhone</h2><ol><li>Open your HTTPS Pitwall address in Safari.</li><li>Choose Share, then Add to Home Screen.</li><li>Open Pitwall from its Home Screen icon.</li><li>Sign in inside the app with a code approved from Devices on a signed-in browser.</li><li>Return here and tap Enable notifications.</li></ol><p>Requires a supported iOS version. Notifications can be changed later in device settings.</p></section>` });
}

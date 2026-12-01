import { FloorState } from "./model.ts";
import { renderFloor } from "./render.ts";
import { style } from "./style.ts";

// Only trusted rendered markup is fetched. Job text is always escaped on the server.
const client = `
const theme = document.querySelector('#theme');
function setTheme(value) {
  document.documentElement.dataset.theme = value;
  theme.textContent = value === 'dark' ? 'Light mode' : 'Dark mode';
}
let saved;
try { saved = localStorage.getItem('pitwall-theme'); } catch {}
setTheme(saved === 'light' || saved === 'dark' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
theme.addEventListener('click', () => {
  const value = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(value);
  try { localStorage.setItem('pitwall-theme', value); } catch {}
});
let stopped = false;
async function refresh() {
  if (stopped || document.hidden) return;
  try {
    const res = await fetch('/api/floor', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (res.status === 401) {
      document.querySelector('#connection').textContent = 'Your sign-in expired. Open a new sign-in link.';
      stopped = true;
      document.querySelector('#floor').replaceChildren();
      return;
    }
    if (!res.ok) throw new Error('Refresh failed');
    const html = await res.text();
    if (stopped) return;
    const floor = document.querySelector('#floor');
    if (floor.innerHTML !== html) floor.innerHTML = html;
    document.querySelector('#connection').textContent = '';
  } catch {
    document.querySelector('#connection').textContent = 'Connection lost. Showing last known activity. Retrying…';
  }
}
async function poll() {
  await refresh();
  if (!stopped) setTimeout(poll, 2000);
}
poll();
`;

export function floorResponse(raw: unknown, fragment = false): Response {
  const state = FloorState.parse(raw);
  const content = renderFloor(state);
  const nonce = crypto.randomUUID();
  const body = fragment ? content : `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>The floor · Pitwall</title>
    <style>${style}</style></head><body><header class="app-nav"><a href="/" class="brand">Pitwall</a>
    <nav aria-label="Main"><a class="nav-active" href="/" aria-current="page">Floor</a></nav>
    <div class="actions"><button id="theme" type="button">Light mode</button><a href="/pair">Pair computer</a>
    <form class="sign-out" method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form></div></header>
    <p id="connection" role="status" aria-live="polite"></p><main id="floor">${content}</main><script nonce="${nonce}">${client}</script></body></html>`;
  return new Response(body, { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    "referrer-policy": "same-origin", "x-content-type-options": "nosniff",
  } });
}

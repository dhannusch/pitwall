const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const STYLE = `
:root { color-scheme: light dark; --fg: #1d1f21; --mut: #5f6368; --bg: #fafafa; --line: #d6d6d6; --accent: #1d1f21; }
@media (prefers-color-scheme: dark) { :root { --fg: #ececec; --mut: #a0a4a8; --bg: #141516; --line: #3a3c3e; --accent: #ececec; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { width: min(26rem, calc(100vw - 32px)); }
h1 { font-size: 1.4rem; margin: 0 0 .5rem; }
p { color: var(--mut); margin: .5rem 0; }
form { display: flex; gap: .5rem; margin-top: 1rem; }
input { flex: 1; min-width: 0; font: 600 1.2rem/1 ui-monospace, monospace; letter-spacing: .1em; text-transform: uppercase;
  padding: .6rem .7rem; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: var(--fg); }
button { font: inherit; padding: .6rem 1rem; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent);
  color: var(--bg); cursor: pointer; }
button.quiet { background: transparent; color: var(--mut); border-color: var(--line); }
.notice { color: var(--fg); }
`;

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Pitwall</title>
<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

export const messagePage = (title: string, text: string, status: number) =>
  page(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>`, status);

export const signedOutPage = () =>
  page(
    "Sign in",
    `<h1>Sign in to Pitwall</h1><p>Ask your agent for a sign-in link. It works once and lasts 30 minutes.</p>`,
    401,
  );

/** A sign-in link's page. Signing in takes a press, so link previews in chat apps can't use the link up. */
export const signInPage = () =>
  page(
    "Sign in",
    `<h1>Sign in to Pitwall</h1><p>This link works once. Press Sign in to use it on this browser.</p>
<form method="post"><button type="submit">Sign in</button></form>`,
  );

export const expiredLinkPage = () =>
  messagePage("This sign-in link has expired", "Ask your agent for a new one. Links work once and last 30 minutes.", 410);

export const pairPage = (notice?: string, status = 200) =>
  page(
    "Pair a computer",
    `<h1>Pair a computer</h1>
<p>Start pairing on the computer that runs your workers. Type the code it shows.</p>
<p><a href="/">Back to the floor</a></p>
${notice === undefined ? "" : `<p class="notice" role="status">${esc(notice)}</p>`}
<form method="post" action="/pair"><input name="code" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters"
  spellcheck="false" maxlength="12" required aria-label="Pairing code"><button type="submit">Pair</button></form>
<form method="post" action="/auth/sign-out"><button class="quiet" type="submit">Sign out</button></form>`,
    status,
  );

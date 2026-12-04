import { esc } from "./ui/floor/html.ts";
import { page } from "./ui/material/shell.ts";

const style = `
.pair{max-width:640px}.pair h1{margin-bottom:12px}.pair>p{color:var(--muted);font-size:15px;max-width:52ch}
.pair-form{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;padding:20px;background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.pair-form input{flex:1 1 12rem;min-width:0;font:500 18px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase}
.pair .notice{margin-top:20px}
`;

export const messagePage = (title: string, text: string, status: number) =>
  page({ title, status, body: `<h1>${esc(title)}</h1><p>${esc(text)}</p>` });

export const signedOutPage = () =>
  page({ title: "Sign in", status: 401,
    body: `<h1>Sign in to Pitwall</h1><p>Ask your agent for a sign-in link. It works once and lasts 30 minutes.</p>` });

/** A sign-in link's page. Signing in takes a press, so link previews in chat apps can't use the link up. */
export const signInPage = () =>
  page({ title: "Sign in",
    body: `<h1>Sign in to Pitwall</h1><p>This link works once. Press Sign in to use it on this browser.</p>
<form method="post"><button class="primary" type="submit">Sign in</button></form>` });

export const expiredLinkPage = () =>
  messagePage("This sign-in link has expired", "Ask your agent for a new one. Links work once and last 30 minutes.", 410);

export const pairPage = (notice?: string, status = 200) =>
  page({ title: "Pair a computer", status, current: "pair", style, mainClass: "pair",
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<h1>Pair a computer</h1>
<p>Start pairing on the computer that runs your workers. Type the code it shows.</p>
${notice === undefined ? "" : `<p class="notice tone-${status === 200 ? "ok" : "warn"}" role="status">${esc(notice)}</p>`}
<form class="pair-form" method="post" action="/pair"><input name="code" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters"
  spellcheck="false" maxlength="12" required aria-label="Pairing code"><button class="primary" type="submit">Pair</button></form>` });

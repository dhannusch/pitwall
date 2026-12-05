import { codeInput } from './ui/material/code-input.ts';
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

export const pairPage = (notice?: string, status = 200) =>
  page({ title: "Pair a computer", status, current: "pair", style, script: codeInput, mainClass: "pair",
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<h1>Pair a computer</h1>
<p>Start pairing on the computer that runs your workers. Enter the code from <code>pitwall init</code>.</p><p>Signing in your phone? <a href="/devices/approve">Approve a device sign-in instead</a>.</p>
${notice === undefined ? "" : `<p class="notice tone-${status === 200 ? "ok" : "warn"}" role="status">${esc(notice)}</p>`}
<form class="pair-form" method="post" action="/pair"><input data-code-input name="code" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters"
  spellcheck="false" maxlength="12" required aria-label="Computer pairing code"><button class="primary" type="submit">Pair</button></form>` });

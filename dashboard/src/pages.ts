import { codeInput } from './ui/material/code-input.ts';
import { esc } from "./ui/floor/html.ts";
import { page } from "./ui/material/shell.ts";

const style = `
.pair{max-width:640px}.pair h1{margin-bottom:12px}.pair>p{color:var(--muted);font-size:15px;max-width:52ch}
.pair-form{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;padding:20px;background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.pair-form input{flex:1 1 12rem;min-width:0;font:500 18px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase}
.pair .notice,.pair h2{margin-top:24px}
.computer{margin-top:12px;padding:20px;overflow-wrap:anywhere}
.computer p{margin:8px 0;color:var(--muted)}
.computer summary{cursor:pointer;padding:12px 0}
`;

export const messagePage = (title: string, text: string, status: number) =>
  page({ title, status, body: `<h1>${esc(title)}</h1><p>${esc(text)}</p>` });

type Computer = { id: string; name: string; pairedAt: number };

function computerRow(computer: Computer) {
  return `<section class="tile computer"><h3>${esc(computer.name)}</h3>
<p>Paired ${new Date(computer.pairedAt).toISOString().slice(0, 10)} · ${esc(computer.id)}</p>
<details><summary>Revoke key…</summary>
<p>Disconnect ${esc(computer.name)} and revoke its key? This clears pending commands and removes connector access. Running jobs may continue. To reconnect, pair again and approve connectors again.</p>
<form method="post" action="/pair/revoke"><input type="hidden" name="daemon" value="${esc(computer.id)}">
<button type="submit" name="confirm" value="revoke">Confirm revocation</button></form></details></section>`;
}

export const pairPage = (computers: Computer[], notice?: string, status = 200) =>
  page({ title: "Pair a computer", status, current: "pair", style, script: codeInput, mainClass: "pair",
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<h1>Pair a computer</h1>
<p>Start pairing on the computer that runs your workers. Enter the code from <code>pitwall init</code>.</p><p>Signing in your phone? <a href="/devices/approve">Approve a device sign-in instead</a>.</p>
${notice === undefined ? "" : `<p class="notice tone-${status === 200 ? "ok" : "warn"}" role="status">${esc(notice)}</p>`}
<form class="pair-form" method="post" action="/pair"><input data-code-input name="code" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters"
  spellcheck="false" maxlength="12" required aria-label="Computer pairing code"><button class="primary" type="submit">Pair</button></form>
${computers.length ? `<h2>Worker computers</h2>${computers.map(computerRow).join("")}` : ""}` });

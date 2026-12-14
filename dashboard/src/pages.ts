import { codeInput } from './ui/material/code-input.ts';
import { esc } from "./ui/floor/html.ts";
import { page } from "./ui/material/shell.ts";
import type { PendingPairing } from "./owner.ts";

const style = `
.pair{max-width:640px}.pair h1{margin-bottom:12px}.pair>p{color:var(--muted);font-size:15px;max-width:52ch}
.pair-form{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;padding:20px;background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.pair-form input{flex:1 1 12rem;min-width:0;font:500 18px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase}
.pair .notice{margin-top:20px}
.computer{margin-top:12px;padding:20px;overflow-wrap:anywhere}
.computer p{margin:8px 0;color:var(--muted)}
.computer summary{cursor:pointer;padding:12px 0}
.pair h2{margin:28px 0 8px}.pair-list{list-style:none;padding:0;margin:0 0 12px}.pair-row{display:flex;gap:16px;align-items:center;padding:14px 0;border-bottom:1px solid var(--dash)}.pair-row>div{flex:1}.pair-row p,.pair-empty,.pair-fine{color:var(--muted);font-size:13px;margin-top:4px}
.pair-invite{overflow-x:auto;padding:14px;border-radius:12px;background:var(--well);font:13px/1.5 var(--mono)}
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

export type PairView = {
  computers: Computer[];
  notice?: string;
  status?: number;
  pending?: PendingPairing[];
  invite?: { invite: string; expiresAt: number; origin: string };
};

const time = (at: number) => `<time datetime="${new Date(at).toISOString()}" data-local>${esc(new Date(at).toUTCString())}</time>`;

function pendingList(pending: PendingPairing[]): string {
  if (pending.length === 0) return `<p class="pair-empty">No computers are waiting to pair.</p>`;
  const rows = pending.map((p) => `<li class="pair-row"><div><strong>${esc(p.name)}</strong><p>${p.state === "approved" ? "Approved, not yet connected" : "Waiting for a code"} · ${p.origin === "owner" ? "Invited" : "Public request"} · Expires ${time(p.expiresAt)}</p></div>
<form method="post" action="/pair/cancel"><input type="hidden" name="id" value="${esc(p.id)}"><button type="submit" aria-label="Cancel the request from ${esc(p.name)}">Cancel</button></form></li>`).join("");
  return `<ul class="pair-list">${rows}</ul>${pending.length > 1 ? `<form method="post" action="/pair/cancel"><input type="hidden" name="all" value="1"><button type="submit">Cancel all requests</button></form>` : ""}`;
}

function inviteBlock(invite: PairView["invite"]): string {
  if (invite === undefined) return `<form method="post" action="/pair/invite"><button type="submit">Create a pairing invite</button></form>`;
  const command = `PITWALL_PAIR_INVITE=${invite.invite} pitwall pair ${invite.origin}`;
  return `<p>Run this on the computer. The invite works once and expires ${time(invite.expiresAt)}.</p>
<pre class="pair-invite"><code>${esc(command)}</code></pre><p class="pair-fine">Set the same variable for <code>pitwall init</code>. Keep the invite private. This page shows it only once.</p>`;
}

export const pairPage = ({ computers, notice, status = 200, pending = [], invite }: PairView) =>
  page({ title: "Pair a computer", status, current: "pair", style, script: codeInput, mainClass: "pair",
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<h1>Pair a computer</h1>
<p>Start pairing on the computer that runs your workers. Enter the code from <code>pitwall init</code>.</p><p>Signing in your phone? <a href="/devices/approve">Approve a device sign-in instead</a>.</p>
${notice === undefined ? "" : `<p class="notice tone-${status === 200 ? "ok" : "warn"}" role="status">${esc(notice)}</p>`}
<form class="pair-form" method="post" action="/pair"><input data-code-input name="code" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters"
  spellcheck="false" maxlength="12" required aria-label="Computer pairing code"><button class="primary" type="submit">Pair</button></form>
<h2>Waiting requests</h2>${pendingList(pending)}
<h2>Pairing invite</h2><p>Public pairing requests are rate limited. An invite reserves a slot for your own computer.</p>${inviteBlock(invite)}
${computers.length ? `<h2>Worker computers</h2>${computers.map(computerRow).join("")}` : ""}` });


import { esc } from '../floor/html.ts';

/** The same first-computer prompt on every owner workspace. */
export function noComputers(title: string, description: string): string {
  return `<section class="setup-page"><header class="setup-header"><h1 id="page-title">${esc(title)}</h1><p>${esc(description)}</p></header>
<section class="tile setup-empty" aria-label="Connect your first computer"><h2>Pair a computer</h2><p>Connect the computer where Claude Code and Codex run.</p><div class="setup-actions"><a class="button primary" href="/pair">Pair a computer</a></div></section></section>`;
}

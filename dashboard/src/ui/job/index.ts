import { notificationLink, pwaHead } from "../pwa/index.ts";
import { JobView } from "./model.ts";
import { renderJob } from "./render.ts";
import { client } from "./client.ts";
import { style } from "../floor/style.ts";
import { symbol } from "../floor/identity.ts";

const jobStyle = `
.job-overview{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:20px}
.job-card{background:var(--surface);border:1px solid var(--line);border-radius:9px;padding:20px;margin-bottom:20px;min-width:0}
.job-card h2{font-size:18px}.job-card .task-heading{font-size:22px;line-height:1.4;letter-spacing:-.02em;margin-bottom:10px;overflow-wrap:anywhere}
.job-card h3{margin:16px 0 6px}.job-card p{white-space:pre-wrap;overflow-wrap:anywhere}.muted{color:var(--muted);font-size:12px;margin-top:4px}
.stop{margin-top:16px;padding:8px 14px;background:var(--red-bg);border-color:var(--red)}button:disabled{opacity:.5;cursor:default}
.replay-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:20px}
.replay,.thread-list{list-style:none;padding:0;margin:15px 0 0}.replay li,.thread-list li{padding:12px 0;border-top:1px solid var(--line)}
.event-meta{display:flex;flex-wrap:wrap;gap:6px;color:var(--muted);font-size:11px;margin-bottom:6px}.event-meta time{margin-left:auto}
.diff,#transcript-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--quiet);padding:14px;border-radius:6px;margin-top:12px;max-height:600px;overflow:auto}
.transcript-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.transcript-heading button{padding:7px 12px}
#job-notice:empty{display:none}#job-notice{padding:12px;margin-bottom:16px;background:var(--amber-bg);color:var(--amber);border-radius:6px}
summary{cursor:pointer;color:var(--accent)}.bar .back-link{margin-left:12px}@media(max-width:740px){.replay-grid{display:block}.job-card{padding:15px}.job-card .task-heading{font-size:19px}.event-meta time{margin-left:0}.bar .destination{display:none}}
`;

export function jobResponse(raw: unknown, fragment = false): Response {
  const view = JobView.parse(raw);
  const markup = renderJob(view);
  const nonce = crypto.randomUUID();
  const body = fragment ? markup : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">${pwaHead}<title>Job details · Pitwall</title><style>${style}${jobStyle}</style></head><body>
    <header class="bar"><div class="frame bar-inner"><a href="/" class="brand-lockup" aria-label="Pitwall home">${symbol}<span class="wordmark">Pitwall</span></a><a class="back-link" href="/">‹ All jobs</a><div class="bar-controls">${notificationLink}<button type="button" class="theme" id="theme" aria-label="Switch to dark theme"></button></div></div></header>
    <main class="frame"><p id="job-notice" role="status"></p><div id="job-panel">${markup}</div><section class="job-card" aria-labelledby="transcript-title"><div class="transcript-heading"><h2 id="transcript-title">Live transcript</h2><div><button type="button" id="open-transcript">Open transcript</button><button type="button" id="close-transcript" hidden>Close stream</button></div></div><p class="muted" id="transcript-status" role="status">Full text stays on your computer. Open it to stream here. Known secret patterns are masked.</p><pre id="transcript-text" tabindex="0" aria-label="Streamed transcript"></pre></section></main>
    <dialog id="stop-dialog" aria-labelledby="stop-title"><form method="dialog"><h2 id="stop-title">Stop this job?</h2><p>The worker will stop its current task. Changes already made stay on the computer.</p><div class="dialog-actions"><button value="keep" autofocus>Keep job running</button><button class="danger" value="stop">Stop job</button></div></form></dialog><script nonce="${nonce}">${client}</script></body></html>`;
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src data:; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    "referrer-policy": "same-origin", "x-content-type-options": "nosniff" } });
}

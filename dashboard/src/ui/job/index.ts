import { pwaHead } from "../pwa/index.ts";
import { page } from "../material/shell.ts";
import { JobView } from "./model.ts";
import { renderJob } from "./render.ts";
import { client } from "./client.ts";
import { promptClient, promptStyle } from "../prompt/index.ts";

const style = `
.job-overview{display:grid;gap:10px;margin-bottom:22px;min-width:0}
.job-overview .job-title{font-size:26px;font-weight:600;line-height:1.25;letter-spacing:-.02em;overflow-wrap:anywhere;text-wrap:balance;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.status-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;color:var(--muted);font-size:13px}
.elapsed{font-variant-numeric:tabular-nums}
.job-card{min-width:0;margin-bottom:16px;padding:22px;background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.job-card>h2:first-child,.job-card>.result:first-child h2{margin-top:0}
.job-card h2{margin:18px 0 8px}
.job-card h3{display:flex;align-items:center;gap:10px;margin:20px 0 8px}.replay p,.thread-list p,.latest{white-space:pre-wrap;overflow-wrap:anywhere}
.job-card .prompt:first-child{margin-top:0}
.latest{padding:12px 14px;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow);font-size:14px}
.question{display:grid;grid-template-columns:8px 1fr;gap:4px 12px;align-items:center;padding:12px 14px;margin:0 0 14px;border-radius:14px;background:var(--key);box-shadow:var(--key-shadow)}
.question::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--warn);box-shadow:0 0 0 3px var(--warn-halo)}
.question p{grid-column:2;font-size:13px;color:var(--muted)}
.job-card .notice{margin:16px 0 0;box-shadow:none;background:var(--key)}
.job-card ul{display:flex;flex-wrap:wrap;gap:6px;padding:0;margin:0;list-style:none}
.muted{font-size:13px;margin-top:4px}
.stop,.publish{margin-top:18px}.publish .notice{margin-top:12px}
.replay-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px}
.replay,.thread-list{display:grid;gap:6px;list-style:none;padding:6px;margin:16px 0 0;border-radius:18px;background:var(--well);box-shadow:var(--well-shadow)}
.replay li,.thread-list li{min-width:0;padding:12px 14px;border-radius:13px;background:var(--raised);border:1px solid var(--edge);box-shadow:var(--raised-shadow)}
.replay li.muted,.thread-list li.muted{margin:0;background:none;border:0;box-shadow:none}
.event-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;color:var(--muted);font-size:12px;margin-bottom:6px}.event-meta strong{color:var(--text);font-weight:500}.event-meta time{margin-left:auto;font-family:var(--mono)}
.diff,#transcript-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;font:12.5px/1.7 var(--mono);background:var(--well);box-shadow:var(--well-shadow);padding:14px 16px;border-radius:14px;margin:12px 0 0;max-height:600px;overflow:auto}
#transcript-text:empty{display:none}
.transcript-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
summary{cursor:pointer;color:var(--link);font-weight:500;min-height:44px;display:flex;align-items:center}
@media(max-width:740px){.replay-grid{display:block}.job-card{padding:16px}.job-overview .job-title{font-size:21px}.event-meta time{margin-left:0}}
`;

export function jobResponse(raw: unknown, fragment = false): Response {
  const view = JobView.parse(raw);
  const markup = renderJob(view);
  if (fragment) return new Response(markup, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  return page({ title: "Job details", current: "floor", live: true, head: pwaHead, style: style + promptStyle, script: client + promptClient,
    aside: '<a class="back-link" href="/">‹ All jobs</a>',
    body: `<p id="job-notice" role="status"></p><div id="job-panel">${markup}</div><section class="job-card" aria-labelledby="transcript-title"><div class="transcript-heading"><h2 id="transcript-title">Live transcript</h2><div><button type="button" class="primary" id="open-transcript">Open transcript</button><button type="button" id="close-transcript" hidden>Close stream</button></div></div><p class="muted" id="transcript-status" role="status">Full text stays on your computer. Open it to stream here. Known secret patterns are masked.</p><pre id="transcript-text" tabindex="0" aria-label="Streamed transcript"></pre></section>
    <dialog id="stop-dialog" aria-labelledby="stop-title"><form method="dialog"><h2 id="stop-title">Stop this job?</h2><p>The worker will stop its current task. Changes already made stay on the computer.</p><div class="dialog-actions"><button value="keep" autofocus>Keep job running</button><button class="danger" value="stop">Stop job</button></div></form></dialog>` });
}

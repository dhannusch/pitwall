import { wordmarkFont } from "./identity.ts";

export const style = `@font-face{font-family:"Pitwall Sora";font-style:normal;font-weight:600;font-display:swap;src:url("${wordmarkFont}") format("truetype")}
:root {
  color-scheme: light;
  --ground: #eef0fa;
  --surface: #fff;
  --quiet: #f6f7fc;
  --line: #dce0ee;
  --text: #1d2340;
  --muted: #545f7c;
  --shell: #252d56;
  --shell-line: #566085;
  --accent: #3a4faa;
  --selected: #e8edff;
  --hover: #f1f4ff;
  --green: #196344;
  --green-bg: #e4f4eb;
  --amber: #804500;
  --amber-bg: #fff1d9;
  --red: #9c2338;
  --red-bg: #fbe7eb;
  --track: #e4e9fb;
  --shadow: 0 4px 12px #24315b0a;
}
[data-theme="dark"] {
  color-scheme: dark;
  --ground: #191919;
  --surface: #242424;
  --quiet: #202020;
  --line: #3d3d3d;
  --text: #f2f2ef;
  --muted: #b9b9b4;
  --shell: #151515;
  --shell-line: #4c4c4c;
  --accent: #bcbce8;
  --selected: #363636;
  --hover: #2c2c2c;
  --green: #8cd9ad;
  --green-bg: #223e36;
  --amber: #ffd18c;
  --amber-bg: #453622;
  --red: #ffa9b7;
  --red-bg: #482838;
  --track: #454545;
  --shadow: 0 4px 12px #00000024;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0;
  background: var(--ground);
  color: var(--text);
  font: 400 14px/1.45 system-ui, sans-serif;
}
button, select { font: inherit; color: inherit; }
button { cursor: pointer; }
button, select {
  border: 1px solid var(--line);
  background: var(--surface);
  border-radius: 6px;
}
button:focus-visible, select:focus-visible, summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button:hover, select:hover { border-color: var(--accent); }
h1, h2, h3, p { margin: 0; }
h1 { font-size: 34px; letter-spacing: -.035em; line-height: 1.1; font-weight: 730; }
h2 { font-size: 19px; letter-spacing: -.02em; }
h3 { font-size: 14px; }
::selection { background: var(--accent); color: var(--surface); }
.frame { width: min(100% - 80px, 1280px); margin-inline: auto; }
.bar { background: var(--shell); color: #f5f6ff; }
.bar-inner { display: flex; align-items: center; gap: 17px; min-height: 58px; }
.wordmark { font-weight: 760; font-size: 22px; letter-spacing: -.045em; }
.bar-divider { height: 17px; border-left: 1px solid var(--shell-line); }
.destination, .sample { color: #cbd2f1; font-size: 12px; }
.bar-controls { margin-left: auto; display: flex; align-items: center; gap: 16px; }
.theme { display: grid; place-items: center; width: 36px; height: 36px; background: transparent; border-color: var(--shell-line); }
.theme:hover, .theme:focus-visible { outline-color: #e4eaff; border-color: #e4eaff; }
.icon { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; flex: none; }
main { padding: 29px 0 38px; }
.overview { display: flex; align-items: end; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.connection { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 13px; margin-top: 7px; }
.connection strong { color: var(--green); font-weight: 650; }
.connection.offline strong { color: var(--amber); }
.dot { width: 7px; height: 7px; border-radius: 100%; background: currentColor; flex: none; display: inline-block; }
.connection .dot { color: var(--green); }
.connection.offline .dot { color: var(--amber); }
.computer { display: grid; gap: 4px; font-size: 11px; color: var(--muted); font-weight: 650; }
.computer select { min-width: 193px; min-height: 36px; padding: 0 10px; color: var(--text); font-size: 13px; }
.notice { margin-block: 0 16px; padding: 12px 15px; border: 1px solid var(--line); border-radius: 8px; background: var(--amber-bg); color: var(--amber); }
.capacity { display: grid; grid-template-columns: 150px minmax(0,1fr) minmax(0,1fr); background: var(--surface); border: 1px solid var(--line); border-radius: 9px; box-shadow: var(--shadow); }
.capacity-label { padding: 16px 15px; background: var(--quiet); border-radius: 9px 0 0 9px; }
.capacity h2 { font-size: 15px; }
.capacity-label p, .reset { margin-top: 2px; font-size: 11px; color: var(--muted); }
.capacity-tool { border-left: 1px solid var(--line); padding: 12px 16px; }
.capacity h3 { display: flex; align-items: center; gap: 8px; font-size: 13px; margin-bottom: 9px; }
.capacity img { width: 19px; height: 19px; border-radius: 4px; }
.windows { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px; }
.window + .window { border-left: 1px solid var(--line); padding-left: 12px; }
.window-line { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 6px; font-size: 11px; color: var(--muted); }
.window strong { color: var(--text); font-variant-numeric: tabular-nums; }
.window strong.available { color: var(--green); }
.meter { height: 5px; width: 100%; background: var(--track); border-radius: 3px; overflow: hidden; margin: 5px 0; }
.meter span { display: block; height: 100%; background: var(--accent); border-radius: inherit; }
.workspace { display: grid; grid-template-columns: minmax(0,1.83fr) minmax(325px,1fr); gap: 20px; align-items: start; margin-top: 23px; }
.section-heading { min-height: 34px; display: flex; align-items: center; justify-content: space-between; gap: 9px; margin-bottom: 8px; }
.section-heading h2 { display: flex; align-items: center; gap: 8px; }
#active-count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.attention-filter { color: var(--amber); background: var(--amber-bg); padding: 4px 9px; font-size: 11px; font-weight: 670; }
.attention-filter[aria-pressed="true"] { border-color: var(--amber); }
.job-list, .inspector { background: var(--surface); border: 1px solid var(--line); border-radius: 9px; box-shadow: var(--shadow); }
.filters { display: flex; gap: 4px; background: var(--quiet); border-radius: 9px 9px 0 0; padding: 6px 10px; }
.filters button { border-color: transparent; background: transparent; padding: 4px 9px; font-size: 12px; color: var(--muted); min-height: 31px; }
.filters button:hover { color: var(--accent); }
.filters button[aria-pressed="true"] { background: var(--surface); border-color: var(--line); color: var(--accent); font-weight: 700; }
.job { display: grid; width: 100%; grid-template-columns: 30px minmax(0,1fr) auto 15px; gap: 9px; align-items: center; text-align: left; padding: 7px 12px; border: 0; border-top: 1px solid var(--line); border-radius: 0; min-height: 57px; background: none; }
.job:hover { background: var(--hover); }
.job[aria-pressed="true"] { background: var(--selected); }
.job:focus-visible { position: relative; z-index: 1; outline-offset: -2px; }
.job:last-child { border-radius: 0 0 8px 8px; }
.job-icon { width: 28px; height: 28px; border-radius: 6px; }
.job-text, .job-state { min-width: 0; display: grid; gap: 2px; }
.job-title { font-size: 13px; line-height: 1.25; overflow-wrap: anywhere; font-weight: 690; }
.meta, .time { color: var(--muted); font-size: 11px; }
.meta { overflow-wrap: anywhere; }
.time { font-variant-numeric: tabular-nums; }
.job-state { justify-items: end; }
.badge { display: inline-flex; align-items: center; gap: 5px; width: fit-content; padding: 2px 6px; border-radius: 5px; background: var(--quiet); color: var(--muted); font-weight: 650; font-size: 10px; white-space: nowrap; }
.badge.working { color: var(--accent); background: var(--selected); }
.badge.completed { color: var(--green); background: var(--green-bg); }
.badge.input { color: var(--amber); background: var(--amber-bg); }
.badge.failed { color: var(--red); background: var(--red-bg); }
.badge .dot { width: 5px; height: 5px; }
.chevron { color: var(--muted); }
.job[aria-pressed="true"] .chevron { color: var(--accent); transform: translateX(2px); }
.recent { margin-top: 14px; }
.recent .job:first-child { border-top: 0; border-radius: 8px 8px 0 0; }
.inspector { position: sticky; top: 14px; margin-top: 42px; min-width: 0; }
.inspector-head { background: var(--quiet); padding: 13px 15px; border-radius: 9px 9px 0 0; border-bottom: 1px solid var(--line); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.inspector-head h2 { font-size: 14px; }
.job-id { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.detail-body { padding: 15px; }
.detail-body h3 { font-size: 20px; line-height: 1.22; letter-spacing: -.025em; margin: 7px 0 6px; overflow-wrap: anywhere; text-wrap: balance; }
.detail-meta { display: flex; flex-wrap: wrap; gap: 4px 9px; color: var(--muted); font-size: 12px; }
.question { padding: 11px; margin: 13px 0; border-radius: 6px; background: var(--amber-bg); color: var(--amber); }
.question p { margin-top: 4px; font-size: 13px; }
.question small { display: block; margin-top: 5px; }
.timeline-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin: 13px 0 6px; }
.timeline-heading h4 { margin: 0; font-size: 13px; }
.timeline-heading span { color: var(--muted); font-size: 11px; }
.timeline { padding: 0; margin: 0; list-style: none; }
.timeline li { display: grid; grid-template-columns: 10px 1fr auto; font-size: 12px; align-items: baseline; gap: 6px; padding: 6px 0; border-top: 1px solid var(--line); }
.timeline li .dot { width: 5px; height: 5px; color: var(--accent); }
.timeline time { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.latest { margin: 12px 0; background: var(--quiet); border-radius: 6px; padding: 10px; font-size: 13px; }
.thread { border-top: 1px solid var(--line); margin-top: 7px; padding-top: 8px; }
.thread summary { color: var(--accent); font-weight: 660; cursor: pointer; font-size: 12px; }
.thread p { color: var(--muted); margin-top: 7px; font-size: 12px; }
.detail-footer { padding: 10px 15px; display: flex; gap: 8px; align-items: center; justify-content: space-between; border-top: 1px solid var(--line); }
.detail-footer button, .dialog-actions button { padding: 6px 10px; font-size: 12px; font-weight: 650; }
.detail-footer small { color: var(--muted); }
.danger { color: var(--red); }
button.danger:hover { border-color: var(--red); background: var(--red-bg); }
.empty-state { padding: 15px; color: var(--muted); font-size: 13px; }
.back { display: none; }
dialog { max-width: min(420px,90vw); background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 9px; padding: 20px; }
dialog::backdrop { background: #111728a8; }
dialog p { margin: 7px 0 18px; }
.dialog-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 1000px) {
  .frame { width: calc(100% - 44px); }
  .capacity { grid-template-columns: 120px minmax(0,1fr) minmax(0,1fr); }
  .workspace { gap: 14px; }
}
@media (max-width: 740px) {
  .workspace { display: block; }
  .inspector { display: none; margin-top: 0; position: static; }
  .workspace.show-detail .inspector { display: block; }
  .workspace.show-detail .queue { display: none; }
  .inspector-head { flex-wrap: wrap; }
  .back { display: inline-flex; align-items: center; gap: 3px; padding: 5px 7px; color: var(--accent); font-size: 12px; font-weight: 650; }
  .back .icon { transform: rotate(180deg); }
}
@media (max-width: 560px) {
  .frame { width: calc(100% - 24px); }
  .bar-inner { min-height: 48px; }
  .destination, .bar-divider { display: none; }
  main { padding-top: 19px; }
  h1 { font-size: 26px; }
  .overview { align-items: start; gap: 8px; margin-bottom: 14px; }
  .connection { flex-wrap: wrap; gap: 4px; font-size: 11px; }
  .computer select { min-width: 0; width: min(39vw,150px); padding-inline: 6px; font-size: 12px; }
  .capacity { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .capacity-label { grid-column: 1 / -1; display: flex; align-items: baseline; justify-content: space-between; gap: 6px; border-radius: 9px 9px 0 0; padding: 6px 9px; }
  .capacity-tool { padding: 7px 9px; border-top: 1px solid var(--line); }
  .capacity-tool:nth-child(2) { border-left: 0; }
  .capacity h3 { font-size: 12px; margin-bottom: 4px; }
  .windows { grid-template-columns: 1fr; gap: 4px; }
  .window + .window { border-left: 0; border-top: 1px solid var(--line); padding: 4px 0 0; }
  .window .reset, .window-line { font-size: 10px; }
  .meter { margin-block: 3px; height: 3px; }
  .workspace { margin-top: 15px; }
  .job { grid-template-columns: 24px minmax(0,1fr) auto 12px; gap: 6px; min-height: 64px; padding-inline: 7px; }
  .job-icon { width: 23px; height: 23px; }
  .job .icon { width: 12px; }
  .job-title { font-size: 12px; }
  .filters button, .attention-filter, .back { min-height: 35px; }
}

/* Selected direction: neutral navigation and a distinctive product wordmark. */
:root{--shell:#232423;--shell-line:#565953}
[data-theme="dark"]{--shell:#151515;--shell-line:#4c4c4c}
.wordmark{font-family:"Pitwall Sora",system-ui,sans-serif;font-weight:600;font-size:23px;letter-spacing:-.055em;line-height:1.2}
.destination,.sample{color:#d8dcd5}
.bar .theme{color:#f5f6f2}


code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88em;font-weight:500;background:var(--quiet);border:1px solid var(--line);border-radius:4px;padding:.08em .25em;box-decoration-break:clone;-webkit-box-decoration-break:clone;overflow-wrap:anywhere}
.job[aria-pressed="true"] code{background:var(--surface)}
.nav-mobile{display:none}.bar-controls>a{display:flex;align-items:center;justify-content:center;min-height:36px}@media(max-width:560px){.nav-label{display:none}.nav-mobile{display:block}.bar-controls>a:not(.theme){min-width:30px}.sign-out button{min-width:30px;display:grid;place-items:center}.bar-controls{gap:6px}}
.brand-lockup{display:flex;align-items:center;gap:10px;flex-shrink:0;color:inherit;text-decoration:none}
.brand-lockup svg{width:29px;height:29px;flex:none}
.bar a{color:#d8dcd5;font-size:12px;text-decoration:none}
.bar a:hover{text-decoration:underline}
.bar a:focus-visible{outline:2px solid #fff;outline-offset:3px}
.bar .wordmark{color:#fff}
.sign-out{margin:0}.sign-out button{background:none;color:#d8dcd5;border-color:var(--shell-line);padding:7px 10px;font-size:12px}
#connection{margin:0}#connection:not(:empty){background:var(--amber-bg);color:var(--amber);padding:10px max(12px,calc((100vw - 1280px)/2))}
.capacity-tools{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-column:span 2}
.capacity-tool{min-width:0}.capacity-tool h3 span{font-weight:400;color:var(--muted)}
.plan-note{color:var(--muted);font-size:10px;margin-top:6px}
.meter.stale{opacity:.5}.window strong.warning{color:var(--amber)}
.section-count{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.job{color:inherit}.job svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.5}
.detail-path{color:var(--muted);font-size:12px;margin-top:8px;overflow-wrap:anywhere}
.detail-footer{color:var(--muted);font-size:11px}.detail-body h4{font-size:13px;margin:16px 0 5px}
.detail-body .latest{overflow-wrap:anywhere}.empty-state a{color:var(--accent)}
.inspector-empty{padding:24px 15px;color:var(--muted);font-size:13px}
.job-time-label{display:block;font-size:9px;color:var(--muted)}
@media(max-width:560px){.brand-lockup{gap:8px}.brand-lockup svg{width:26px;height:26px}.wordmark{font-size:22px}.bar-inner{gap:8px;flex-wrap:wrap;padding-block:6px}.bar-controls{gap:8px}.bar a,.sign-out button{font-size:11px}.sign-out button{padding-inline:6px}.capacity-tools{grid-column:1 / -1}.capacity-tools .capacity-tool:first-child{border-left:0}.capacity-tool h3{flex-wrap:wrap}}
`;

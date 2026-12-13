// The floor's layout in the shared material. Tokens and base components: ../material/style.ts.
export const style = `
.overview{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:22px}
.computer{display:grid;gap:6px;font-size:13px;color:var(--muted)}
.computer select{min-width:200px}

.capacity{display:grid;grid-template-columns:150px minmax(0,1fr);gap:6px;padding:6px;background:var(--well);border-radius:24px;box-shadow:var(--well-shadow)}
.capacity-label{padding:12px 10px 12px 12px}
.capacity-label p,.plan-note{margin-top:3px;font-size:12px;color:var(--muted)}
.capacity-tools{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.capacity-tool{min-width:0;padding:14px 16px;background:var(--raised);border:1px solid var(--edge);border-radius:18px;box-shadow:var(--raised-shadow)}
.capacity h3{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.capacity h3 span{font-weight:400;color:var(--muted)}
.capacity img{width:20px;height:20px;border-radius:5px}
.login-note{display:flex;align-items:center;gap:9px;color:var(--text);margin:0 0 10px}
.windows{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.window{min-width:0}
.window-line{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 8px;font-size:12px;color:var(--muted)}
.window-line span:first-child{color:var(--text);font-weight:500}
.window-reading{display:flex;align-items:baseline;gap:6px;margin-top:4px;min-height:38px}
.figure{font-weight:300;font-size:38px;letter-spacing:-.05em;line-height:1;font-variant-numeric:tabular-nums}
.figure span{font-size:18px;color:var(--muted);letter-spacing:0;margin-left:1px}
.figure-label{font-size:12px;color:var(--muted)}
.status{display:inline-flex;align-items:center;gap:9px;align-self:center;font-weight:500;font-size:14px}
.meter{display:grid;grid-template-columns:repeat(24,minmax(0,1fr));gap:2px;padding:3px;margin-top:8px;border-radius:8px;background:var(--well);box-shadow:var(--well-shadow)}
.meter span{height:10px;border-radius:2px}
.meter .on{background:var(--fill);box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}
.meter.stale{opacity:.5}

.workspace{display:grid;grid-template-columns:minmax(0,1.83fr) minmax(325px,1fr);gap:22px;align-items:start;margin-top:26px}
.section-heading{min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.section-heading h2{display:flex;align-items:center;gap:10px}
.attention-filter{min-height:36px;padding:6px 14px 6px 12px;font-size:13px}
.attention-filter::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--warn);box-shadow:0 0 0 3px var(--warn-halo)}
.attention-filter[aria-pressed="true"]{color:var(--on-ink);background:var(--ink);border-color:var(--ink);box-shadow:var(--ink-shadow)}
.job-list{display:grid;gap:6px;padding:6px;background:var(--well);border-radius:20px;box-shadow:var(--well-shadow)}
.job-list>[data-active]{display:grid;gap:6px}
.job-list>[data-active]:empty{display:none}
.filters{display:flex;flex-wrap:wrap;gap:4px;padding:2px}
.filters button{min-height:36px;padding:7px 15px;font-size:13px;color:var(--muted);background:transparent;border-color:transparent;box-shadow:none}
.filters button[aria-pressed="true"]{color:var(--text);background:var(--raised);border-color:var(--edge);box-shadow:var(--raised-shadow)}
.job{display:grid;width:100%;grid-template-columns:30px minmax(0,1fr) auto 16px;gap:12px;align-items:center;text-align:left;justify-content:stretch;padding:12px 14px;min-height:60px;border-radius:14px;font-weight:400;line-height:1.45;transition:transform .18s ease,box-shadow .18s ease}
.job:hover{transform:translateY(-1px);filter:none}
.job[data-state="submitted"]{background:var(--frame) var(--hatch);box-shadow:none}
.job[aria-pressed="true"]{box-shadow:var(--raised-shadow),0 0 0 1.5px var(--ink)}
.job:focus-visible{outline-offset:3px}
.job-icon{width:28px;height:28px;border-radius:7px;display:grid;place-items:center;background:var(--key)}
.job-text,.job-state{min-width:0;display:grid;gap:3px}
.job-title,.job .meta{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.job-title{font-size:14px;line-height:1.3;font-weight:500}
.meta{color:var(--muted);font-size:12.5px}
.time{color:var(--muted);font:12px var(--mono);font-variant-numeric:tabular-nums}
.job-state{justify-items:end}
.chevron{color:var(--muted)}
.job svg{display:block;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7}
.job[aria-pressed="true"] .chevron{color:var(--text);transform:translateX(2px)}
.recent{margin-top:18px}
.job-list .empty-state{padding:14px 12px}

.inspector{position:sticky;top:24px;margin-top:52px;min-width:0;background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.inspector:focus-visible{outline-offset:3px}
.inspector-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:16px 18px 0}
.inspector-head h2{font-size:14px;color:var(--muted)}
.job-id{font:500 12px var(--mono);color:var(--muted);background:var(--key);box-shadow:var(--key-shadow);border-radius:6px;padding:2px 7px}
.detail-body{padding:14px 18px 18px}
.detail-body h3{font-size:19px;font-weight:600;line-height:1.3;letter-spacing:-.015em;margin:2px 0 8px;overflow-wrap:anywhere;text-wrap:balance;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.status-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;color:var(--muted);font-size:12.5px}
.elapsed{font-variant-numeric:tabular-nums}
.detail-body .publish{margin-top:14px}
.detail-body h4{margin:18px 0 6px;color:var(--muted);font-size:12px;font-weight:500}
.question{display:grid;grid-template-columns:8px 1fr;gap:4px 12px;align-items:center;padding:12px 14px;margin:14px 0 0;border-radius:14px;background:var(--key);box-shadow:var(--key-shadow)}
.question::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--warn);box-shadow:0 0 0 3px var(--warn-halo)}
.question p{grid-column:2;font-size:13px;color:var(--muted)}
.latest{padding:12px 14px;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow);font-size:13.5px;overflow-wrap:anywhere}
.detail-footer{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:0 18px 18px;font-size:12px;color:var(--muted)}
.inspector-empty{padding:28px 18px;color:var(--muted)}
.back{display:none}

@media (max-width:1000px){.capacity{grid-template-columns:1fr}.capacity-label{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:8px 10px 2px}.workspace{gap:16px}}
@media (max-width:740px){
  .workspace{display:block}
  .inspector{display:none;margin-top:0;position:static}
  .workspace.show-detail .inspector{display:block}
  .workspace.show-detail .queue{display:none}
  .inspector-head{flex-wrap:wrap;padding-top:12px}
  .back{display:inline-flex;min-height:44px;padding:8px 14px;font-size:13px}
}
@media (max-width:560px){
  .overview{align-items:start;gap:10px;margin-bottom:16px}
  .connection{flex-wrap:wrap;gap:6px;font-size:12.5px}
  .computer select{min-width:0;width:min(42vw,170px);padding-left:12px;padding-right:34px;font-size:13px}
  .capacity{padding:5px;border-radius:20px}
  .capacity-tools{gap:5px}
  .capacity-tool{padding:10px 10px 12px;border-radius:15px}
  .capacity h3{font-size:13px;gap:6px;margin-bottom:6px}
  .windows{grid-template-columns:1fr;gap:10px}
  .figure{font-size:30px}
  .window-reading{min-height:30px}
  .workspace{margin-top:18px}
  .job{grid-template-columns:26px minmax(0,1fr) auto 12px;gap:9px;padding:11px 10px;min-height:64px}
  .job-icon{width:24px;height:24px}
  .job svg{width:12px}
  .job-title{font-size:13.5px}
  .filters button{padding-inline:12px}
  .filters button,.attention-filter{min-height:44px}
}
`;

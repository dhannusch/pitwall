// The Loadout grid in the shared material. Tokens and base components: ../material/style.ts.
export const style = `
.tool-updates{display:grid;gap:8px;padding:8px;border-radius:24px}
.tool-updates h2{padding:10px 10px 2px;font-size:15px}
.update-list{display:grid;gap:6px;margin:0;padding:0;list-style:none}
.update-row,.update-auto{min-width:0;padding:14px 16px;background:var(--raised);border:1px solid var(--edge);border-radius:16px;box-shadow:var(--raised-shadow)}
.update-line{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap}
.update-what{display:flex;align-items:center;gap:12px;min-width:0}
.update-what h3{font-size:15px;font-weight:500}
.update-versions{margin-top:2px;font-size:12.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.update-action{display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap;margin-left:auto}
.update-action button{min-width:96px}
.update-status{display:flex;align-items:center;gap:9px;font-size:13.5px;overflow-wrap:anywhere}
.update-status.tone-pend{--led:var(--pend);--halo:var(--pend-halo)}
.update-status .led{animation:none}
.update-status.moving .led{animation:led-pulse 1s ease-in-out infinite}
.update-hint{margin-top:8px;font-size:12.5px;color:var(--muted);text-align:right}
.update-manual{margin-top:10px;border-top:1px solid var(--edge);padding-top:4px}
.update-manual summary{min-height:36px;font-size:13px}
.update-manual-body{display:grid;gap:8px;padding:2px 0 4px;font-size:13px;color:var(--muted)}
.command{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;border-radius:12px;background:var(--well);box-shadow:var(--well-shadow)}
.command code{flex:1;min-width:0;padding:0;border:0;background:none;box-shadow:none;color:var(--text);font:12.5px/1.5 var(--mono);overflow-wrap:anywhere}
.command button{display:inline-flex;align-items:center;gap:6px;flex:none;min-height:34px;padding:6px 12px;font-size:12.5px}
.command svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.8}
.update-none{padding:4px 10px 10px;color:var(--muted);font-size:13.5px}
.update-auto{display:flex;align-items:center;justify-content:space-between;gap:16px;cursor:pointer}
.update-auto-text{display:grid;gap:3px;min-width:0}
.update-auto strong{font-weight:500;font-size:15px}
.update-auto small{color:var(--muted);font-size:13px;line-height:1.5}
.update-auto:has(input:disabled){cursor:default}
.loadout .update-auto input.toggle{width:48px;min-width:48px;height:28px;min-height:0;padding:0;border-radius:999px}
.update-auto input:disabled{opacity:.55;cursor:default}

.loadout{display:grid;gap:22px}
.loadout:has(.bar){padding-bottom:8px}
html:has(.loadout .bar){scroll-padding-bottom:120px}
.loadout .notice{margin:0}
.loadout .notice.tone-miss{--led:var(--miss);--halo:var(--miss-halo)}
#loadout-notice:empty{display:none}
#loadout-notice{margin-bottom:16px}
.overview{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px}
.lede{margin-top:10px;color:var(--muted);font-size:15px}
.computer{display:grid;gap:6px;font-size:13px;color:var(--muted)}
.computer .select .led{position:absolute;left:17px;top:50%;margin-top:-4px;pointer-events:none}
.computer select{min-width:220px;padding-left:38px}

.tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.count{display:grid;align-content:start;gap:4px;padding:16px 20px 14px;transition:transform .18s ease}
.count:hover{transform:translateY(-1px)}
.count-label{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted)}
.count-label .led{width:7px;height:7px}
.count .figure{font-weight:300;font-size:64px;letter-spacing:-.05em;line-height:1.05;font-variant-numeric:tabular-nums}

.items{display:grid;gap:6px;padding:8px;border-radius:24px}
.items-head,.item-grid{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(0,1fr) minmax(0,1fr);align-items:center}
.items-head{padding:10px 0 4px 16px;font-size:13px;color:var(--muted)}
.tool-head{display:flex;align-items:center;gap:8px;padding-left:16px;min-width:0}
.tool-head b{color:var(--text);font-weight:600}
.tool-head .mono{font-size:12px}
.chip{display:inline-block;flex:none;font:600 11px/1 var(--sans);letter-spacing:.02em;border-radius:6px;padding:4px 6px}
.chip.claude{color:#FFFFFF;background:#B0502E;box-shadow:inset 0 1px 0 rgba(255,255,255,.3)}
.chip.codex{color:var(--on-ink);background:var(--ink);box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}

.group{display:grid;gap:6px}
.group-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;padding:12px 6px 4px 16px}
.group-head h3{display:flex;align-items:center;gap:10px;font-size:15px}
.add svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}

.item{min-width:0;background:var(--raised);border:1px solid var(--edge);border-radius:16px;box-shadow:var(--raised-shadow);transition:transform .18s ease,box-shadow .18s ease}
.item.pending{background:var(--frame) var(--hatch);box-shadow:none}
.item-name{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 12px 14px 16px;min-width:0}
.item-title{min-width:0}
.name-line{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px}
.name-line h4{font-size:15px;font-weight:500;overflow-wrap:anywhere}
.name-line .key{font-size:11.5px;overflow-wrap:anywhere}
.about{margin-top:3px;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.item-actions{display:flex;flex:none;gap:6px}
.item-actions button,.drift-actions button,.editor-actions button,.group-head button{min-height:36px;padding:7px 14px;font-size:13px}
.cell{display:flex;align-items:center;gap:10px;min-width:0;padding:14px 16px}
.cell-tool .chip{display:none}
.cell-text{display:grid;min-width:0}
.cell-label{font-weight:500;font-size:13.5px}
.cell-detail{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.drift{margin:0 12px 12px;padding:6px;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow)}
.drift-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px 10px}
.drift-note{display:flex;align-items:baseline;gap:10px;font-size:13.5px;overflow-wrap:anywhere}
.drift-note .led{position:relative;top:-1px}
.drift-actions{display:flex;flex-wrap:wrap;gap:8px}
.diff{padding:6px 0;background:var(--raised);border:1px solid var(--edge);border-radius:10px;font:12.5px/1.8 var(--mono)}
.diff-line{display:grid;grid-template-columns:38px 20px minmax(0,1fr)}
.diff-line .n{padding-right:10px;text-align:right;color:var(--muted);font-variant-numeric:tabular-nums}
.diff-line .t{padding-right:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.diff-line.add{background:color-mix(in srgb,var(--pend) 9%,transparent);color:var(--link)}
.diff-line.del{background:color-mix(in srgb,var(--miss) 10%,transparent)}
.diff-gap{padding:2px 0 2px 58px;color:var(--muted);font-family:var(--sans);font-size:12px}

.editor{display:grid;gap:12px;padding:2px 16px 16px}
.editor-tile .editor{padding-top:16px}
.field{display:grid;gap:6px;min-width:0;font-size:13px;color:var(--muted)}
.loadout input,.loadout textarea{width:100%;min-width:0;border:0;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow);color:var(--text);font:13px/1.6 var(--mono)}
.loadout input{min-height:46px;padding:0 14px}
.loadout textarea{padding:12px 14px;resize:vertical}
#instructions-text{min-height:200px}
.field-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.field.wide{grid-column:1/-1}
.pickers{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.picker-tool{display:flex;align-items:center;gap:8px;color:var(--text);font-weight:500}
.picker .select{display:grid}
.picker select{width:100%}
.editor-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}
.editor-actions .hint{flex:1 1 16rem;font-size:12.5px;color:var(--muted)}
.editor-error:empty,.editor-status:empty{display:none}
.editor-error,.editor-status{display:flex;align-items:center;gap:10px;font-size:13px;overflow-wrap:anywhere}
.editor-error::before,.editor-status::before{content:"";flex:none;width:8px;height:8px;border-radius:50%}
.editor-error::before{background:var(--miss);box-shadow:0 0 0 3px var(--miss-halo)}
.editor-status::before{background:var(--pend);box-shadow:0 0 0 3px var(--pend-halo);animation:led-pulse 1s ease-in-out infinite}
.items .empty-state{padding:8px 16px 12px}

.bar{position:sticky;bottom:20px;z-index:5;justify-self:center;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 14px;max-width:100%;margin-top:4px;padding:8px 8px 8px 22px;background:var(--raised);border:1px solid var(--edge);border-radius:999px;box-shadow:var(--float-shadow)}
.scope{font-size:13.5px;color:var(--muted)}
.save{padding:10px 12px 10px 18px}
.save kbd{display:grid;place-items:center;width:22px;height:20px;border-radius:6px;background:rgba(255,255,255,.14);box-shadow:inset 0 1px 0 rgba(255,255,255,.18)}
.save kbd svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.save:disabled{color:var(--muted);background:var(--key);border-color:transparent;box-shadow:none;opacity:1}
.save:disabled kbd{background:var(--key);box-shadow:var(--key-shadow)}
.save.busy::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--pend);box-shadow:0 0 0 3px var(--pend-halo);animation:led-pulse 1s ease-in-out infinite}

@media (hover:hover){.item:not(.pending):not(.editor-tile):hover{transform:translateY(-1px)}}
@media (max-width:1000px){.items-head,.item-grid{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr)}}
@media (max-width:720px){
  .loadout{gap:16px}
  .computer{width:100%}
  .computer select{width:100%;min-width:0}
  .tiles{gap:8px}
  .count{padding:12px 12px 10px;border-radius:16px}
  .count-label{align-items:flex-start;font-size:12px;line-height:1.3;min-height:31px}
  .count-label .led{margin-top:4px}
  .count .figure{font-size:38px}
  .items{padding:6px;border-radius:20px}
  .items-head{display:none}
  .item-grid{grid-template-columns:minmax(0,1fr)}
  .item-name{align-items:flex-start;padding:14px 12px 8px 14px}
  .cell{padding:7px 14px}
  .cell:last-child{padding-bottom:14px}
  .cell-tool .chip{display:inline-block;min-width:26px;text-align:center}
  .cell-detail{white-space:normal;overflow-wrap:anywhere}
  .item-actions{flex-wrap:wrap;justify-content:flex-end}
  .item-actions button,.drift-actions button,.editor-actions button,.group-head button{min-height:44px}
  .drift{margin:0 8px 8px}
  .drift-head{padding:8px 6px 10px}
  .drift-actions button{padding-inline:12px}
  .diff-line{grid-template-columns:30px 16px minmax(0,1fr)}
  .diff-gap{padding-left:46px}
  .field-grid,.pickers{grid-template-columns:minmax(0,1fr)}
  .editor{padding:2px 14px 14px}
  .group-head{padding:10px 4px 2px 12px}
  html:has(.loadout .bar){scroll-padding-bottom:calc(180px + env(safe-area-inset-bottom))}
  .update-row,.update-auto{padding:14px}
  .update-action button{min-height:44px}
  .update-line:has(.update-status) .update-action{width:100%;justify-content:flex-start;margin-left:0}
  .update-hint{text-align:left}
  .bar{bottom:calc(84px + env(safe-area-inset-bottom));justify-self:stretch;flex-wrap:nowrap;justify-content:space-between;gap:12px;border-radius:22px;padding:8px 8px 8px 16px}
  .scope{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:1.35}
  .save{flex:none;padding-left:16px}
}
`;

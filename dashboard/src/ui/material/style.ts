// The approved material: Frost in light mode, Night in dark mode. Light comes from above.
// Surfaces are raised tiles or recessed wells. Every page uses these tokens and components.

const frost = `
  color-scheme: light;
  --ground: #D5DDE5; --frame: #E6EBF0; --well: #DCE3EA; --raised: #F5F7F9; --edge: rgba(255,255,255,.75);
  --text: #141C2B; --muted: #505C6D; --key: rgba(20,28,43,.06); --ink: #141B2D; --on-ink: #F5F7F9;
  --rail: #141B2D; --rail-active: #F5F7F9; --rail-active-ink: #141B2D;
  --ok: #22A565; --warn: #D8891F; --miss: #D6454A; --pend: #3E63F5;
  --ok-halo: #22A56533; --warn-halo: #D8891F33; --miss-halo: #D6454A33; --pend-halo: #3E63F52E;
  --hatch-ink: rgba(20,28,43,.05); --link: #2441B8; --fill: #141B2D; --dash: rgba(20,28,43,.25);
  --frame-shadow: inset 0 1px 0 rgba(255,255,255,.9), 0 1px 2px rgba(20,28,43,.05), 0 40px 80px -40px rgba(20,28,43,.35);
  --raised-shadow: inset 0 1px 0 rgba(255,255,255,.95), 0 1px 1px rgba(20,28,43,.05), 0 10px 22px -14px rgba(20,28,43,.32);
  --well-shadow: inset 0 2px 5px rgba(20,28,43,.08), inset 0 0 0 1px rgba(20,28,43,.04);
  --key-shadow: inset 0 -1px 0 rgba(20,28,43,.08);
  --ink-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 8px 16px -8px rgba(20,28,43,.55);
  --float-shadow: inset 0 1px 0 rgba(255,255,255,.95), 0 24px 40px -18px rgba(20,28,43,.45);
  --backdrop: rgba(20,28,43,.45);`;

const night = `
  color-scheme: dark;
  --ground: #0B0E12; --frame: #141921; --well: #0F1318; --raised: #1C222B; --edge: rgba(255,255,255,.06);
  --text: #E8EDF3; --muted: #95A1B2; --key: rgba(255,255,255,.07); --ink: #E8EDF3; --on-ink: #121821;
  --rail: #05070A; --rail-active: #A9BEFF; --rail-active-ink: #0E1420;
  --ok: #5FD39A; --warn: #F0B14E; --miss: #F27A7A; --pend: #8FA8FF;
  --ok-halo: #5FD39A33; --warn-halo: #F0B14E33; --miss-halo: #F27A7A33; --pend-halo: #8FA8FF2E;
  --hatch-ink: rgba(255,255,255,.04); --link: #C4D2FF; --fill: #8FA8FF; --dash: rgba(255,255,255,.25);
  --frame-shadow: 0 0 0 1px rgba(255,255,255,.05), 0 30px 80px -30px rgba(0,0,0,.9);
  --raised-shadow: inset 0 1px 0 rgba(255,255,255,.05), 0 8px 20px -12px rgba(0,0,0,.8);
  --well-shadow: inset 0 2px 6px rgba(0,0,0,.55), inset 0 0 0 1px rgba(255,255,255,.03);
  --key-shadow: inset 0 -1px 0 rgba(0,0,0,.4);
  --ink-shadow: inset 0 1px 0 rgba(255,255,255,.6), 0 6px 14px -8px rgba(0,0,0,.8);
  --float-shadow: inset 0 1px 0 rgba(255,255,255,.06), 0 20px 40px -16px rgba(0,0,0,.9);
  --backdrop: rgba(0,0,0,.6);`;

export const material = `
@font-face{font-family:Geist;font-style:normal;font-weight:100 900;font-display:swap;src:url("/fonts/geist-1.9.2.woff2") format("woff2")}
@font-face{font-family:"Geist Mono";font-style:normal;font-weight:100 900;font-display:swap;src:url("/fonts/geist-mono-1.9.2.woff2") format("woff2")}
@font-face{font-family:"Pitwall Sora";font-style:normal;font-weight:600;font-display:swap;src:url("/fonts/sora-600.ttf") format("truetype")}
:root{${frost}
  --rail-icon: #A9AAA4; --rail-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 12px 24px -14px rgba(0,0,0,.6);
  --hatch: repeating-linear-gradient(135deg, var(--hatch-ink) 0 1px, transparent 1px 7px);
  --sans: Geist, system-ui, sans-serif; --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
:root[data-theme="dark"]{${night}}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${night}}}

*{box-sizing:border-box}
[hidden]{display:none!important}
html{background:var(--ground)}
body{margin:0;min-height:100vh;background:var(--ground);color:var(--text);font:400 14px/1.5 var(--sans);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
h1,h2,h3,h4,p{margin:0}
h1{font-weight:500;font-size:44px;letter-spacing:-.035em;line-height:1.05}
h2{font-weight:500;font-size:16px;letter-spacing:-.01em}
h3{font-weight:500;font-size:15px}
h4{font-weight:500;font-size:13px}
a{color:var(--link);text-underline-offset:3px}
code,pre,kbd,.mono{font-family:var(--mono)}
code{font-size:.88em;font-weight:500;background:var(--key);box-shadow:var(--key-shadow);border-radius:6px;padding:.08em .4em;box-decoration-break:clone;-webkit-box-decoration-break:clone;overflow-wrap:anywhere}
::selection{background:var(--pend);color:#fff}
:focus-visible{outline:2px solid var(--pend);outline-offset:2px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.muted{color:var(--muted)}

/* App frame and rail */
.app{display:flex;min-height:calc(100vh - 48px);margin:24px;background:var(--frame);border-radius:30px;box-shadow:var(--frame-shadow)}
.rail{flex:none;width:84px;padding:14px;position:sticky;top:24px;align-self:flex-start;height:calc(100vh - 48px);max-height:900px}
.rail-inner{height:100%;width:56px;background:var(--rail);border-radius:20px;padding:8px 0;display:flex;flex-direction:column;align-items:center;gap:6px;box-shadow:var(--rail-shadow)}
.rail-mark{width:44px;height:44px;display:grid;place-items:center;color:#F4F4F0;border-radius:13px}
.rail-mark svg{width:24px;height:24px}
.rail-rule{width:24px;height:1px;background:rgba(255,255,255,.12);margin:4px 0}
.rail-gap{flex:1}
.rail form{display:contents}
.rail-item{width:44px;height:44px;min-height:44px;padding:0;display:grid;place-items:center;border-radius:13px;border:0;background:transparent;box-shadow:none;color:var(--rail-icon);transition:background .15s}
.rail-item:hover{background:rgba(255,255,255,.08);filter:none}
.rail-item[aria-current]{color:var(--rail-active-ink);background:var(--rail-active);box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 4px 10px -4px rgba(0,0,0,.5)}
.rail-item svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.rail :focus-visible{outline-color:var(--rail-active)}
main{flex:1 1 auto;min-width:0;padding:26px 32px 48px 18px}
.content{max-width:1280px;margin-inline:auto}
.topline{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:44px;margin-bottom:18px}
.brand{display:flex;align-items:center;gap:10px;color:inherit;text-decoration:none}
.brand svg{display:none;width:26px;height:26px}
.app .topline .brand{display:none}
.app .topline.brand-only{display:none}
.wordmark{font-family:"Pitwall Sora",var(--sans);font-weight:600;font-size:22px;letter-spacing:-.055em;line-height:1.2}
.brand,.topline .back-link{min-height:44px}
.topline .back-link{display:inline-flex;align-items:center;padding-inline:4px;font-weight:500;text-decoration:none}

/* Three primary destinations; setup and account controls live inside Settings. */
.rail{width:92px}.rail-inner{width:64px}.rail-item{display:flex;flex-direction:column;gap:5px;width:52px;height:60px;min-height:60px;padding:7px 3px;font-size:11px;line-height:1.1;text-align:center}.rail-label{display:block}.rail-item{text-decoration:none}.rail-utility{height:44px;min-height:44px;justify-content:center}

/* Buttons: pills with an inner highlight */
button,select,input,textarea{font:inherit;color:inherit}
button,.button{display:inline-flex;align-items:center;justify-content:center;gap:9px;font:500 14px/1.2 var(--sans);color:var(--text);background:var(--raised);border:1px solid var(--edge);border-radius:999px;padding:10px 18px;min-height:44px;box-shadow:var(--raised-shadow);cursor:pointer;text-decoration:none;transition:transform .12s ease,filter .15s ease}
button:hover,.button:hover{filter:brightness(1.04)}
button:active,.button:active{transform:translateY(1px)}
button:disabled{opacity:.55;cursor:default;filter:none;transform:none}
.primary{color:var(--on-ink);background:var(--ink);border-color:var(--ink);box-shadow:var(--ink-shadow)}
.danger::before{content:"";width:11px;height:11px;border-radius:3px;background:var(--miss);flex:none}
.small{min-height:36px;padding:7px 14px;font-size:13px}

/* Status lights, keycap chips and pills */
.led{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--led,var(--muted));box-shadow:0 0 0 3px var(--halo,var(--key))}
.tone-ok{--led:var(--ok);--halo:var(--ok-halo)}
.activity.tone-warn{color:var(--warn)}
.tone-warn{--led:var(--warn);--halo:var(--warn-halo)}
.tone-miss{--led:var(--miss);--halo:var(--miss-halo)}
.tone-pend,.tone-busy{--led:var(--pend);--halo:var(--pend-halo)}
.tone-idle{--led:var(--muted);--halo:var(--key)}
@keyframes led-pulse{0%,100%{opacity:1}50%{opacity:.45}}
.tone-busy .led,.led.tone-busy{animation:led-pulse 1s ease-in-out infinite}
/* A Working badge pulses only while the job's last activity is recent. */
.badge.tone-busy .led{animation:none}
.recent .badge.tone-busy .led,.badge.tone-busy.recent .led{animation:led-pulse 1s ease-in-out infinite}
.key{font:500 12px/1.4 var(--mono);color:var(--muted);background:var(--key);border-radius:6px;padding:2px 7px;box-shadow:var(--key-shadow);font-variant-numeric:tabular-nums}
.badge{display:inline-flex;align-items:center;gap:8px;width:fit-content;padding:4px 10px 4px 9px;border-radius:999px;background:var(--key);box-shadow:var(--key-shadow);font-size:12px;font-weight:500;line-height:1.3;white-space:nowrap;color:var(--text)}
.badge .led{width:7px;height:7px}
.connection{display:flex;align-items:center;gap:9px;color:var(--muted);font-size:14px;margin-top:10px}
.connection strong{color:var(--text);font-weight:500}
.notice,#connection:not(:empty),#job-notice:not(:empty),#message:not(:empty){display:flex;align-items:center;gap:12px;margin:0 0 16px;padding:12px 16px;background:var(--raised);border:1px solid var(--edge);border-radius:16px;box-shadow:var(--raised-shadow);color:var(--text);overflow-wrap:anywhere}
.notice::before,#connection:not(:empty)::before,#job-notice:not(:empty)::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--led,var(--warn));box-shadow:0 0 0 3px var(--halo,var(--warn-halo))}
#message:not(:empty)::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--pend);box-shadow:0 0 0 3px var(--pend-halo)}
#connection:empty,#job-notice:empty,#message:empty{display:none}
.section-count{font:500 12px/1.4 var(--mono);color:var(--muted);background:var(--key);border-radius:6px;padding:2px 7px;box-shadow:var(--key-shadow);font-variant-numeric:tabular-nums;letter-spacing:0}

/* Surfaces */
.tile{background:var(--raised);border:1px solid var(--edge);border-radius:20px;box-shadow:var(--raised-shadow)}
.well{background:var(--well);border-radius:20px;box-shadow:var(--well-shadow)}
.detail-meta{display:flex;flex-wrap:wrap;gap:4px 10px;color:var(--muted);font-size:13px}
.detail-path{color:var(--muted);font:12px/1.5 var(--mono);margin-top:8px;overflow-wrap:anywhere}
.empty-state{padding:16px;color:var(--muted);font-size:14px}

/* A shared first-computer state, independent of each workspace's content surfaces. */
.setup-page{display:grid;gap:24px}
.setup-header h1{margin:0}
.setup-header p{margin-top:10px;color:var(--muted);font-size:15px;line-height:1.6}
.setup-empty{width:100%;max-width:720px;padding:28px}
.setup-empty h2{margin:0;color:var(--text);font-size:20px;font-weight:500;line-height:1.3;letter-spacing:-.02em}
.setup-empty>p{max-width:52ch;margin-top:10px;color:var(--muted);font-size:14px;line-height:1.6}
.setup-actions{display:flex;margin-top:22px}
.setup-actions .button{display:inline-flex;align-items:center;justify-content:center;text-align:center;padding:10px 18px;min-height:44px}
@media(max-width:600px){.setup-empty{padding:22px}}

/* Fields: recessed wells; toggles: a knob in a well */
input[type="text"],input[type="password"],input:not([type]){min-height:46px;padding:0 14px;border:0;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow);color:var(--text)}
input::placeholder{color:var(--muted);opacity:1}
select{appearance:none;-webkit-appearance:none;min-height:44px;padding:0 40px 0 16px;border:1px solid var(--edge);border-radius:999px;background:var(--raised);box-shadow:var(--raised-shadow);color:var(--text);font:500 14px var(--sans);cursor:pointer}
.select{position:relative;display:inline-grid}
.select svg{position:absolute;right:14px;top:50%;width:16px;height:16px;margin-top:-8px;fill:none;stroke:currentColor;stroke-width:1.8;pointer-events:none}
input[type="checkbox"].toggle{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:48px;height:28px;margin:0;border-radius:999px;background:var(--well);box-shadow:var(--well-shadow),inset 0 0 0 1px var(--dash);cursor:pointer;transition:background .2s ease}
input[type="checkbox"].toggle::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:var(--raised);box-shadow:var(--raised-shadow);transition:left .2s ease}
input[type="checkbox"].toggle:checked{background:var(--fill);box-shadow:var(--well-shadow)}
input[type="checkbox"].toggle:checked::after{left:23px}

dialog{max-width:min(440px,calc(100vw - 32px));background:var(--raised);color:var(--text);border:1px solid var(--edge);border-radius:24px;padding:24px;box-shadow:var(--float-shadow)}
dialog::backdrop{background:var(--backdrop)}
dialog h2{font-size:20px}
dialog p{margin:8px 0 20px;color:var(--muted)}
.dialog-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end}

/* A signed-out page: one tile on the ground */
.solo{min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--ground)}
.solo-card{width:min(28rem,100%);padding:28px;background:var(--frame);border-radius:30px;box-shadow:var(--frame-shadow)}
.solo-card .brand{margin-bottom:28px}
.solo-card .brand svg{display:block}
.solo-card h1{font-size:30px;margin-bottom:10px}
.solo-card p{color:var(--muted)}
.solo-card form{margin-top:22px}

@media (max-width:1000px){.app{margin:12px;min-height:calc(100vh - 24px)}.rail{top:12px;height:calc(100vh - 24px)}main{padding:22px 22px 40px 10px}}
@media (max-width:640px){
  body{background:var(--frame)}
  .app{display:block;margin:0;border-radius:0;box-shadow:none;min-height:100vh}
  .rail{position:fixed;z-index:10;left:8px;right:8px;bottom:calc(8px + env(safe-area-inset-bottom));top:auto;width:auto;height:auto;max-height:none;padding:0}
  .rail-inner{flex-direction:row;justify-content:space-around;width:auto;height:auto;padding:6px}
  .rail-mark,.rail-rule,.rail-gap,.rail-utility{display:none}
  .rail-item{flex:1;width:auto;min-width:0;height:56px;min-height:56px;font-size:12px;gap:5px}
  main{padding:14px 16px calc(96px + env(safe-area-inset-bottom))}
  .topline{margin-bottom:12px}
  .brand svg{display:block}
  .app .topline .brand,.app .topline.brand-only{display:flex}
  h1{font-size:30px}
  .solo-card{padding:22px;border-radius:24px}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}button:active,.button:active{transform:none}}
`;

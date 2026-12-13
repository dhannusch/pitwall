// One live-refresh mechanism for every signed-in page that shows changing state.
//
// Pages poll their own fragment endpoint. This module owns when that happens: on an interval while
// the page is visible, and at once when the phone wakes, the tab regains focus or the network comes
// back. A request left hanging by a suspended phone is aborted, so it cannot stall later refreshes.
// It also owns the header's freshness indicator and the ticking job clocks.
//
// The functions below run in the browser. They are embedded with toString(), so they are tested
// here as ordinary TypeScript and must only use what a browser has.

/** A refresh with no answer for this long counts as lost, so page notices may say so. */
export const LOST_AFTER_MS = 15_000;
/** The indicator says Live while the last good refresh is at most this old. */
export const FRESH_FOR_MS = 15_000;

export type LiveState = { lastOk: number | null; failing: boolean; lost: boolean; refreshing: boolean; stopped: boolean };
export type LiveHost = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  hidden(): boolean;
  /** Calls `wake` when the page becomes visible, is restored, regains focus or goes back online. */
  onWake(wake: () => void): void;
  changed(state: LiveState): void;
};
/** Returns false to stop refreshing, such as after the session expired. Throws when the dashboard did not answer. */
export type Refresh = (signal: AbortSignal) => Promise<boolean | void>;
export type Live = {
  refresh(): void;
  state(): LiveState;
  /**
   * Restarts a refresh the browser lost. A frozen page can drop its timers, or leave a request
   * that never settles, so the page's one-second ticker calls this.
   */
  check(): void;
};

export type LiveTiming = { interval: number; timeout: number; lostAfter: number };

export function createLive(host: LiveHost, refresh: Refresh, { interval, timeout, lostAfter }: LiveTiming): Live {
  const state: LiveState = { lastOk: null, failing: false, lost: false, refreshing: false, stopped: false };
  let timer: unknown;
  let failingSince: number | null = null;
  let current: AbortController | null = null;
  let due: number | null = null;
  let startedAt = 0;
  const publish = () => host.changed({ ...state });
  const schedule = (ms: number) => {
    host.clearTimeout(timer);
    due = state.stopped ? null : host.now() + ms;
    if (!state.stopped) timer = host.setTimeout(() => { void run(); }, ms);
  };
  const run = async () => {
    due = null;
    if (state.stopped) return;
    if (host.hidden()) return schedule(interval);
    // A newer refresh replaces one still waiting, which a sleeping phone can leave hanging.
    current?.abort();
    const controller = new AbortController();
    current = controller;
    startedAt = host.now();
    const deadline = host.setTimeout(() => controller.abort(), timeout);
    state.refreshing = true;
    publish();
    let keep: boolean | void = true;
    let ok = false;
    try {
      keep = await refresh(controller.signal);
      ok = true;
    } catch {
      ok = false;
    } finally {
      host.clearTimeout(deadline);
    }
    if (current !== controller) return;
    current = null;
    state.refreshing = false;
    const now = host.now();
    if (ok) {
      state.lastOk = now;
      state.failing = false;
      state.lost = false;
      failingSince = null;
    } else {
      failingSince ??= now;
      state.failing = true;
      state.lost = now - failingSince >= lostAfter;
    }
    if (keep === false) state.stopped = true;
    publish();
    // Retry sooner while failing, so a short outage ends as soon as the dashboard answers.
    schedule(ok ? interval : Math.min(interval, 2000));
  };
  host.onWake(() => { void run(); });
  schedule(0);
  const check = () => {
    if (state.stopped || host.hidden()) return;
    const now = host.now();
    if (current ? now - startedAt > timeout + 1000 : due !== null && now - due > 1000) void run();
  };
  return { refresh: () => { void run(); }, state: () => ({ ...state }), check };
}

export type Freshness = { tone: "ok" | "warn" | "idle"; label: string; detail: string };

/** "just now", "12s ago", "3m ago" or "2h ago" for an age in seconds. */
export function ago(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 5) return "just now";
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  return Math.floor(s / 3600) + "h ago";
}

/** "5m 12s" under an hour, then "1h 3m". */
export function elapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return s < 3600 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
}

/** What the header indicator says for a live state at `now`. `say` is `ago`, passed in so the browser copy stands alone. */
export function freshness(state: Pick<LiveState, "lastOk" | "failing">, now: number, freshFor: number, say: (seconds: number) => string): Freshness {
  if (state.lastOk === null) return state.failing ? { tone: "warn", label: "Reconnecting…", detail: "" } : { tone: "idle", label: "Connecting…", detail: "" };
  const age = now - state.lastOk;
  const detail = "Updated " + say(age / 1000);
  if (state.failing) return { tone: "warn", label: "Reconnecting…", detail };
  if (age <= freshFor) return { tone: "ok", label: "Live", detail };
  return { tone: "idle", label: "Updating…", detail };
}

/** Activity this recent counts as the job visibly doing something. */
export const RECENT_ACTIVITY_MS = 60_000;

// The Worker bundle keeps function names with an `__name` helper that the browser does not have.
const shim = "const __name=(f)=>f;";

/**
 * The browser side. `pitwallLive(refresh, interval, notice)` starts the page's refresh loop. It
 * shows the header indicator, and runs `onLost(true|false)` when a refresh has failed for
 * LOST_AFTER_MS or recovered, so a page can show its own notice without flashing it.
 *
 * Any element with `data-since` (a start time in ms) and `data-now` (the server clock when it was
 * rendered) shows a ticking elapsed time. Any with `data-last` shows "active Ns ago", and toggles
 * `recent` on its closest `[data-recent-host]`. Times count from the server clock, so a phone with
 * a wrong clock still shows the right durations.
 */
export const liveScript = `${shim}
const liveAgo=${ago.toString()};
const liveElapsed=${elapsed.toString()};
const liveFreshness=${freshness.toString()};
const createLive=${createLive.toString()};
const liveClock=new WeakMap();
function liveServerNow(el){
  const at=Number(el.dataset.now);
  let seen=liveClock.get(el);
  if(!seen||seen.at!==at){seen={at,local:Date.now()};liveClock.set(el,seen)}
  return at+(Date.now()-seen.local);
}
function liveTick(root=document){
  for(const el of root.querySelectorAll('[data-since][data-now]')){const t=liveElapsed((liveServerNow(el)-Number(el.dataset.since))/1000);if(el.textContent!==t)el.textContent=t}
  for(const el of root.querySelectorAll('[data-last][data-now]')){
    const age=liveServerNow(el)-Number(el.dataset.last);
    const t='active '+liveAgo(age/1000);if(el.textContent!==t)el.textContent=t;
    el.closest('[data-recent-host]')?.classList.toggle('recent',age<${RECENT_ACTIVITY_MS});
  }
}
let liveTimer;
function pitwallLive(refresh,interval,onLost){
  const box=document.querySelector('#live-status');
  // The page itself was rendered with fresh data, so it counts as the first update.
  const loadedAt=Date.now();
  let state={lastOk:null,failing:false,lost:false,refreshing:false,stopped:false},wasLost=false;
  const paint=()=>{
    if(!box)return;
    const f=state.stopped?{tone:'idle',label:'Paused',detail:''}:liveFreshness({...state,lastOk:state.lastOk??loadedAt},Date.now(),${FRESH_FOR_MS},liveAgo);
    box.hidden=false;box.dataset.tone=f.tone;
    box.querySelector('[data-live-label]').textContent=f.label;
    box.querySelector('[data-live-detail]').textContent=f.detail.replace(/^Updated /,'');
    box.setAttribute('aria-label',(f.label+'. '+f.detail+(state.stopped?'':' Refresh now.')).trim());
  };
  const live=createLive({
    now:()=>Date.now(),setTimeout:(fn,ms)=>setTimeout(fn,ms),clearTimeout:id=>clearTimeout(id),hidden:()=>document.hidden,
    onWake:wake=>{
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake()});
      addEventListener('pageshow',event=>{if(event.persisted)wake()});
      document.addEventListener('resume',wake);addEventListener('focus',wake);addEventListener('online',wake);
    },
    changed:next=>{state=next;paint();liveTick();if(onLost&&next.lost!==wasLost){wasLost=next.lost;onLost(wasLost)}},
  },refresh,{interval,timeout:8000,lostAfter:${LOST_AFTER_MS}});
  box?.addEventListener('click',()=>live.refresh());
  clearInterval(liveTimer);liveTimer=setInterval(()=>{live.check();paint();liveTick()},1000);
  // In the Home Screen app there is no browser pull-to-refresh, so a pull at the top refreshes.
  if(matchMedia('(display-mode: standalone)').matches||navigator.standalone){
    let startY=null;
    addEventListener('touchstart',e=>{startY=scrollY<=0&&e.touches.length===1?e.touches[0].clientY:null},{passive:true});
    addEventListener('touchend',e=>{if(startY!==null&&e.changedTouches[0].clientY-startY>80)live.refresh();startY=null},{passive:true});
  }
  liveTick();
  return live;
}
// A native menu that is open must not be replaced under the finger. iOS keeps a menu focused
// after it closes, so a focused menu only counts as in use shortly after the owner touched it.
let livePickedAt=0;
for(const type of ['pointerdown','keydown','focusin'])document.addEventListener(type,e=>{if(e.target?.tagName==='SELECT')livePickedAt=Date.now()},true);
document.addEventListener('change',e=>{if(e.target?.tagName==='SELECT')livePickedAt=0},true);
const livePicking=()=>document.activeElement?.tagName==='SELECT'&&Date.now()-livePickedAt<10000;
`;

/** The header indicator. Hidden until a page starts its live loop. */
export const liveIndicator = `<button type="button" id="live-status" class="live-status" data-tone="idle" hidden><span class="led" aria-hidden="true"></span><span data-live-label>Connecting…</span><span class="live-detail" data-live-detail></span></button>`;

export const liveStyle = `
.live-status{display:inline-flex;align-items:center;gap:8px;min-height:36px;margin-left:auto;padding:6px 12px;border:1px solid var(--edge);border-radius:999px;background:var(--raised);box-shadow:none;color:var(--text);font:500 12.5px var(--sans);font-variant-numeric:tabular-nums;cursor:pointer}
.live-status[hidden]{display:none}
.live-status .led{width:7px;height:7px}
.live-status[data-tone="ok"] .led{background:var(--ok);box-shadow:0 0 0 3px var(--ok-halo)}
.live-status[data-tone="warn"] .led{background:var(--warn);box-shadow:0 0 0 3px var(--warn-halo);animation:led-pulse 1.2s ease-in-out infinite}
.live-status[data-tone="idle"] .led{background:var(--muted);box-shadow:none}
.live-detail{color:var(--muted);font-weight:400}
.live-detail:empty{display:none}
.live-detail::before{content:"· Updated "}
.topline-end{display:flex;flex:1;align-items:center;justify-content:space-between;gap:10px;min-width:0}
@media (max-width:420px){.live-status{padding:6px 10px;gap:7px}.live-detail::before{content:"· "}}
`;

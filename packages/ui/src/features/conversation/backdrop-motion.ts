import { type Accessor, createSignal, onCleanup } from "solid-js";
import { useAmbientMotion } from "../../ambient-motion";
import { REDUCED_MOTION_QUERY } from "../../utils";

/**
 * Fork (docs/fork/FEATURES.md, "Backdrop motion budget"): a moving window backdrop draws at most this
 * many frames a second. Every backdrop frame makes the compositor redraw every glass surface above it,
 * so 60 or 120 Hz backdrops cost the GPU far more than they add to the look.
 */
export const BACKDROP_MAX_FPS = 30;

/** A backdrop rests this long after the last scroll event of any scroller. */
export const BACKDROP_SCROLL_REST_MS = 200;
/** ...and this long after a long task (heavy work on the main thread). */
export const BACKDROP_BUSY_REST_MS = 600;
/** ...and this long after the window resized or a large surface started a layout transition. */
export const BACKDROP_LAYOUT_REST_MS = 450;

const LAYOUT_TRANSITIONS = new Set([
  "width",
  "height",
  "min-width",
  "max-width",
  "flex-basis",
  "grid-template-columns",
  "grid-template-rows",
  "margin-left",
  "margin-right",
  "margin-inline-start",
  "margin-inline-end",
  "inset-inline-start",
  "inset-inline-end",
  "left",
  "right",
]);
/** A layout transition holds the backdrop only on a surface this share of the window or larger. */
const LARGE_SURFACE = 0.2;

let holdUntil = 0;
let held = false;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
const [holding, setHolding] = createSignal(false);

function release(): void {
  releaseTimer = undefined;
  const left = holdUntil - performance.now();
  if (left > 1) {
    releaseTimer = setTimeout(release, left);
    return;
  }
  held = false;
  setHolding(false);
}

/** Holds every moving backdrop still for `ms` from now (or longer, when a hold already runs). */
export function holdBackdropMotion(ms: number): void {
  const until = performance.now() + ms;
  if (until <= holdUntil) return;
  holdUntil = until;
  if (!held) {
    held = true;
    setHolding(true);
  }
  if (releaseTimer === undefined) releaseTimer = setTimeout(release, ms);
}

let listeners = 0;
let stopListening: (() => void) | undefined;

function onLayoutTransition(event: TransitionEvent): void {
  if (!LAYOUT_TRANSITIONS.has(event.propertyName)) return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const area = window.innerWidth * window.innerHeight;
  if (area > 0 && (target.clientWidth * target.clientHeight) / area < LARGE_SURFACE) return;
  holdBackdropMotion(BACKDROP_LAYOUT_REST_MS);
}

function listen(): () => void {
  const scrolled = () => holdBackdropMotion(BACKDROP_SCROLL_REST_MS);
  const resized = () => holdBackdropMotion(BACKDROP_LAYOUT_REST_MS);
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  document.addEventListener("transitionrun", onLayoutTransition, { capture: true, passive: true });
  window.addEventListener("resize", resized, { passive: true });
  let longTasks: PerformanceObserver | undefined;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    longTasks = new PerformanceObserver(() => holdBackdropMotion(BACKDROP_BUSY_REST_MS));
    longTasks.observe({ type: "longtask" });
  }
  return () => {
    document.removeEventListener("scroll", scrolled, { capture: true });
    document.removeEventListener("transitionrun", onLayoutTransition, { capture: true });
    window.removeEventListener("resize", resized);
    longTasks?.disconnect();
  };
}

function watchHolds(): void {
  listeners += 1;
  if (listeners === 1) stopListening = listen();
  onCleanup(() => {
    listeners -= 1;
    if (listeners > 0) return;
    stopListening?.();
    stopListening = undefined;
  });
}

function mediaSignal(query: string): Accessor<boolean> {
  const media = typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
  const [matches, setMatches] = createSignal(media?.matches ?? false);
  if (!media) return matches;
  const changed = () => setMatches(media.matches);
  media.addEventListener("change", changed);
  onCleanup(() => media.removeEventListener("change", changed));
  return matches;
}

function documentHidden(): Accessor<boolean> {
  const [hidden, setHidden] = createSignal(document.hidden);
  const changed = () => setHidden(document.hidden);
  document.addEventListener("visibilitychange", changed);
  onCleanup(() => document.removeEventListener("visibilitychange", changed));
  return hidden;
}

/**
 * Whether a moving backdrop may draw now. It rests while any scroller scrolls, after heavy main-thread
 * work, while the window is hidden or out of focus (the ambient pause of `WindowAmbientMotion`), and
 * always under reduced motion. Call it inside a component; it stops listening when the owner goes.
 */
export function useBackdropMotion(): Accessor<boolean> {
  const ambient = useAmbientMotion();
  const reduced = mediaSignal(REDUCED_MOTION_QUERY);
  const hidden = documentHidden();
  watchHolds();
  return () => ambient() && !reduced() && !hidden() && !holding();
}

// ------------------------------------------------------------------------------- custom pages

/** The message a backdrop page gets when it may move again or must rest. */
export const BACKDROP_MOTION_MESSAGE = "openbot:backdrop-motion";

export interface BackdropMotionMessage {
  type: typeof BACKDROP_MOTION_MESSAGE;
  running: boolean;
  fps: number;
}

export function backdropMotionMessage(running: boolean, fps = BACKDROP_MAX_FPS): BackdropMotionMessage {
  return { type: BACKDROP_MOTION_MESSAGE, running, fps };
}

/**
 * Runs first in a custom backdrop page (an opaque, sandboxed frame the app cannot reach into):
 * - `requestAnimationFrame` callbacks run at most `fps` times a second and not at all while resting;
 * - while resting, CSS animations, Web Animations, videos and timers stop, and `performance.now()` and
 *   frame times stand still, so the scene resumes where it stopped instead of jumping ahead.
 */
const BACKDROP_PAGE_MOTION = `(()=>{
const parentWindow=window.parent,nativeFrame=window.requestAnimationFrame.bind(window),nativeNow=performance.now.bind(performance);
const nativeTimeout=window.setTimeout.bind(window),nativeClearTimeout=window.clearTimeout.bind(window),nativeInterval=window.setInterval.bind(window);
let running=true,gap=1000/${BACKDROP_MAX_FPS},last=-Infinity,pending=0,offset=0,restedAt=0,nextId=1,callbacks=new Map();
const held=new Map(),pausedMedia=new Set(),pausedAnimations=new Set();
const style=document.createElement("style");
style.textContent="*,*::before,*::after{animation-play-state:paused!important}";
try{performance.now=()=>nativeNow()-offset;}catch{}
const frame=(now)=>{
pending=0;
if(!running)return;
if(now-last<gap-2){pending=nativeFrame(frame);return;}
last=now;
const due=callbacks;callbacks=new Map();
const time=now-offset;
for(const callback of due.values()){try{callback(time);}catch(error){nativeTimeout(()=>{throw error;});}}
};
window.requestAnimationFrame=(callback)=>{const id=nextId++;callbacks.set(id,callback);if(!pending&&running)pending=nativeFrame(frame);return id;};
window.cancelAnimationFrame=(id)=>{callbacks.delete(id);};
window.setTimeout=(handler,delay,...args)=>{
if(typeof handler!=="function")return nativeTimeout(handler,delay,...args);
const id=nativeTimeout(()=>{if(running)handler(...args);else held.set(id,()=>handler(...args));},delay);
return id;
};
window.clearTimeout=(id)=>{held.delete(id);nativeClearTimeout(id);};
window.setInterval=(handler,delay,...args)=>typeof handler!=="function"?nativeInterval(handler,delay,...args):nativeInterval(()=>{if(running)handler(...args);},delay);
const rest=()=>{
restedAt=nativeNow();
(document.head||document.documentElement).appendChild(style);
for(const media of document.querySelectorAll("video,audio")){if(!media.paused){pausedMedia.add(media);media.pause();}}
if(typeof document.getAnimations==="function"){for(const animation of document.getAnimations()){if(animation.playState==="running"&&!(typeof CSSAnimation!=="undefined"&&animation instanceof CSSAnimation)&&!(typeof CSSTransition!=="undefined"&&animation instanceof CSSTransition)){pausedAnimations.add(animation);animation.pause();}}}
};
const move=()=>{
offset+=nativeNow()-restedAt;
style.remove();
for(const media of pausedMedia)media.play().catch(()=>undefined);
pausedMedia.clear();
for(const animation of pausedAnimations)animation.play();
pausedAnimations.clear();
const due=[...held.values()];held.clear();
for(const run of due){try{run();}catch(error){nativeTimeout(()=>{throw error;});}}
if(callbacks.size>0&&!pending)pending=nativeFrame(frame);
};
addEventListener("message",(event)=>{
const data=event.data;
if(event.source!==parentWindow||!data||data.type!=="${BACKDROP_MOTION_MESSAGE}")return;
if(typeof data.fps==="number"&&data.fps>0)gap=1000/data.fps;
const next=data.running!==false;
if(next===running)return;
running=next;
if(next)move();else rest();
});
})();`;

const MOTION_SCRIPT = `<script id="openbot-backdrop-motion">${BACKDROP_PAGE_MOTION}</script>`;
const OPENING = /<(?:!--|script\b|style\b|template\b|textarea\b|title\b)/iu;

/** The page with the motion budget script placed before any script of the page itself. */
export function backdropPageHtml(html: string): string {
  const opening = OPENING.exec(html)?.index ?? html.length;
  const head = /<head\b[^>]*>/iu.exec(html);
  if (head && head.index < opening) {
    const end = head.index + head[0].length;
    return `${html.slice(0, end)}${MOTION_SCRIPT}${html.slice(end)}`;
  }
  for (const tag of [/<html\b[^>]*>/iu, /<!doctype\b[^>]*>/iu]) {
    const match = tag.exec(html);
    if (match && match.index < opening) {
      const end = match.index + match[0].length;
      return `${html.slice(0, end)}<head>${MOTION_SCRIPT}</head>${html.slice(end)}`;
    }
  }
  return `<!doctype html><html><head>${MOTION_SCRIPT}</head><body>${html}</body></html>`;
}

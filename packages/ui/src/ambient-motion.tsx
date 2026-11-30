import type { JSX } from "@solidjs/web";
import { type Accessor, createContext, createSignal, onCleanup, useContext } from "solid-js";

const AmbientMotionContext = createContext<() => boolean>(() => true);

export const AMBIENT_MOTION_PAUSED_ATTRIBUTE = "data-openbot-ambient-motion-paused";

export function AmbientMotion(props: { when: boolean; children: JSX.Element }): JSX.Element {
  return <AmbientMotionContext value={() => props.when}>{props.children}</AmbientMotionContext>;
}

export function useAmbientMotion(): () => boolean {
  return useContext(AmbientMotionContext);
}

// ------------------------------------------------------------------------------------- holds

/** Moving decoration rests this long after the last scroll event of any scroller... */
export const MOTION_SCROLL_REST_MS = 200;
/** ...this long after the window resized or something started a layout transition... */
export const MOTION_LAYOUT_REST_MS = 450;
/** ...and the window backdrop also this long after a long task (heavy main-thread work). */
export const MOTION_BUSY_REST_MS = 600;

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

/**
 * "interaction": scrolling or resizing the window. "busy": a long task or a layout transition (a panel
 * or the sidebar sliding). Ambient motion (avatar faces, shines, the window backdrop) rests during an
 * interaction; only the window backdrop also rests while busy, so a working agent's face keeps moving
 * while it streams or a panel opens.
 */
export type MotionHold = "interaction" | "busy";

function createHold() {
  const [holding, setHolding] = createSignal(false);
  let until = 0;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    timer = undefined;
    const left = until - performance.now();
    if (left > 1) {
      timer = setTimeout(release, left);
      return;
    }
    held = false;
    setHolding(false);
  };
  const hold = (ms: number) => {
    const next = performance.now() + ms;
    if (next <= until) return;
    until = next;
    if (!held) {
      held = true;
      setHolding(true);
    }
    if (timer === undefined) timer = setTimeout(release, ms);
  };
  return { holding, hold };
}

const HOLDS: Record<MotionHold, ReturnType<typeof createHold>> = { interaction: createHold(), busy: createHold() };

/** Holds moving decoration still for `ms` from now (or longer, when a hold already runs). */
export function holdMotion(ms: number, kind: MotionHold = "interaction"): void {
  HOLDS[kind].hold(ms);
}

// No size check: reading the element's size here would force a layout at the start of every transition.
function onLayoutTransition(event: TransitionEvent): void {
  if (LAYOUT_TRANSITIONS.has(event.propertyName)) holdMotion(MOTION_LAYOUT_REST_MS, "busy");
}

function listen(): () => void {
  const scrolled = () => holdMotion(MOTION_SCROLL_REST_MS);
  const resized = () => holdMotion(MOTION_LAYOUT_REST_MS);
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  document.addEventListener("transitionrun", onLayoutTransition, { capture: true, passive: true });
  window.addEventListener("resize", resized, { passive: true });
  let longTasks: PerformanceObserver | undefined;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    longTasks = new PerformanceObserver(() => holdMotion(MOTION_BUSY_REST_MS, "busy"));
    longTasks.observe({ type: "longtask" });
  }
  return () => {
    document.removeEventListener("scroll", scrolled, { capture: true });
    document.removeEventListener("transitionrun", onLayoutTransition, { capture: true });
    window.removeEventListener("resize", resized);
    longTasks?.disconnect();
  };
}

let listeners = 0;
let stopListening: (() => void) | undefined;

/** The current holds. Call it inside a component; the listeners stop when the last owner goes. */
export function useMotionHolds(): Record<MotionHold, Accessor<boolean>> {
  listeners += 1;
  if (listeners === 1) stopListening = listen();
  onCleanup(() => {
    listeners -= 1;
    if (listeners > 0) return;
    stopListening?.();
    stopListening = undefined;
  });
  return { interaction: HOLDS.interaction.holding, busy: HOLDS.busy.holding };
}

// ---------------------------------------------------------------------------- offscreen loops

/** A looping animation this close to the window's edge keeps running, so it is moving when it shows. */
const OFFSCREEN_MARGIN = "96px";
/** Past this many kinds, the "loops forever?" answers are cleared. */
const SWEEP_AT = 400;
/**
 * Fork (perf-idle): every this many newly watched elements, and once no new loop started for a while,
 * the watched elements that left the document are dropped. A removed element that was out of view gets
 * no IntersectionObserver entry, so before, up to 400 removed elements (each holding its whole removed
 * row or working tray, avatars included) stayed in memory for the rest of the session.
 */
export const OFFSCREEN_SWEEP_EVERY = 16;
export const OFFSCREEN_SWEEP_IDLE_MS = 4_000;

type Styled = Element & ElementCSSInlineStyle;

function hasInlineStyle(element: Element): element is Styled {
  return "style" in element && element.style instanceof CSSStyleDeclaration;
}

function loopsForever(animation: Animation): boolean {
  return animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY;
}

/**
 * Fork (docs/fork/FEATURES.md, "Backdrop motion budget"): every CSS animation that loops forever
 * (spinners, working badges, pulses, shines) pauses while its element is out of view: scrolled away in
 * the chat or the sidebar, or clipped by a closed panel. It plays on from the same frame when it comes
 * back. The pause is an inline `animation-play-state`, set and removed only by this watcher, so the
 * stylesheet's own pauses (the ambient pause, reduced motion) keep working. Loops on `::before` and
 * `::after` are paused through the Web Animations API instead.
 */
export function pauseOffscreenLoops(root: Document = document): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  const watched = new Set<Element>();
  // Whether an animation name on a kind of element loops forever. Every streamed word, row and menu
  // starts an animation; after the first of a kind, this answers without asking the element.
  const loopsByKind = new Map<string, boolean>();
  const pausedPseudo = new Map<Element, Animation[]>();
  const pausedInline = new Set<Element>();

  const show = (element: Element) => {
    if (pausedInline.delete(element) && hasInlineStyle(element)) element.style.removeProperty("animation-play-state");
    for (const animation of pausedPseudo.get(element) ?? []) animation.play();
    pausedPseudo.delete(element);
  };
  const hide = (element: Element) => {
    if (hasInlineStyle(element) && !pausedInline.has(element) && element.style.animationPlayState === "") {
      element.style.animationPlayState = "paused";
      pausedInline.add(element);
    }
    if (pausedPseudo.has(element)) return;
    const loops = element
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target === element &&
          animation.effect.pseudoElement !== null &&
          animation.playState === "running" &&
          loopsForever(animation),
      );
    for (const animation of loops) animation.pause();
    if (loops.length > 0) pausedPseudo.set(element, loops);
  };
  const forget = (element: Element) => {
    show(element);
    observer.unobserve(element);
    watched.delete(element);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.target.isConnected) forget(entry.target);
        else if (entry.isIntersecting) show(entry.target);
        else hide(entry.target);
      }
    },
    { rootMargin: OFFSCREEN_MARGIN },
  );
  const started = (event: AnimationEvent) => {
    const element = event.target;
    if (!(element instanceof Element) || watched.has(element)) return;
    const pseudo = event.pseudoElement === "" ? null : event.pseudoElement;
    const kind = `${event.animationName}|${pseudo ?? ""}|${element.localName}.${element.getAttribute("class") ?? ""}`;
    const known = loopsByKind.get(kind);
    if (known === false) return;
    if (known === true) {
      watch(element);
      return;
    }
    const animations = pseudo === null ? element.getAnimations() : element.getAnimations({ subtree: true });
    const loops = animations.some(
      (animation) =>
        animation instanceof CSSAnimation &&
        animation.animationName === event.animationName &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target === element &&
        animation.effect.pseudoElement === pseudo &&
        loopsForever(animation),
    );
    if (loopsByKind.size > SWEEP_AT) loopsByKind.clear();
    loopsByKind.set(kind, loops);
    if (loops) watch(element);
  };
  let watchedSinceSweep = 0;
  let idleSweep: ReturnType<typeof setTimeout> | undefined;
  const sweep = () => {
    watchedSinceSweep = 0;
    if (idleSweep !== undefined) clearTimeout(idleSweep);
    idleSweep = undefined;
    for (const old of watched) if (!old.isConnected) forget(old);
  };
  const watch = (element: Element) => {
    watched.add(element);
    observer.observe(element);
    watchedSinceSweep += 1;
    if (watchedSinceSweep >= OFFSCREEN_SWEEP_EVERY) sweep();
    else idleSweep ??= setTimeout(sweep, OFFSCREEN_SWEEP_IDLE_MS);
  };
  root.addEventListener("animationstart", started, { capture: true, passive: true });
  return () => {
    if (idleSweep !== undefined) clearTimeout(idleSweep);
    root.removeEventListener("animationstart", started, { capture: true });
    for (const element of watched) show(element);
    observer.disconnect();
    watched.clear();
  };
}

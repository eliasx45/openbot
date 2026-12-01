// Fork (docs/fork/FEATURES.md, "Side panel and shell motion" and "Sidebar and side panel slides keep the
// chat still"): closing or opening the sidebar changes the window's columns once; then the sidebar and the
// chat slide together, like one strip:
// - the sidebar stays fully drawn (its rows, folders and top bar) while it slides out or in. A closing
//   sidebar turns compact only once it is out of sight (layout.tsx `sidebarSliding`);
// - the chat's start edge follows the sidebar's end edge; its end edge never moves, so the header's
//   buttons, the composer's send button and an open side panel stay where they are;
// - the top bar's buttons that stay (back, forward, the sidebar toggle) glide to their new places;
// - the chat's text column keeps the narrower of its two widths (chat-column-hold.ts): it re-wraps once,
//   cross-faded, at the click when the sidebar opens and at the end when it closes;
// - a toggle mid-slide reverses from where everything is.
// The sidebar and the chat move by their start margins, on the main thread and one clock, so they can't
// drift apart in a slow frame; the sidebar's content and the chat's rows keep their sizes, so a frame only
// moves boxes.
import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { holdChatColumns } from "./features/conversation/chat-column-hold";

const SIDEBAR_SLIDE_MS = MOTION.inSlowMs;
const SLIDE_TIMING: KeyframeAnimationOptions = {
  duration: SIDEBAR_SLIDE_MS,
  easing: MOTION.easeMove,
  fill: "forwards",
};
/** Set by window.css on a frame whose sidebar column collapses when the sidebar closes. */
const COLUMN_CLOSES_PROPERTY = "--app-frame-sidebar-column-closes";
/** The top bar's buttons shown open and closed: they glide between their two places. */
const STAYING_BUTTONS = ".sidebar-topbar-actions > :is(.sidebar-history-button, .sidebar-toggle-button)";

interface Origin {
  closing: boolean;
  width: number;
  /** How far the chat's start edge is from its place with the sidebar closed (0 to `width`, inline px). */
  offset: number;
  /** The staying buttons' inline-start edges now, on screen. */
  buttons: Array<{ element: HTMLElement; start: number }>;
  /** Closing: where the staying buttons sit in the compact top bar, from the sidebar's start edge. */
  compactStarts: number[];
  release: () => void;
}

interface Running {
  closing: boolean;
  /** A toggle mid-slide took over this slide: its stop leaves the look to the next one. */
  superseded: boolean;
}

const origins = new WeakMap<HTMLElement, Origin>();
const running = new WeakMap<HTMLElement, Running>();

function parts(frame: HTMLElement) {
  return {
    panes: frame.querySelector<HTMLElement>(":scope > .app-frame-panes"),
    sidebar: frame.querySelector<HTMLElement>(":scope > .sidebar"),
  };
}

/** An element's inline-start edge on screen, in inline px from the frame's start edge. */
function inlineStart(frame: HTMLElement, element: Element, isRtl: boolean): number {
  const box = element.getBoundingClientRect();
  const frameBox = frame.getBoundingClientRect();
  return isRtl ? frameBox.right - box.right : box.left - frameBox.left;
}

/** An element's own translation along the inline axis (inline px). */
function inlineShift(element: Element, isRtl: boolean): number {
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none" || typeof DOMMatrixReadOnly !== "function") return 0;
  const x = new DOMMatrixReadOnly(transform).m41;
  return isRtl ? -x : x;
}

function marginStart(element: HTMLElement): number {
  const value = Number.parseFloat(getComputedStyle(element).marginInlineStart);
  return Number.isFinite(value) ? value : 0;
}

/** Whether closing the sidebar takes its column away here (window.css says so). */
function sidebarColumnCloses(frame: HTMLElement): boolean {
  return getComputedStyle(frame).getPropertyValue(COLUMN_CLOSES_PROPERTY).trim() === "1";
}

/**
 * The compact top bar shows the staying buttons first, in the place of the open bar's first buttons:
 * their starts from the sidebar's start edge, from the open bar's first button and gap.
 */
function compactStarts(frame: HTMLElement, sidebar: HTMLElement, buttons: HTMLElement[], isRtl: boolean): number[] {
  const row = sidebar.querySelector<HTMLElement>(".sidebar-topbar-actions");
  const shown = row ? [...row.children].filter((child) => child.getBoundingClientRect().width > 0) : [];
  const [first, second] = shown;
  if (!first) return [];
  const sidebarStart = inlineStart(frame, sidebar, isRtl);
  const startOf = (element: Element) => inlineStart(frame, element, isRtl) - inlineShift(element, isRtl);
  const gap = second ? startOf(second) - (startOf(first) + first.getBoundingClientRect().width) : 0;
  let next = startOf(first) - sidebarStart;
  return buttons.map((button) => {
    const start = next;
    next += button.getBoundingClientRect().width + gap;
    return start;
  });
}

/**
 * Before the sidebar opens or closes (the window still has its old layout): measures where things are now,
 * and holds the chat's text column. Returns whether a slide will play. `width` is the sidebar's open width.
 */
export function prepareSidebarSlide(frame: HTMLElement, closing: boolean, width: number): boolean {
  origins.get(frame)?.release();
  origins.delete(frame);
  const { panes, sidebar } = parts(frame);
  if (!panes || !sidebar || prefersReducedMotion() || typeof panes.animate !== "function" || width < 1) return false;
  // The styles say (without a layout) whether the column moves. Where they don't (no window rail, a narrow
  // window, a chat window) the sidebar switches at once.
  if (sidebarColumnCloses(frame) !== true) return false;
  const isRtl = getComputedStyle(frame).direction === "rtl";
  const current = running.get(frame);
  if (current) current.superseded = true;
  // Mid-slide, the chat is where its animated margin puts it; at rest a whole sidebar away, or at 0.
  const margin = marginStart(panes);
  const offset = current
    ? Math.min(width, Math.max(0, current.closing ? margin : width + margin))
    : closing
      ? width
      : 0;
  const buttons = [...sidebar.querySelectorAll<HTMLElement>(STAYING_BUTTONS)].map((element) => ({
    element,
    start: inlineStart(frame, element, isRtl),
  }));
  origins.set(frame, {
    closing,
    width,
    offset,
    buttons,
    compactStarts: closing
      ? compactStarts(
          frame,
          sidebar,
          buttons.map((button) => button.element),
          isRtl,
        )
      : [],
    release: holdChatColumns(panes, "sidebar", closing ? width : -width, "narrower"),
  });
  return true;
}

/**
 * Plays the slide prepared by `prepareSidebarSlide`, once the columns have changed. `onEnd` runs when the
 * slide is over (not when a toggle mid-slide takes it over). Returns a stop function.
 */
export function slideSidebar(frame: HTMLElement, closed: boolean, onEnd: () => void): () => void {
  const origin = origins.get(frame);
  origins.delete(frame);
  const { panes, sidebar } = parts(frame);
  if (!origin || origin.closing !== closed || !panes || !sidebar) {
    origin?.release();
    onEnd();
    return () => {};
  }
  const { width, offset } = origin;
  // Drawn and above the chat for the whole slide (window.css), with no list morph behind it (app-shell.css),
  // set before any style is computed. It keeps its open width (a closed column has none, and a start
  // margin would stretch it).
  sidebar.setAttribute("data-sidebar-sliding", closed ? "closing" : "opening");
  sidebar.style.width = `${width}px`;
  const isRtl = getComputedStyle(frame).direction === "rtl";
  const state: Running = { closing: closed, superseded: false };
  running.set(frame, state);
  const margin = (value: number) => ({ marginInlineStart: `${value}px` });
  const sidebarFrom = offset - width;
  const sidebarTo = closed ? -width : 0;
  const animations: Animation[] = [
    // The chat's start edge goes from `offset` to its new place. With the sidebar open its column starts
    // a sidebar's width further, so its margin is counted from there; its end edge stays put.
    panes.animate([margin(closed ? offset : offset - width), margin(0)], SLIDE_TIMING),
    // The sidebar's end edge is the chat's start edge in every frame.
    sidebar.animate([margin(sidebarFrom), margin(sidebarTo)], SLIDE_TIMING),
  ];
  // The staying buttons glide from where they were to their new places. Their box moves with the
  // sidebar's margin; a transform makes up the difference, linear in the same eased progress.
  const sidebarHome = inlineStart(frame, sidebar, isRtl) - sidebarFrom;
  const sign = isRtl ? -1 : 1;
  for (const [index, { element, start }] of origin.buttons.entries()) {
    if (!element.isConnected) continue;
    const home = inlineStart(frame, element, isRtl) - sidebarFrom;
    const compact = origin.compactStarts[index];
    const target = closed && compact !== undefined ? sidebarHome + compact : home;
    const from = start - home - sidebarFrom;
    const to = target - home - sidebarTo;
    animations.push(
      element.animate(
        [{ transform: `translateX(${sign * from}px)` }, { transform: `translateX(${sign * to}px)` }],
        SLIDE_TIMING,
      ),
    );
  }
  let stopped = false;
  const stop = (finished: boolean) => {
    if (stopped) return;
    stopped = true;
    if (running.get(frame) === state) running.delete(frame);
    for (const animation of animations) animation.cancel();
    sidebar.removeAttribute("data-sidebar-sliding");
    sidebar.style.removeProperty("width");
    origin.release();
    if (state.superseded && !finished) return;
    onEnd();
    if (closed && finished) settleButtons(frame, sidebar, origin, isRtl);
  };
  const [slide] = animations;
  slide?.finished.then(
    () => stop(true),
    () => stop(false),
  );
  return () => stop(false);
}

/**
 * After a close, the compact top bar is drawn in the next frame. Its buttons should already be where the
 * slide left them; if the compact bar placed one elsewhere, it glides the rest of the way.
 */
function settleButtons(frame: HTMLElement, sidebar: HTMLElement, origin: Origin, isRtl: boolean): void {
  requestAnimationFrame(() => {
    const sidebarStart = inlineStart(frame, sidebar, isRtl);
    for (const [index, { element }] of origin.buttons.entries()) {
      const planned = origin.compactStarts[index];
      if (!element.isConnected || planned === undefined) continue;
      const miss = sidebarStart + planned - inlineStart(frame, element, isRtl);
      if (Math.abs(miss) < 0.5) continue;
      element.animate([{ transform: `translateX(${(isRtl ? -1 : 1) * miss}px)` }, { transform: "none" }], {
        duration: MOTION.inFastMs,
        easing: MOTION.easeMove,
      });
    }
  });
}

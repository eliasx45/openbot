// Fork (docs/fork/FEATURES.md, "Side panel and shell motion" and "Sidebar and side panel slides never
// re-wrap the chat mid-slide"): closing or opening the sidebar changes the window's columns once; the
// chat then slides to its new place with `transform` (FLIP) instead of being laid out again on every
// frame. During the slide:
// - the chat's text column keeps the narrower of its two widths, so its lines never re-wrap mid-slide
//   and nothing is cut by the window's edge. It re-wraps once: at the start when the sidebar opens
//   (the chat gets narrower), at the end when it closes (the chat gets wider);
// - the chat's end edge stays where it is on screen, so the header's buttons, the send button and an
//   open side panel don't slide out of the window and pop back.
import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";

const SIDEBAR_SLIDE_MS = MOTION.inSlowMs;

/** Set by window.css on a frame whose sidebar column collapses when the sidebar closes. */
const COLUMN_CLOSES_PROPERTY = "--app-frame-sidebar-column-closes";

/** Where a slide that was stopped mid-way left the panes (LTR px from their place then), and when. */
const interruptedAt = new WeakMap<HTMLElement, { offset: number; at: number }>();
/** A reversal follows its stop in the same task; an older stop is no reversal. */
const REVERSAL_WINDOW_MS = 50;

/** Whether closing the sidebar takes its column away here; `null` when the styles don't say. */
function sidebarColumnCloses(frame: HTMLElement): boolean | null {
  const value = getComputedStyle(frame).getPropertyValue(COLUMN_CLOSES_PROPERTY).trim();
  return value === "" ? null : value === "1";
}

/**
 * Plays the slide after the columns changed. `openWidth` is the sidebar's width while open (measured
 * before closing, or the column's width after opening). Returns a stop function.
 */
export function slideSidebar(frame: HTMLElement, closed: boolean, openWidth: number): () => void {
  const panes = frame.querySelector<HTMLElement>(":scope > .app-frame-panes");
  const sidebar = frame.querySelector<HTMLElement>(":scope > .sidebar");
  if (!panes || !sidebar || prefersReducedMotion() || typeof panes.animate !== "function") return () => {};
  // The styles say (without a layout) whether the column moves. A layout read here would lay out and
  // re-wrap the whole chat at its new width in the click's task, before the freeze below applies.
  const closes = sidebarColumnCloses(frame);
  if (closes === false) return () => {};
  let width = openWidth;
  if (closes === null) {
    // Only a sidebar that really left (or came back) slides: some layouts keep it in place.
    width = closed ? openWidth : sidebar.getBoundingClientRect().width;
    if (closed && sidebar.getBoundingClientRect().width > width - 1) return () => {};
  }
  if (width < 1) return () => {};
  const direction = getComputedStyle(frame).direction === "rtl" ? -1 : 1;
  // How far the panes are from their new place, toward the window's end (LTR px): a full sidebar's width,
  // or less when this slide reverses one that is still running (it goes back from where the panes are).
  const stoppedAt = interruptedAt.get(frame);
  interruptedAt.delete(frame);
  const reversedAt = stoppedAt && performance.now() - stoppedAt.at < REVERSAL_WINDOW_MS ? stoppedAt.offset : undefined;
  const reversedFrom = reversedAt === undefined ? undefined : closed ? reversedAt + width : reversedAt - width;
  const from =
    reversedFrom !== undefined && Math.abs(reversedFrom) < width && Math.sign(reversedFrom) === (closed ? 1 : -1)
      ? reversedFrom
      : closed
        ? width
        : -width;
  const timing: KeyframeAnimationOptions = { duration: SIDEBAR_SLIDE_MS, easing: MOTION.easeMove };
  const animations: Animation[] = [];
  const chat = panes.querySelector<HTMLElement>(".conversation-panel");
  const scroll = chat?.querySelector<HTMLElement>(":scope > .conversation-scroll");
  const edge = (value: number) => ({ marginInlineEnd: `${value}px` });
  animations.push(panes.animate([{ transform: `translateX(${from * direction}px)` }, { transform: "none" }], timing));
  if (closed) {
    // The panes are wide at once and come in from where they were. The chat's end margin shrinks as
    // the panes slide, so its end edge stays put on screen; the scroll's grows by as much, so the text
    // column keeps its old width until the slide ends.
    if (chat && scroll)
      animations.push(
        chat.animate([edge(from), edge(0)], timing),
        scroll.animate([edge(width - from), edge(width)], timing),
      );
  } else {
    // The panes keep their wide width while they slide (no gap opens at the window's edge) and narrow
    // once at the end. The chat's end edge stays put; its text column takes its new width at once.
    panes.style.marginInlineEnd = `-${width}px`;
    if (chat && scroll)
      animations.push(
        chat.animate([edge(width + from), edge(width)], timing),
        scroll.animate([edge(-from), edge(0)], timing),
      );
    // The list fades in beside the chat; the top bar never left, so it stays still.
    for (const part of sidebar.querySelectorAll<HTMLElement>(":scope > :not(.sidebar-topbar)"))
      animations.push(
        part.animate(
          [
            { opacity: 0, transform: `translateX(${-MOTION.shiftPx * direction}px)` },
            { opacity: 1, transform: "none" },
          ],
          { duration: MOTION.inMs, easing: MOTION.easeEnter },
        ),
      );
  }
  // The list switches between its full and compact look out of sight: no morph (app-shell.css).
  sidebar.setAttribute("data-sidebar-sliding", "");
  let stopped = false;
  let finished = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    // Stopped mid-slide (the sidebar toggled again): the next slide starts where the panes are now.
    if (!finished && typeof DOMMatrixReadOnly === "function") {
      const offset = new DOMMatrixReadOnly(getComputedStyle(panes).transform).m41 * direction;
      if (Number.isFinite(offset)) interruptedAt.set(frame, { offset, at: performance.now() });
    }
    sidebar.removeAttribute("data-sidebar-sliding");
    panes.style.removeProperty("margin-inline-end");
    for (const animation of animations) animation.cancel();
  };
  const [slide] = animations;
  slide?.finished.then(() => {
    finished = true;
    stop();
  }, stop);
  return stop;
}

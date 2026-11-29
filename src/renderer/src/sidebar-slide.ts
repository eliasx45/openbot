// Fork (docs/fork/FEATURES.md, "Side panel and shell motion"): closing or opening the sidebar changes
// the window's columns once; the chat then slides to its new place with `transform` (FLIP) instead
// of being laid out again on every frame. Opening keeps the chat at its wide width while it slides
// (so no gap opens at the right edge) and narrows it once at the end; closing widens it at once.
import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";

export const SIDEBAR_SLIDE_MS = MOTION.inSlowMs;

/**
 * Plays the slide after the columns changed. `openWidth` is the sidebar's width while open (measured
 * before closing, or now after opening). Returns a stop function.
 */
export function slideSidebar(frame: HTMLElement, closed: boolean, openWidth: number): () => void {
  const panes = frame.querySelector<HTMLElement>(":scope > .app-frame-panes");
  const sidebar = frame.querySelector<HTMLElement>(":scope > .sidebar");
  if (!panes || !sidebar || prefersReducedMotion() || typeof panes.animate !== "function") return () => {};
  const width = closed ? openWidth : sidebar.getBoundingClientRect().width;
  // Only a sidebar that really left (or came back) slides: some layouts keep it in place.
  if (width < 1 || (closed && sidebar.getBoundingClientRect().width > width - 1)) return () => {};
  const direction = getComputedStyle(frame).direction === "rtl" ? -1 : 1;
  const shift = direction * width;
  const timing: KeyframeAnimationOptions = { duration: SIDEBAR_SLIDE_MS, easing: MOTION.easeMove };
  const animations: Animation[] = [];
  if (closed) {
    animations.push(panes.animate([{ transform: `translateX(${shift}px)` }, { transform: "none" }], timing));
  } else {
    // Keep the chat wide until it has slid; it narrows once at the end.
    panes.style.marginInlineEnd = `-${width}px`;
    animations.push(panes.animate([{ transform: `translateX(${-shift}px)` }, { transform: "none" }], timing));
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
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    panes.style.removeProperty("margin-inline-end");
    for (const animation of animations) animation.cancel();
  };
  const [slide] = animations;
  slide?.finished.then(stop, stop);
  return stop;
}

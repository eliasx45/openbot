import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";

/**
 * Fork (docs/fork/FEATURES.md, "perf-scroll"): after a jump to the latest from far above (the "N new messages"
 * or scroll-to-latest button), the latest rows are already drawn in place. They rise the last few px into it
 * on the compositor (transform and opacity only, 250 ms, ease-out), so the jump still reads as going down,
 * without a smooth scroll that drew every row on the way.
 */
const RISE_PX = 96;
const FROM_OPACITY = 0.4;

export function playLatestArrival(scroller: HTMLElement): void {
  if (prefersReducedMotion()) return;
  const rise = Math.min(RISE_PX, Math.round(scroller.clientHeight / 4));
  for (const element of scroller.querySelectorAll<HTMLElement>(
    ":scope > .virtual-chat-list, :scope > .conversation-live",
  )) {
    if (typeof element.animate !== "function") continue;
    element.animate(
      [
        { transform: `translateY(${rise}px)`, opacity: FROM_OPACITY },
        { transform: "translateY(0)", opacity: 1 },
      ],
      { duration: MOTION.inSlowMs, easing: MOTION.easeEnter },
    );
  }
}

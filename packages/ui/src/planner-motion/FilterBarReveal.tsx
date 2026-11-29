import type { JSX } from "@solidjs/web";
import { createEffect, Show, untrack } from "solid-js";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { afterAttach, plannerMotionAllowed } from "./motion";

export interface FilterBarRevealProps {
  open: boolean;
  /** The filter pills. */
  bar: JSX.Element;
  /** The content under the bar (the list). */
  children: JSX.Element;
  class?: string;
}

/** How far the content visibly moves: Woday's 14 px, never more than the bar's own height. */
function shiftFor(barHeight: number): number {
  return Math.min(PLANNER_MOTION.filterRevealPx, barHeight);
}

/**
 * A filter bar that opens above the content (REPORT §3b #8). The bar takes its height at once; the content
 * slides the last 14 px down in 83 ms (5 frames; Woday's steps 8, 3, 2, 1 px) and the pills fade in over
 * 3 frames, no scale. Closing gives the bar's height back at once and the content slides the last 14 px up.
 * With "Reduce motion" both are instant.
 */
export function FilterBarReveal(props: FilterBarRevealProps): JSX.Element {
  let content: HTMLDivElement | undefined;
  let barHeight = 0;
  let revealOnMount = untrack(() => !props.open);

  const push = (from: number) => {
    if (!content || !plannerMotionAllowed(content) || from === 0) return;
    content.animate([{ transform: `translateY(${from}px)` }, { transform: "translateY(0px)" }], {
      duration: PLANNER_MOTION.filterRevealMs,
      easing: PLANNER_MOTION.easeReveal,
      composite: "add",
    });
  };

  const reveal = (bar: HTMLElement) => {
    barHeight = bar.offsetHeight;
    if (!plannerMotionAllowed(bar)) return;
    push(-shiftFor(barHeight));
    bar.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: PLANNER_MOTION.filterPillsMs,
      easing: MOTION.easeEnter,
    });
  };

  createEffect(
    () => props.open,
    (open) => {
      if (open) return;
      push(shiftFor(barHeight));
      revealOnMount = true;
    },
    { defer: true },
  );

  const attachBar = (element: HTMLDivElement) => {
    afterAttach(element, (bar) => {
      if (revealOnMount) reveal(bar);
      else barHeight = bar.offsetHeight;
      revealOnMount = false;
    });
  };

  return (
    <div class={cx("ui-filter-reveal", props.class)}>
      <Show when={props.open}>
        <div ref={attachBar} class="ui-filter-reveal-bar">
          {props.bar}
        </div>
      </Show>
      <div ref={content} class="ui-filter-reveal-content">
        {props.children}
      </div>
    </div>
  );
}

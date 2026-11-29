import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { CrossBlur } from "./CrossBlur";
import { createWaapiPresence } from "./motion";

export interface SidePaneProps {
  open: boolean;
  /** The item shown: a new key cross-fades the content in 100 ms. */
  itemKey: string;
  children: (itemKey: string) => JSX.Element;
  label: string;
  class?: string;
}

/**
 * An in-window side pane (REPORT §3b #6). It takes its place in the layout at once (the main content narrows in
 * the same frame, no layout tween) and fades in where it is in 80 ms (5 frames), from 30 %, no slide. It closes
 * with a 40 ms fade, then the layout snaps back. A new item cross-fades in 100 ms. With "Reduce motion" all of
 * it is instant.
 */
export function SidePane(props: SidePaneProps): JSX.Element {
  const presence = createWaapiPresence(() => props.open, {
    enter: (element) =>
      element.animate([{ opacity: PLANNER_MOTION.paneOpacityFrom }, { opacity: 1 }], {
        duration: PLANNER_MOTION.paneFadeMs,
        easing: MOTION.easeEnter,
      }),
    exit: (element) =>
      element.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: PLANNER_MOTION.paneCloseMs,
        easing: "linear",
        fill: "forwards",
      }),
  });
  return (
    <Show when={presence.present()}>
      <aside ref={presence.ref} class={cx("ui-side-pane", props.class)} aria-label={props.label}>
        <CrossBlur value={props.itemKey} variant="fade">
          {props.children}
        </CrossBlur>
      </aside>
    </Show>
  );
}

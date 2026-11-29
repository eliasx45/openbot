import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { EDGE_PANEL_IN, springKeyframesOver } from "../spring-motion";
import { cx } from "../utils";
import { createWaapiPresence } from "./motion";

const EDGE_GAP_PX = 16;

/** How far the panel travels: its width plus the gap to the edge, toward its side. */
function offscreen(element: HTMLElement, side: "left" | "right"): number {
  const travel = element.offsetWidth + EDGE_GAP_PX;
  return side === "left" ? -travel : travel;
}

/** In: a critically damped spring, translate only, settled in 16 frames (267 ms). */
export function edgePanelIn(element: HTMLElement, side: "left" | "right"): Animation {
  const distance = offscreen(element, side);
  return element.animate(
    springKeyframesOver(EDGE_PANEL_IN, PLANNER_MOTION.edgePanelInMs, (progress) => ({
      transform: `translateX(${(1 - progress) * distance}px)`,
    })),
    { duration: PLANNER_MOTION.edgePanelInMs, easing: "linear" },
  );
}

/** Out: 13 frames (220 ms) with the exit ease, accelerating off the edge. */
export function edgePanelOut(element: HTMLElement, side: "left" | "right"): Animation {
  return element.animate([{ transform: "none" }, { transform: `translateX(${offscreen(element, side)}px)` }], {
    duration: PLANNER_MOTION.edgePanelOutMs,
    easing: MOTION.easeExit,
    fill: "forwards",
  });
}

export interface EdgePanelProps {
  open: boolean;
  side?: "left" | "right";
  label: string;
  /** Place it in its positioned parent instead of the window (stories, a frame inside a page). */
  contained?: boolean;
  class?: string;
  children: JSX.Element;
}

/**
 * A panel that slides in from a screen edge (REPORT §3b #5): translate only, no fade or blur, so its content can
 * be read while it moves. In 267 ms on a spring with no overshoot, out in 220 ms ease-in. Opening again while it
 * leaves turns it around where it is. With "Reduce motion" it appears and goes at once.
 */
export function EdgePanel(props: EdgePanelProps): JSX.Element {
  const side = () => props.side ?? "right";
  const presence = createWaapiPresence(() => props.open, {
    enter: (element) => edgePanelIn(element, side()),
    exit: (element) => edgePanelOut(element, side()),
  });
  return (
    <Show when={presence.present()}>
      <aside
        ref={presence.ref}
        class={cx("ui-edge-panel", props.contained && "ui-edge-panel-contained", props.class)}
        data-side={side()}
        aria-label={props.label}
      >
        {props.children}
      </aside>
    </Show>
  );
}

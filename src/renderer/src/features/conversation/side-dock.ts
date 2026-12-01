// Fork (docs/fork/FEATURES.md, "Side panel and shell motion" and "The side panel and the chat move as
// one"): the docked side panel slides in and out, and its content stays mounted while it is closed.
// The chat's width moves with the panel on the same clock, duration and curve, so the chat's edge is
// the panel's edge in every frame (side-panel.css). The state lives on
// `.conversation-panel[data-side-dock]`; `side-panel.css` holds the motion.
import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { type Accessor, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { holdChatColumns } from "./chat-column-hold";
import type { RightPanelMode } from "./conversation-types";
import { isSidePanelMode } from "./stores/panels-store";

export type SideDockState = "closed" | "opening" | "open" | "closing";

export const SIDE_DOCK_IN_MS = MOTION.inSlowMs;
export const SIDE_DOCK_OUT_MS = MOTION.outSlowMs;
const SIDE_DOCK_ANIMATION = "side-dock-";
const SETTLE_SLACK_MS = 120;

export function nextSideDockState(state: SideDockState, open: boolean, animate: boolean): SideDockState {
  if (!animate) return open ? "open" : "closed";
  if (open) return state === "open" || state === "opening" ? state : "opening";
  return state === "closed" || state === "closing" ? state : "closing";
}

export function settledSideDockState(state: SideDockState): SideDockState {
  if (state === "opening") return "open";
  if (state === "closing") return "closed";
  return state;
}

interface BezierPoints {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const LINEAR_POINTS: BezierPoints = { x1: 0, y1: 0, x2: 1, y2: 1 };

function bezierPoints(easing: string): BezierPoints {
  const [x1, y1, x2, y2, ...rest] = /cubic-bezier\(([^)]+)\)/u.exec(easing)?.[1]?.split(",").map(Number) ?? [];
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || rest.length > 0)
    return LINEAR_POINTS;
  return [x1, y1, x2, y2].every(Number.isFinite) ? { x1, y1, x2, y2 } : LINEAR_POINTS;
}

/** `cubic-bezier()` as y(x), and its inverse x(y), both by bisection on the curve parameter. */
export function cubicBezier(easing: string): { at: (x: number) => number; inverse: (y: number) => number } {
  const { x1, y1, x2, y2 } = bezierPoints(easing);
  const point = (t: number, a: number, b: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;
  const solve = (target: number, a: number, b: number) => {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 40; step += 1) {
      const middle = (low + high) / 2;
      if (point(middle, a, b) < target) low = middle;
      else high = middle;
    }
    return (low + high) / 2;
  };
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    at: (x) => point(solve(clamp(x), x1, x2), y1, y2),
    inverse: (y) => point(solve(clamp(y), y1, y2), x1, x2),
  };
}

const enterCurve = cubicBezier(MOTION.easeEnter);
const exitCurve = cubicBezier(MOTION.easeExit);

/** How much of the panel shows (0 to 1) `elapsedMs` into a slide. */
export function sideDockShown(state: "opening" | "closing", elapsedMs: number): number {
  return state === "opening"
    ? enterCurve.at(elapsedMs / SIDE_DOCK_IN_MS)
    : 1 - exitCurve.at(elapsedMs / SIDE_DOCK_OUT_MS);
}

/** Where a slide in `state` starts so that the panel doesn't jump when it reverses mid-way. */
export function sideDockStartMs(state: "opening" | "closing", shown: number): number {
  return state === "opening"
    ? enterCurve.inverse(shown) * SIDE_DOCK_IN_MS
    : exitCurve.inverse(1 - shown) * SIDE_DOCK_OUT_MS;
}

export interface SideDock {
  state: Accessor<SideDockState>;
  /** Pass `animationend` events from the conversation panel; the dock's own animations settle it. */
  onAnimationEnd: (event: AnimationEvent) => void;
}

/**
 * `open` is the docked panel's target; `owner` is the chat it belongs to; `host` the conversation
 * panel. A chat switch snaps the state, so a panel never slides because another chat was selected.
 */
export function createSideDock(
  open: Accessor<boolean>,
  owner: Accessor<string | undefined>,
  host: Accessor<HTMLElement | undefined> = () => undefined,
): SideDock {
  const [state, setState] = createSignal<SideDockState>(untrack(open) ? "open" : "closed");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slideStart = 0;
  /** Fork ("Sidebar and side panel slides keep the chat still"): the chat column held while the panel slides. */
  let releaseColumn: (() => void) | undefined;
  const release = () => {
    releaseColumn?.();
    releaseColumn = undefined;
  };
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const settle = () => {
    clear();
    setState((current) => settledSideDockState(current));
    release();
  };
  createEffect(
    () => ({ open: open(), owner: owner() }),
    (next, previous) => {
      const animate = previous !== undefined && previous.owner === next.owner && !prefersReducedMotion();
      const current = untrack(state);
      const target = nextSideDockState(current, next.open, animate);
      if (target === current) return;
      clear();
      let startMs = 0;
      if ((current === "opening" || current === "closing") && (target === "opening" || target === "closing")) {
        // Reversed mid-slide: start the new slide where the panel is now.
        startMs = sideDockStartMs(target, sideDockShown(current, performance.now() - slideStart));
      }
      if (target === "opening" || target === "closing") {
        // The chat's text column keeps its width with the panel closed for the whole slide: the panel
        // covers the lines as it slides in and uncovers them as it slides out. It re-wraps once: at the end
        // when the panel opens (cross-faded), at the click when it closes. A reversal keeps the width.
        // When this runs, the click's render has laid the chat out already, with or without the panel's
        // room (its end padding): the column's room with the panel closed is the scroll's room plus it.
        const panel = host();
        if (!releaseColumn && panel && !panel.classList.contains("side-panel-maximized")) {
          const style = getComputedStyle(panel);
          const taken = Number.parseFloat(style.paddingInlineEnd || style.paddingRight) || 0;
          const cover = Number.parseFloat(style.getPropertyValue("--side-dock-cover")) || 0;
          // On screen until now: the column with the panel closed (opening) or open (closing).
          const shown = (content: number) => content + taken - (target === "closing" ? cover : 0);
          releaseColumn = holdChatColumns(panel, "side-dock", (content) => content + taken, "wider", shown);
        }
      }
      setState(target);
      if (target !== "opening" && target !== "closing") {
        release();
        return;
      }
      slideStart = performance.now() - startMs;
      // The new keyframes exist once the attribute is set; seek them before the next frame is drawn.
      if (startMs > 0) requestAnimationFrame(() => seekSlide(host(), startMs));
      const total = target === "opening" ? SIDE_DOCK_IN_MS : SIDE_DOCK_OUT_MS;
      timer = setTimeout(settle, total - startMs + SETTLE_SLACK_MS);
    },
  );
  onCleanup(() => {
    clear();
    release();
  });
  return {
    state,
    onAnimationEnd(event) {
      const name = event.animationName;
      const current = untrack(state);
      if (!name.startsWith(SIDE_DOCK_ANIMATION)) return;
      if (
        (current === "opening" && name.startsWith(`${SIDE_DOCK_ANIMATION}in`)) ||
        (current === "closing" && name.startsWith(`${SIDE_DOCK_ANIMATION}out`))
      )
        settle();
    },
  };
}

function seekSlide(host: HTMLElement | undefined, startMs: number): void {
  if (!host || typeof host.getAnimations !== "function" || typeof CSSAnimation === "undefined") return;
  for (const animation of host.getAnimations({ subtree: true })) {
    if (animation instanceof CSSAnimation && animation.animationName.startsWith(SIDE_DOCK_ANIMATION))
      animation.currentTime = startMs;
  }
}

/** Docked panes whose content may stay mounted while the panel is closed. The browser preview list
 *  captures page pictures while it is mounted, so it is only kept for its exit. */
function keepsSidePanelMounted(mode: RightPanelMode): boolean {
  return isSidePanelMode(mode) && mode !== "browser";
}

/**
 * The docked pane to render: the active one while the panel is open, and the last one while it
 * closes or stays closed, for the same chat. `dock` is the dock state, `owner` the chat.
 */
export function shownSidePanelMode(
  previous: { owner: string | undefined; mode: RightPanelMode } | undefined,
  active: RightPanelMode,
  owner: string | undefined,
  dock: SideDockState,
): { owner: string | undefined; mode: RightPanelMode } {
  if (isSidePanelMode(active) || !previous || previous.owner !== owner) return { owner, mode: active };
  if (dock === "closing" && isSidePanelMode(previous.mode)) return previous;
  if (keepsSidePanelMounted(previous.mode)) return previous;
  return { owner, mode: active };
}

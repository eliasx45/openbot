import { type Accessor, createEffect, createSignal, untrack } from "solid-js";
import { prefersReducedMotion } from "../utils";

/**
 * Shared helpers for the planner motion components (REPORT §3b, the Woday catalogue). The rule (§3a): only big
 * surfaces, popovers, toasts, checkboxes and AI states move. Page switches, layout switches and list inserts
 * change in one frame, so nothing here animates layout: every motion is transform, opacity or filter, and a
 * height that changes takes its new value at once.
 */

/** False with "Reduce motion" (then every change is instant) or without the Web Animations API (tests). */
export function plannerMotionAllowed(element?: Element): boolean {
  if (prefersReducedMotion()) return false;
  return element === undefined || typeof element.animate === "function";
}

/** Runs `then` once Solid has put the element in the document (a ref runs before the element is attached). */
export function afterAttach(element: HTMLElement, then: (element: HTMLElement) => void): void {
  queueMicrotask(() => {
    if (element.isConnected) then(element);
  });
}

export interface WaapiMotion {
  /** Plays when the content appears (not on the first render when it starts open). */
  enter?: (element: HTMLElement) => Animation | undefined;
  /** Plays before the content unmounts; without it the content goes at once. */
  exit?: (element: HTMLElement) => Animation | undefined;
}

export interface WaapiPresence {
  /** True while the content should be mounted: open, or playing its exit. */
  present: Accessor<boolean>;
  /** Attach to the element that moves. */
  ref: (element: HTMLElement) => void;
}

/**
 * `<Show>` with a Web Animations enter and exit. Opening again during the exit plays the exit backwards from
 * where it is (no jump); "Reduce motion" mounts and unmounts at once.
 */
export function createWaapiPresence(open: Accessor<boolean>, motion: WaapiMotion): WaapiPresence {
  const initiallyOpen = untrack(open);
  const [present, setPresent] = createSignal(initiallyOpen);
  let element: HTMLElement | undefined;
  let exiting: Animation | undefined;
  let enterOnMount = false;
  let isOpen = initiallyOpen;

  const playEnter = (target: HTMLElement) => {
    if (!isOpen || !plannerMotionAllowed(target)) return;
    motion.enter?.(target);
  };

  createEffect(open, (nowOpen) => {
    isOpen = nowOpen;
    if (nowOpen) {
      if (exiting) {
        const reversing = exiting;
        exiting = undefined;
        if (reversing.playState === "running") {
          reversing.onfinish = () => reversing.cancel();
          reversing.reverse();
          return;
        }
        reversing.cancel();
        return;
      }
      if (!untrack(present)) {
        enterOnMount = true;
        setPresent(true);
      }
      return;
    }
    const target = element;
    const animation = target?.isConnected && plannerMotionAllowed(target) ? motion.exit?.(target) : undefined;
    if (!animation) {
      setPresent(false);
      return;
    }
    exiting = animation;
    animation.finished.then(
      () => {
        if (exiting !== animation || isOpen) return;
        exiting = undefined;
        setPresent(false);
      },
      () => undefined,
    );
  });

  const ref = (next: HTMLElement) => {
    element = next;
    if (!enterOnMount) return;
    enterOnMount = false;
    afterAttach(next, playEnter);
  };

  return { present, ref };
}

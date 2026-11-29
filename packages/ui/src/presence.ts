import type { JSX } from "@solidjs/web";
import { type Accessor, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { MOTION } from "./motion-tokens";
import { prefersReducedMotion } from "./utils";

/**
 * Keep `<Show>`-style content mounted until its exit animation has played.
 *
 * The helper owns `data-presence="open" | "closed"` on the element passed to `ref`.
 * Style the exit on `[data-presence="closed"]` (prefer a CSS transition: it reverses
 * from where it is when the content is shown again mid-exit) and the enter with
 * `@starting-style` or a keyframe animation. Transform and opacity only.
 */
export const PRESENCE_ATTRIBUTE = "data-presence";

export type PresencePhase = "open" | "closed";

export interface PresenceOptions {
  /** Without the Web Animations API (tests), how long the exit is given before unmounting. */
  exitTimeoutMs?: number | undefined;
}

export interface PresenceControl<T> {
  /** True while the content should stay mounted: open, or playing its exit. */
  present: Accessor<boolean>;
  phase: Accessor<PresencePhase>;
  /** The last truthy `when` value, still available while the exit plays. */
  value: Accessor<T | undefined>;
  /** Attach to the element that animates. */
  ref: (element: HTMLElement) => void;
}

const FALLBACK_EXIT_MS = MOTION.outSlowMs + 100;
const TIMEOUT_SLACK_MS = 100;

function timeNumber(value: CSSNumberish | null | undefined): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function finiteAnimations(element: HTMLElement): Animation[] {
  return element.getAnimations().filter((animation) => {
    const end = timeNumber(animation.effect?.getComputedTiming().endTime);
    return Number.isFinite(end);
  });
}

export function createPresence<T>(source: Accessor<T>, options: PresenceOptions = {}): PresenceControl<T> {
  const open = createMemo(() => Boolean(source()));
  const value = createMemo<T | undefined>((previous) => source() || previous);
  const initiallyOpen = untrack(open);
  const [present, setPresent] = createSignal(initiallyOpen);
  const [phase, setPhase] = createSignal<PresencePhase>(initiallyOpen ? "open" : "closed");
  let element: HTMLElement | undefined;
  let mounted = initiallyOpen;
  let isOpen = initiallyOpen;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;

  const stopWaiting = () => {
    run += 1;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };

  const unmount = (id: number) => {
    if (id !== run) return;
    stopWaiting();
    mounted = false;
    element = undefined;
    setPresent(false);
  };

  const exit = () => {
    if (!mounted) return;
    const id = run;
    const target = element;
    if (!target?.isConnected || prefersReducedMotion()) {
      unmount(id);
      return;
    }
    target.setAttribute(PRESENCE_ATTRIBUTE, "closed");
    if (typeof target.getAnimations !== "function" || typeof requestAnimationFrame !== "function") {
      timer = setTimeout(() => unmount(id), options.exitTimeoutMs ?? FALLBACK_EXIT_MS);
      return;
    }
    // Fork (perf F9): read the exit in the next frame, not in this task. `getAnimations()` forces a style
    // recalc, so many exits in one task forced one each (1.4 s in a search-dialog trace); in the frame, the
    // first read does the one recalc that the frame needs anyway. The timer unmounts it when no frame comes
    // (a hidden window).
    timer = setTimeout(() => unmount(id), FALLBACK_EXIT_MS);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (id !== run) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      waitForExit(id, target);
    });
  };

  const waitForExit = (id: number, target: HTMLElement) => {
    if (!target.isConnected) {
      unmount(id);
      return;
    }
    const animations = finiteAnimations(target);
    if (animations.length === 0) {
      unmount(id);
      return;
    }
    const remaining = Math.max(
      ...animations.map((animation) => {
        const end = timeNumber(animation.effect?.getComputedTiming().endTime);
        return end - timeNumber(animation.currentTime);
      }),
    );
    timer = setTimeout(() => unmount(id), Math.max(0, remaining) + TIMEOUT_SLACK_MS);
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => unmount(id));
  };

  createEffect(open, (nowOpen) => {
    isOpen = nowOpen;
    setPhase(nowOpen ? "open" : "closed");
    if (nowOpen) {
      element?.setAttribute(PRESENCE_ATTRIBUTE, "open");
      mounted = true;
      setPresent(true);
    } else {
      exit();
    }
    return stopWaiting;
  });

  const ref = (next: HTMLElement) => {
    element = next;
    next.setAttribute(PRESENCE_ATTRIBUTE, isOpen ? "open" : "closed");
  };

  return { present, phase, value, ref };
}

export interface PresenceProps<T> extends PresenceOptions {
  when: T;
  /** One root element (it gets the ref), or a render function that attaches `presence.ref` itself. */
  children: JSX.Element | ((presence: PresenceControl<T>) => JSX.Element);
}

function firstElement(content: unknown): HTMLElement | undefined {
  if (content instanceof HTMLElement) return content;
  if (Array.isArray(content)) {
    for (const item of content) {
      const found = firstElement(item);
      if (found) return found;
    }
  }
  return undefined;
}

/** `<Show>` that plays the exit before unmounting. */
export function Presence<T>(props: PresenceProps<T>): JSX.Element {
  const presence = createPresence(() => props.when, { exitTimeoutMs: untrack(() => props.exitTimeoutMs) });
  const content = createMemo(() => {
    if (!presence.present()) return undefined;
    return untrack(() => {
      const children = props.children;
      if (typeof children === "function" && children.length > 0) return children(presence);
      const element = firstElement(children);
      if (element) presence.ref(element);
      return children;
    });
  });
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: Solid inserts an accessor as reactive content, as <Show> returns one.
  return content as unknown as JSX.Element;
}

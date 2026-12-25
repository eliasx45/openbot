import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createSignal, onCleanup, onSettled } from "solid-js";

// Fork (docs/fork/FEATURES.md #201): observe box height via ResizeObserver only (no subtree
// MutationObserver forcing getBoundingClientRect() layout reflows on every DOM/style/text edit),
// and deduplicate unchanged heights.
export function observeContentHeight(element: HTMLElement, measure: (height: number) => void): () => void {
  let lastHeight: number | undefined;
  const sizes = new ResizeObserver((entries) => {
    if (!element.isConnected) return;
    const entry = entries.at(-1);
    if (!entry) return;
    const height = observedHeight(entry);
    if (lastHeight !== undefined && height === lastHeight) return;
    lastHeight = height;
    measure(height);
  });
  sizes.observe(element);
  return () => {
    sizes.disconnect();
  };
}

export interface SmoothHeightResizeOptions {
  container: () => HTMLElement | undefined;
  content: () => HTMLElement | undefined;
  enabled?: () => boolean;
  skip?: () => boolean;
  holdMeasuredHeight?: boolean;
  snapBelow?: number;
  snapAbove?: number;
}

const UNCHANGED_HEIGHT = 0.5;
const FALLBACK_DURATION_MS = 240;
const FALLBACK_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";

type HeightListener = (height: number) => void;

const listeners = new Map<Element, HeightListener>();
let sharedObserver: ResizeObserver | undefined;
let motionTokens: { duration: number; easing: string } | undefined;

function notifyHeights(entries: ResizeObserverEntry[]): void {
  const heights: [HeightListener, number][] = [];
  for (const entry of entries) {
    const listener = listeners.get(entry.target);
    if (listener) heights.push([listener, observedHeight(entry)]);
  }
  for (const [listener, height] of heights) listener(height);
}

function observeHeight(element: Element, listener: HeightListener): () => void {
  // Fork (perf F5, leak): the observer's callback is a module function. Written inline, it shared this
  // call's closure scope with the cleanup below, so the one shared observer kept the first caller's
  // element and listener, and through them a whole chat that was left long ago.
  sharedObserver ??= new ResizeObserver(notifyHeights);
  listeners.set(element, listener);
  sharedObserver.observe(element, { box: "border-box" });
  return () => {
    if (listeners.get(element) !== listener) return;
    listeners.delete(element);
    sharedObserver?.unobserve(element);
  };
}

function observedHeight(entry: ResizeObserverEntry): number {
  return entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
}

function smoothHeightMotion(): { duration: number; easing: string } {
  if (motionTokens) return motionTokens;
  const style = getComputedStyle(document.documentElement);
  motionTokens = {
    duration: cssDuration(style.getPropertyValue("--openbot-duration-overlay").trim()),
    easing: style.getPropertyValue("--openbot-ease-out").trim() || FALLBACK_EASING,
  };
  return motionTokens;
}

function cssDuration(value: string): number {
  if (value.endsWith("ms")) return Number.parseFloat(value) || FALLBACK_DURATION_MS;
  if (value.endsWith("s")) return (Number.parseFloat(value) || FALLBACK_DURATION_MS / 1_000) * 1_000;
  return FALLBACK_DURATION_MS;
}

export function smoothHeightStep(input: {
  previous: number | undefined;
  next: number;
  animatedFrom: number | undefined;
  snapBelow: number;
  snapAbove: number;
}): "none" | "snap" | "animate" {
  const { previous, next, animatedFrom, snapBelow, snapAbove } = input;
  if (previous === undefined || Math.abs(next - previous) < UNCHANGED_HEIGHT) return "none";
  const distance = Math.abs(next - (animatedFrom ?? previous));
  if (distance > snapAbove) return "snap";
  if (animatedFrom === undefined && distance < snapBelow) return "snap";
  return "animate";
}

export function createSmoothHeightResize(options: SmoothHeightResizeOptions): void {
  let animation: Animation | undefined;
  let animatedRange: { from: number; to: number } | undefined;
  let previousHeight: number | undefined;
  const [mounted, setMounted] = createSignal(false);

  const finishAnimation = (current?: Animation) => {
    if (current && animation !== current) return;
    animation = undefined;
    animatedRange = undefined;
    options.container()?.removeAttribute("data-resizing");
  };

  const cancelAnimation = () => {
    animation?.cancel();
    finishAnimation();
  };

  const animatedHeight = (): number | undefined => {
    if (!animation || !animatedRange) return undefined;
    const progress = animation.effect?.getComputedTiming().progress;
    if (progress === null || progress === undefined) return animatedRange.to;
    return animatedRange.from + (animatedRange.to - animatedRange.from) * progress;
  };

  const resized = (nextHeight: number) => {
    const previous = previousHeight;
    previousHeight = nextHeight;
    const container = options.container();
    if (!container) return;
    if (prefersReducedMotion() || options.skip?.()) {
      if (options.holdMeasuredHeight) container.style.removeProperty("height");
      cancelAnimation();
      return;
    }
    if (options.holdMeasuredHeight) container.style.height = `${nextHeight}px`;
    if (previous === undefined) return;
    const animatedFrom = animatedHeight();
    const step = smoothHeightStep({
      previous,
      next: nextHeight,
      animatedFrom,
      snapBelow: options.snapBelow ?? UNCHANGED_HEIGHT,
      snapAbove: options.snapAbove ?? Number.POSITIVE_INFINITY,
    });
    if (step === "none") return;
    if (step === "snap") {
      cancelAnimation();
      return;
    }
    const from = animatedFrom ?? previous;
    const { duration, easing } = smoothHeightMotion();
    animation?.cancel();
    if (!animation) container.setAttribute("data-resizing", "true");
    const current = container.animate([{ height: `${from}px` }, { height: `${nextHeight}px` }], { duration, easing });
    animation = current;
    animatedRange = { from, to: nextHeight };
    void current.finished.then(() => finishAnimation(current)).catch(() => undefined);
  };

  onSettled(() => {
    setMounted(true);
  });

  createEffect(
    () => mounted() && options.enabled?.() !== false,
    (observing) => {
      const content = observing ? options.content() : undefined;
      if (!content) return;
      const stop = observeHeight(content, resized);
      return () => {
        stop();
        if (options.holdMeasuredHeight) options.container()?.style.removeProperty("height");
        cancelAnimation();
        previousHeight = undefined;
      };
    },
  );

  onCleanup(cancelAnimation);
}

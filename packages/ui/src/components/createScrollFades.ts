import { createStore } from "solid-js";
import { cancelFrameBatch, type FrameBatchJob, queueFrameBatch } from "../frame-batch";

const EDGE_EPSILON = 2;

const resizeListeners = new WeakMap<Element, Set<() => void>>();
let sharedResizeObserver: ResizeObserver | undefined;

function notifyResizes(entries: ResizeObserverEntry[]): void {
  for (const entry of entries) {
    const callbacks = resizeListeners.get(entry.target);
    if (!callbacks) continue;
    for (const callback of callbacks) callback();
  }
}

function observeResize(target: Element, callback: () => void): void {
  if (typeof ResizeObserver === "undefined") return;
  sharedResizeObserver ??= new ResizeObserver(notifyResizes);
  let callbacks = resizeListeners.get(target);
  if (!callbacks) {
    callbacks = new Set();
    resizeListeners.set(target, callbacks);
    sharedResizeObserver.observe(target);
  }
  callbacks.add(callback);
}

function unobserveResize(target: Element, callback: () => void): void {
  const callbacks = resizeListeners.get(target);
  if (!callbacks) return;
  callbacks.delete(callback);
  if (callbacks.size === 0) {
    resizeListeners.delete(target);
    sharedResizeObserver?.unobserve(target);
  }
}

export function createScrollFades(options: { stuck?: string } = {}) {
  const [fades, setFades] = createStore({ bottom: false, stuckHeight: 0, top: false });
  let element: Element | undefined;
  let observedElement: Element | undefined;
  const watchedElements = new Set<Element>();
  let lastTop = false;
  let lastBottom = false;
  let lastStuckHeight = 0;

  function measureStuck(scroller: Element, selector: string): number {
    const top = scroller.getBoundingClientRect().top;
    const inset = scroller.clientTop + Number.parseFloat(getComputedStyle(scroller).paddingTop);
    let bottom = 0;
    for (const item of scroller.querySelectorAll<HTMLElement>(selector)) {
      if (item.closest("[inert]")) continue;
      const rect = item.getBoundingClientRect();
      if (rect.bottom > top && rect.top - top <= inset + Number.parseFloat(getComputedStyle(item).top) + 1) {
        bottom = Math.max(bottom, rect.bottom - top);
      }
    }
    return bottom;
  }

  const job: FrameBatchJob = {
    read() {
      if (!element) return undefined;
      const { scrollHeight, scrollTop, clientHeight } = element;
      const remaining = scrollHeight - scrollTop - clientHeight;
      const top = scrollTop > EDGE_EPSILON;
      const bottom = remaining > EDGE_EPSILON;
      const stuckHeight = top && options.stuck ? measureStuck(element, options.stuck) : 0;
      if (top === lastTop && bottom === lastBottom && stuckHeight === lastStuckHeight) return undefined;
      return () => {
        lastTop = top;
        lastBottom = bottom;
        lastStuckHeight = stuckHeight;
        setFades((state) => {
          state.top = top;
          state.bottom = bottom;
          state.stuckHeight = stuckHeight;
        });
      };
    },
  };

  function remeasure(): void {
    if (!element) return;
    queueFrameBatch(job);
  }

  /**
   * Fork (sw2x layout-tabs): coalesces scroll/resize fade measurements into the shared 2-phase
   * frame batch instead of forcing a synchronous layout inside ResizeObserver or mid-switch effects.
   */
  function measure(): void {
    remeasure();
  }

  function adopt(next: Element): void {
    element = next;
  }

  function bind(next: Element): void {
    adopt(next);
    if (observedElement && observedElement !== next) unobserveResize(observedElement, remeasure);
    observedElement = next;
    observeResize(next, remeasure);
    remeasure();
  }

  function watch(content: Element): void {
    if (watchedElements.has(content)) return;
    watchedElements.add(content);
    observeResize(content, remeasure);
  }

  function classes(): Record<string, boolean> {
    return { "scroll-fade-top": fades.top, "scroll-fade-bottom": fades.bottom };
  }

  function stop(): void {
    if (observedElement) {
      unobserveResize(observedElement, remeasure);
      observedElement = undefined;
    }
    for (const content of watchedElements) unobserveResize(content, remeasure);
    watchedElements.clear();
    cancelFrameBatch(job);
  }

  function stuckHeight(): number {
    return fades.stuckHeight;
  }

  return { adopt, bind, classes, measure, remeasure, stop, stuckHeight, watch };
}

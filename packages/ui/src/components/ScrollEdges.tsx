import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, IconButton } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createStore, onCleanup, onSettled, Show, untrack } from "solid-js";
import { useText } from "../text";
import { cx } from "../utils";

export type ScrollEdgesAxis = "x" | "y";

type ScrollEdgesState = {
  start: boolean;
  end: boolean;
  rtl: boolean;
  short: boolean;
  scrolls: boolean;
  middle: number | null;
};

const EDGE_EPSILON = 1;

const SHORT_AREA = 56;

const ARROW_HALF = 22;

const STEP = 0.8;

export function ScrollEdges(props: {
  axis: ScrollEdgesAxis;
  label?: string;
  dir?: "ltr" | "rtl";
  class?: string;
  viewClass?: string;
  children: JSX.Element;
}) {
  const { t } = useText();
  const horizontal = untrack(() => props.axis) === "x";
  let view: HTMLElement | undefined;
  const [state, setState] = createStore<ScrollEdgesState>({
    start: false,
    end: false,
    rtl: false,
    short: false,
    scrolls: false,
    middle: null,
  });

  // Fork (perf F3): the direction and the overflow of the other axis are read once, not on every resize.
  let styleRead: { rtl: boolean; crossScrollable: boolean } | undefined;
  /** Reads only; returns the write, so that a batch reads every block before it writes any (`queueEdges`). */
  const readEdges = (element: HTMLElement): (() => void) => {
    const offset = Math.abs(horizontal ? element.scrollLeft : element.scrollTop);
    const range = horizontal ? element.scrollWidth - element.clientWidth : element.scrollHeight - element.clientHeight;
    if (!styleRead) {
      const style = getComputedStyle(element);
      const crossOverflow = horizontal ? style.overflowY : style.overflowX;
      styleRead = {
        rtl: horizontal && style.direction === "rtl",
        crossScrollable: crossOverflow === "auto" || crossOverflow === "scroll",
      };
    }
    const { rtl, crossScrollable } = styleRead;
    const short = (horizontal ? element.clientHeight : element.clientWidth) < SHORT_AREA;
    const crossRange = horizontal
      ? element.scrollHeight - element.clientHeight
      : element.scrollWidth - element.clientWidth;
    const crossScrolls = crossScrollable && crossRange > EDGE_EPSILON;
    return () =>
      setState((draft) => {
        draft.start = offset > EDGE_EPSILON;
        draft.end = offset < range - EDGE_EPSILON;
        draft.rtl = rtl;
        draft.short = short;
        draft.scrolls = range > EDGE_EPSILON || crossScrolls;
      });
  };

  let hovered = false;
  let focused = false;
  let clips: HTMLElement[] | undefined;
  let frame = 0;
  const measureMiddle = () => {
    frame = 0;
    const element = view;
    if (!element || !clips) return;
    const middle = visibleMiddle(element, clips);
    setState((draft) => {
      draft.middle = middle;
    });
  };
  const scheduleMiddle = () => {
    if (!frame && clips) frame = requestAnimationFrame(measureMiddle);
  };
  const follow = () => {
    const element = view;
    if (!horizontal || !element) return;
    if (hovered || focused) {
      if (clips) return;
      clips = clippingAncestors(element);
      document.addEventListener("scroll", scheduleMiddle, { capture: true, passive: true });
      measureMiddle();
      return;
    }
    if (!clips) return;
    document.removeEventListener("scroll", scheduleMiddle, { capture: true });
    cancelAnimationFrame(frame);
    frame = 0;
    clips = undefined;
  };
  const setHovered = (value: boolean) => {
    hovered = value;
    follow();
  };
  const setFocused = (value: boolean) => {
    focused = value;
    follow();
  };
  onCleanup(() => {
    hovered = false;
    setFocused(false);
  });

  onSettled(() => {
    const element = view;
    if (!element) return;
    const edges: EdgesJob = {
      read: () => readEdges(element),
      visible: true,
      dirty: true,
      after: scheduleMiddle,
    };
    const measure = () => queueEdges(edges);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener("scroll", measure, { passive: true });
    const stopWatching = watchVisibility(element, edges);
    return () => {
      observer.disconnect();
      stopWatching();
      edges.visible = false;
      pendingEdges.delete(edges);
      element.removeEventListener("scroll", measure);
    };
  });

  const step = (direction: 1 | -1) => {
    const element = view;
    if (!element) return;
    const distance = direction * STEP * (horizontal ? element.clientWidth : element.clientHeight);
    element.scrollBy(
      horizontal
        ? { left: (state.rtl ? -1 : 1) * distance, behavior: "smooth" }
        : { top: distance, behavior: "smooth" },
    );
  };

  const arrow = (direction: 1 | -1) => {
    const left = (direction === -1) !== state.rtl;
    if (!horizontal) return direction === -1 ? "up" : "down";
    return left ? "left" : "right";
  };

  const edge = (direction: 1 | -1) => (
    <div
      class="scroll-edges-edge"
      data-edge={direction === -1 ? "start" : "end"}
      data-visible={(direction === -1 ? state.start : state.end) ? "" : undefined}
    >
      <IconButton
        class="scroll-edges-arrow"
        variant="secondary"
        size={state.short ? "icon-xs" : "icon-sm"}
        label={
          {
            up: t("common.scrollUp"),
            down: t("common.scrollDown"),
            left: t("common.scrollLeft"),
            right: t("common.scrollRight"),
          }[arrow(direction)]
        }
        tabindex="-1"
        onClick={() => step(direction)}
      >
        <Show when={arrow(direction) === "up"}>
          <ChevronUp />
        </Show>
        <Show when={arrow(direction) === "down"}>
          <ChevronDown />
        </Show>
        <Show when={arrow(direction) === "left"}>
          <ChevronLeft />
        </Show>
        <Show when={arrow(direction) === "right"}>
          <ChevronRight />
        </Show>
      </IconButton>
    </div>
  );

  return (
    <div
      class={cx("scroll-edges", props.class)}
      data-axis={props.axis}
      data-start-visible={state.start ? "" : undefined}
      data-end-visible={state.end ? "" : undefined}
      dir={props.dir}
      style={state.middle === null ? undefined : { "--scroll-edges-middle": `${state.middle}px` }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusIn={() => setFocused(true)}
      onFocusOut={(event) =>
        setFocused(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      }
    >
      <section
        class={cx("scroll-edges-view", props.viewClass)}
        aria-label={props.label}
        tabindex={state.scrolls ? 0 : undefined}
        ref={(element) => (view = element)}
      >
        {props.children}
      </section>
      {edge(-1)}
      {edge(1)}
    </div>
  );
}

function clippingAncestors(element: HTMLElement): HTMLElement[] {
  const clips: HTMLElement[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY !== "visible") clips.push(parent);
  }
  return clips;
}

function visibleMiddle(element: HTMLElement, clips: HTMLElement[]): number {
  const box = element.getBoundingClientRect();
  if (box.height <= ARROW_HALF * 2) return box.height / 2;
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, window.innerHeight);
  for (const clip of clips) {
    const rect = clip.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  const middle = bottom > top ? (top + bottom) / 2 - box.top : box.height / 2;
  return Math.min(Math.max(middle, ARROW_HALF), box.height - ARROW_HALF);
}

/**
 * Fork (perf F3): one batch per frame for every scroll-edges block (code, tables, formulas: a long chat has
 * hundreds). Each one used to read layout in its own resize callback and write its state right away, so
 * the next one's read forced another layout of the whole chat. The batch reads all, then writes all. A
 * block far out of view is not measured until it comes near (`watchVisibility`).
 */
interface EdgesJob {
  read: () => () => void;
  visible: boolean;
  dirty: boolean;
  after: () => void;
}

const pendingEdges = new Set<EdgesJob>();
let edgesFrame = 0;

function queueEdges(job: EdgesJob): void {
  job.dirty = true;
  if (!job.visible) return;
  pendingEdges.add(job);
  if (!edgesFrame) edgesFrame = requestAnimationFrame(runEdges);
}

function runEdges(): void {
  edgesFrame = 0;
  const jobs = [...pendingEdges];
  pendingEdges.clear();
  const writes = jobs.map((job) => {
    job.dirty = false;
    return job.read();
  });
  for (const write of writes) write();
  for (const job of jobs) job.after();
}

const NEAR_MARGIN = "400px";
let nearObserver: IntersectionObserver | undefined;
const watched = new WeakMap<Element, EdgesJob>();

function watchVisibility(element: HTMLElement, job: EdgesJob): () => void {
  if (typeof IntersectionObserver === "undefined") return () => undefined;
  // `scrollMargin` also widens the chat scroller's clip, so a block comes "near" before it scrolls into view.
  const init: IntersectionObserverInit & { scrollMargin?: string } = {
    rootMargin: NEAR_MARGIN,
    scrollMargin: NEAR_MARGIN,
  };
  nearObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const watchedJob = watched.get(entry.target);
      if (!watchedJob) continue;
      watchedJob.visible = entry.isIntersecting;
      if (watchedJob.visible && watchedJob.dirty) queueEdges(watchedJob);
    }
  }, init);
  watched.set(element, job);
  nearObserver.observe(element);
  return () => {
    watched.delete(element);
    nearObserver?.unobserve(element);
  };
}

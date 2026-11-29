import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, Show, untrack } from "solid-js";
import { ChevronDown } from "../icons";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { afterAttach, plannerMotionAllowed } from "./motion";

/** The elements after the group in its list: they move together when the group's rows come or go. */
function followers(section: HTMLElement): HTMLElement[] {
  const after: HTMLElement[] = [];
  for (let next = section.nextElementSibling; next; next = next.nextElementSibling)
    if (next instanceof HTMLElement) after.push(next);
  return after;
}

/** The groups below slide by `from` px back to their place in 133 ms, ease-in-out, all together (no stagger). */
export function slideFollowers(section: HTMLElement, from: number): Animation[] {
  return followers(section).map((element) =>
    element.animate([{ transform: `translateY(${from}px)` }, { transform: "translateY(0px)" }], {
      duration: PLANNER_MOTION.collapseMs,
      easing: PLANNER_MOTION.easeCollapse,
      composite: "add",
    }),
  );
}

export interface GroupCollapseProps {
  open: boolean;
  onToggle: () => void;
  title: JSX.Element;
  count?: JSX.Element;
  class?: string;
  children: JSX.Element;
}

/**
 * A list group whose header opens and closes its rows (REPORT §3b #7). The rows' height comes and goes at once
 * (one layout change, no height tween); the groups below slide over that distance in 133 ms (8 frames,
 * ease-in-out, fitted to Woday's 18, 47, 62, 27, 17, 3, 2 px steps) while the rows fade in 67 ms. Closing rows
 * leave the layout and fade where they were, under the groups that slide up. With "Reduce motion" it is instant.
 */
export function GroupCollapse(props: GroupCollapseProps): JSX.Element {
  let section: HTMLElement | undefined;
  let rows: HTMLDivElement | undefined;
  let fading: Animation | undefined;
  let openOnMount = false;
  const [rowsShown, setRowsShown] = createSignal(untrack(() => props.open));

  const reveal = (element: HTMLElement) => {
    if (!section || !plannerMotionAllowed(element)) return;
    slideFollowers(section, -element.offsetHeight);
    element.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: PLANNER_MOTION.collapseFadeMs,
      easing: MOTION.easeEnter,
    });
  };

  createEffect(
    () => props.open,
    (open) => {
      const shown = rows?.isConnected ? rows : undefined;
      if (open) {
        if (shown && fading) {
          // Opened again while the rows fade: they take their place back and the groups below slide down again.
          fading.cancel();
          fading = undefined;
          delete shown.dataset.leaving;
          shown.style.top = "";
          reveal(shown);
          return;
        }
        openOnMount = true;
        setRowsShown(true);
        return;
      }
      if (!shown || !section || !plannerMotionAllowed(shown)) {
        setRowsShown(false);
        return;
      }
      const height = shown.offsetHeight;
      shown.style.top = `${shown.offsetTop}px`;
      shown.dataset.leaving = "";
      slideFollowers(section, height);
      const animation = shown.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: PLANNER_MOTION.collapseFadeMs,
        easing: MOTION.easeEnter,
        fill: "forwards",
      });
      fading = animation;
      animation.finished.then(
        () => {
          if (fading !== animation) return;
          fading = undefined;
          setRowsShown(false);
        },
        () => undefined,
      );
    },
    { defer: true },
  );

  const attachRows = (element: HTMLDivElement) => {
    rows = element;
    if (!openOnMount) return;
    openOnMount = false;
    afterAttach(element, reveal);
  };

  return (
    <section ref={section} class={cx("ui-collapse-group", props.class)} data-open={props.open ? "" : undefined}>
      <button
        type="button"
        class="ui-collapse-group-header"
        aria-expanded={props.open ? "true" : "false"}
        onClick={() => props.onToggle()}
      >
        <ChevronDown class="ui-collapse-group-chevron" aria-hidden="true" />
        <span class="ui-collapse-group-title">{props.title}</span>
        <Show when={props.count !== undefined}>
          <span class="ui-collapse-group-count">{props.count}</span>
        </Show>
      </button>
      <Show when={rowsShown()}>
        <div ref={attachRows} class="ui-collapse-group-rows" inert={props.open ? undefined : true}>
          {props.children}
        </div>
      </Show>
    </section>
  );
}

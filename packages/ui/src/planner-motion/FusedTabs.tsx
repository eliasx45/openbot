import type { JSX } from "@solidjs/web";
import { createEffect, For, onSettled } from "solid-js";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { plannerMotionAllowed } from "./motion";

export interface FusedTab {
  id: string;
  label: string;
  icon?: JSX.Element;
}

export interface FusedTabsProps {
  tabs: readonly FusedTab[];
  value: string;
  onChange: (id: string) => void;
  /** The tab list's accessible name. */
  label: string;
  /** The field or card the active tab is fused to. */
  children?: JSX.Element;
  class?: string;
}

interface IndicatorPlace {
  x: number;
  width: number;
}

/**
 * Tabs whose active pill is fused to the field below it, like a folder tab (inverted corner fillets join them).
 * The pill slides to a new tab in 83 ms (5 frames) with the enter ease, the same time for a neighbour or for a
 * tab six places away (REPORT §3b #2). No blur. The labels change colour at once. Arrow keys, Home and End move
 * between tabs. With "Reduce motion" the pill jumps.
 */
export function FusedTabs(props: FusedTabsProps): JSX.Element {
  let row: HTMLDivElement | undefined;
  let indicator: HTMLSpanElement | undefined;
  let shown: IndicatorPlace | undefined;
  let sliding: Animation | undefined;

  const placeOf = (id: string): IndicatorPlace | undefined => {
    const tab = row?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`);
    return tab ? { x: tab.offsetLeft, width: tab.offsetWidth } : undefined;
  };

  const place = (id: string, animate: boolean) => {
    const target = placeOf(id);
    if (!indicator || !target) return;
    const from = (sliding?.playState === "running" ? currentPlace(indicator) : undefined) ?? shown;
    sliding?.cancel();
    sliding = undefined;
    indicator.style.transform = `translateX(${target.x}px)`;
    indicator.style.width = `${target.width}px`;
    indicator.dataset.ready = "";
    shown = target;
    if (!animate || !from || (from.x === target.x && from.width === target.width)) return;
    if (!plannerMotionAllowed(indicator)) return;
    sliding = indicator.animate(
      [
        { transform: `translateX(${from.x}px)`, width: `${from.width}px` },
        { transform: `translateX(${target.x}px)`, width: `${target.width}px` },
      ],
      { duration: PLANNER_MOTION.tabIndicatorMs, easing: MOTION.easeEnter },
    );
  };

  createEffect(
    () => props.value,
    (value) => place(value, true),
    { defer: true },
  );

  onSettled(() => {
    place(props.value, false);
    if (!row || typeof ResizeObserver !== "function") return;
    // Fonts and labels that load late: follow the tab without moving.
    const observer = new ResizeObserver(() => place(props.value, false));
    observer.observe(row);
    return () => observer.disconnect();
  });

  const move = (event: KeyboardEvent, index: number) => {
    const count = props.tabs.length;
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % count
        : event.key === "ArrowLeft"
          ? (index - 1 + count) % count
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const tab = props.tabs[next];
    if (!tab) return;
    props.onChange(tab.id);
    row?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tab.id)}"]`)?.focus();
  };

  return (
    <div class={cx("ui-fused-tabs", props.class)}>
      <div ref={row} class="ui-fused-tabs-row" role="tablist" aria-label={props.label}>
        <span ref={indicator} class="ui-fused-tabs-indicator" aria-hidden="true" />
        <For each={props.tabs}>
          {(tab, index) => (
            <button
              type="button"
              role="tab"
              class="ui-fused-tabs-tab"
              data-tab-id={tab.id}
              aria-selected={props.value === tab.id ? "true" : "false"}
              tabindex={props.value === tab.id ? 0 : -1}
              onClick={() => props.onChange(tab.id)}
              onKeyDown={(event) => move(event, index())}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          )}
        </For>
      </div>
      <div class="ui-fused-tabs-body">{props.children}</div>
    </div>
  );
}

/** Where the sliding pill is drawn now, so a click mid-slide goes on from there. */
function currentPlace(indicator: HTMLElement): IndicatorPlace | undefined {
  if (typeof DOMMatrixReadOnly !== "function") return undefined;
  const style = getComputedStyle(indicator);
  const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
  return { x: matrix.m41, width: Number.parseFloat(style.width) || indicator.offsetWidth };
}

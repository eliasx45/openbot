import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, untrack } from "solid-js";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { afterAttach, plannerMotionAllowed } from "./motion";

export type CrossBlurVariant = "blur" | "fade";

interface Layer {
  id: number;
  value: string;
  leaving: boolean;
  enter: boolean;
}

/** The new content: opacity 0 → 1, blur 6 → 0 px and y 12 → 0 over 180 ms (REPORT §3b #3). */
export function crossBlurIn(element: HTMLElement): Animation {
  return element.animate(
    [
      {
        opacity: 0,
        filter: `blur(${PLANNER_MOTION.crossBlurPx}px)`,
        transform: `translateY(${PLANNER_MOTION.crossBlurRisePx}px)`,
      },
      { opacity: 1, filter: "blur(0px)", transform: "none" },
    ],
    { duration: PLANNER_MOTION.crossBlurMs, easing: PLANNER_MOTION.easeCrossBlur },
  );
}

/** The old content fades and blurs out where it is. */
export function crossBlurOut(element: HTMLElement): Animation {
  return element.animate(
    [
      { opacity: 1, filter: "blur(0px)" },
      { opacity: 0, filter: `blur(${PLANNER_MOTION.crossBlurPx}px)` },
    ],
    { duration: PLANNER_MOTION.crossBlurOutMs, easing: MOTION.easeEnter, fill: "forwards" },
  );
}

/** The side pane's item swap: a plain cross-fade in 100 ms (REPORT §3b #6). */
function fadeSwap(element: HTMLElement, entering: boolean): Animation {
  return element.animate([{ opacity: entering ? 0 : 1 }, { opacity: entering ? 1 : 0 }], {
    duration: PLANNER_MOTION.paneSwapMs,
    easing: MOTION.easeEnter,
    fill: entering ? "none" : "forwards",
  });
}

export interface CrossBlurProps {
  /** The content's key: a new value swaps the content. */
  value: string;
  /** Renders the content for a value (the old value is rendered while it leaves). */
  children: (value: string) => JSX.Element;
  /** "blur" (tab content) or "fade" (the side pane's item swap). */
  variant?: CrossBlurVariant;
  class?: string;
}

/**
 * Swaps its content with a cross-blur: the old content leaves out of the layout (so the height snaps to the new
 * content at once) and fades and blurs out, while the new one fades in, sharpens and rises into place. The first
 * render does not move. With "Reduce motion" the swap is instant.
 */
export function CrossBlur(props: CrossBlurProps): JSX.Element {
  let nextId = 0;
  const [layers, setLayers] = createSignal<Layer[]>([
    { id: nextId++, value: untrack(() => props.value), leaving: false, enter: false },
  ]);

  createEffect(
    () => props.value,
    (value) => {
      const current = untrack(layers);
      if (current.at(-1)?.value === value && !current.at(-1)?.leaving) return;
      const fresh: Layer = { id: nextId++, value, leaving: false, enter: plannerMotionAllowed() };
      if (!plannerMotionAllowed()) {
        setLayers([fresh]);
        return;
      }
      // At most one old layer at a time: fast switching never stacks a pile of ghosts.
      const leaving = current.filter((layer) => !layer.leaving).map((layer) => ({ ...layer, leaving: true }));
      setLayers([...leaving.slice(-1), fresh]);
    },
    { defer: true },
  );

  const remove = (id: number) => setLayers((all) => all.filter((layer) => layer.id !== id));

  return (
    <div class={cx("ui-cross-blur", props.class)}>
      <For each={layers()} keyed={(layer) => layer.id}>
        {(layer) => {
          const fade = () => props.variant === "fade";
          const attach = (element: HTMLElement) => {
            if (!layer().enter) return;
            afterAttach(element, (target) => {
              if (!layer().leaving && plannerMotionAllowed(target))
                if (fade()) fadeSwap(target, true);
                else crossBlurIn(target);
            });
          };
          let element: HTMLElement | undefined;
          createEffect(
            () => layer().leaving,
            (leaving) => {
              if (!leaving) return;
              const target = element;
              const id = layer().id;
              if (!target || !plannerMotionAllowed(target)) {
                remove(id);
                return;
              }
              for (const running of target.getAnimations()) running.cancel();
              const animation = fade() ? fadeSwap(target, false) : crossBlurOut(target);
              animation.finished.then(
                () => remove(id),
                () => remove(id),
              );
            },
          );
          return (
            <div
              ref={[attach, (next: HTMLDivElement) => (element = next)]}
              class="ui-cross-blur-layer"
              data-leaving={layer().leaving ? "" : undefined}
              aria-hidden={layer().leaving ? "true" : undefined}
              inert={layer().leaving ? true : undefined}
            >
              {untrack(() => props.children(layer().value))}
            </div>
          );
        }}
      </For>
    </div>
  );
}

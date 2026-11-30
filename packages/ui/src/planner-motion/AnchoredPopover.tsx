import * as PopoverPrimitive from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { MOTION, PLANNER_MOTION } from "../motion-tokens";
import { cx } from "../utils";
import { plannerMotionAllowed } from "./motion";

type Placement = "top" | "bottom" | "left" | "right" | `${"top" | "bottom" | "left" | "right"}-${"start" | "end"}`;

interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnchoredPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The element the popover points at (a pill, a button). */
  anchor?: HTMLElement | undefined;
  /** Or a rectangle, such as the caret for `/`, `@` and `#` pickers (width 0). */
  getAnchorRect?: (() => AnchorRect | undefined) | undefined;
  placement?: Placement | undefined;
  /** "large" is the correction card: it grows from 0.1 in 10 frames instead of 0.5 in 6. */
  size?: "normal" | "large" | undefined;
  /** Show the tail that points at the anchor (default on). */
  tail?: boolean | undefined;
  /** Keep the focus where it is (a caret picker types on in its editor). */
  keepFocus?: boolean | undefined;
  gutter?: number | undefined;
  label: string;
  class?: string | undefined;
  children: JSX.Element;
}

/** The tip the popover grows from, in its own coordinates: the anchor's centre on the edge that faces it. */
export function tipOrigin(content: DOMRect, anchor: AnchorRect): { x: number; y: number; flipped: boolean } {
  const anchorCentre = anchor.x + anchor.width / 2;
  const x = Math.min(Math.max(anchorCentre - content.left, 0), content.width);
  const below = content.top >= anchor.y + anchor.height / 2;
  return below
    ? { x, y: anchor.y + anchor.height - content.top, flipped: false }
    : { x, y: anchor.y - content.top, flipped: true };
}

/**
 * Grows from the tip of its tail (REPORT §3b #4): scale 0.5 → 1 in 100 ms (6 frames) with the enter ease and no
 * overshoot, opacity 0.35 → 1 in 4 frames. Flips above the anchor when there is no room below and then grows
 * upward. Closes in the frame of the click, with no exit: it is a plain Kobalte popover, not claimed by
 * menu-motion.tsx, so no inert copy is made and the menus' one-exit rule is untouched. Filtering its rows snaps
 * the height (no height animation).
 */
export function AnchoredPopover(props: AnchoredPopoverProps): JSX.Element {
  const anchorRect = (): AnchorRect | undefined => {
    const rect = props.getAnchorRect?.() ?? props.anchor?.getBoundingClientRect();
    return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined;
  };

  const grow = (content: HTMLElement) => {
    // Hidden until the grow starts. Not with "Reduce motion": nothing moves, and base.css's 0.01 ms catch-all
    // transition would show the hidden state for one frame when it is lifted.
    if (plannerMotionAllowed()) content.dataset.grow = "pending";
    let started = false;
    let watch: MutationObserver | undefined;
    // Kobalte places the positioner (its inline transform) in the microtasks after the mount. The grow starts
    // right then, before any paint, so the first frame on screen is the grow's first frame, already in place.
    // A frame callback is the fallback.
    const placed = (positioner: HTMLElement | null) => positioner === null || positioner.style.transform !== "";
    const start = () => {
      if (started) return;
      started = true;
      watch?.disconnect();
      delete content.dataset.grow;
      const anchor = anchorRect();
      if (!content.isConnected || !anchor) return;
      const origin = tipOrigin(content.getBoundingClientRect(), anchor);
      content.dataset.flipped = origin.flipped ? "true" : "false";
      if (!plannerMotionAllowed(content)) return;
      const large = props.size === "large";
      const from = large ? PLANNER_MOTION.popoverLargeScaleFrom : PLANNER_MOTION.popoverScaleFrom;
      const duration = large ? PLANNER_MOTION.popoverLargeInMs : PLANNER_MOTION.popoverInMs;
      content.style.transformOrigin = `${origin.x}px ${origin.y}px`;
      content.animate([{ transform: `scale(${from})` }, { transform: "none" }], {
        duration,
        easing: large ? PLANNER_MOTION.easePopoverLarge : MOTION.easeEnter,
      });
      content.animate([{ opacity: PLANNER_MOTION.popoverOpacityFrom }, { opacity: 1 }], {
        duration: PLANNER_MOTION.popoverFadeMs,
        easing: MOTION.easeEnter,
      });
    };
    queueMicrotask(() => {
      const positioner = content.closest<HTMLElement>("[data-popper-positioner]");
      if (placed(positioner)) {
        start();
        return;
      }
      if (positioner && typeof MutationObserver === "function") {
        watch = new MutationObserver(() => {
          if (placed(positioner)) start();
        });
        watch.observe(positioner, { attributes: true, attributeFilter: ["style"] });
      }
      requestAnimationFrame(start);
    });
  };

  return (
    <PopoverPrimitive.Root
      open={props.open}
      onOpenChange={props.onOpenChange}
      anchorRef={() => props.anchor}
      getAnchorRect={(anchor) => anchorRect() ?? anchor?.getBoundingClientRect()}
      placement={props.placement ?? "bottom"}
      gutter={props.gutter ?? 6}
      flip
    >
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={grow}
          class={cx("ui-anchored-popover", props.size === "large" && "ui-anchored-popover-large", props.class)}
          aria-label={props.label}
          onOpenAutoFocus={(event) => {
            if (props.keepFocus) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (props.keepFocus) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            // A press on the anchor toggles it itself; closing here first would open it again on the click.
            const target = event.detail.originalEvent.target;
            if (target instanceof Node && props.anchor?.contains(target)) event.preventDefault();
          }}
        >
          {props.tail === false ? null : <PopoverPrimitive.Arrow class="ui-anchored-popover-tail" size={14} />}
          {props.children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

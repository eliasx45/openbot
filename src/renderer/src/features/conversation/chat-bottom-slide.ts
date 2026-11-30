import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";

/**
 * Fork (docs/fork/FEATURES.md, "Hyper-smooth chat updates"): when the chat follows the latest message
 * and the content at its bottom gets shorter (a subagent card folds to "Ran 1 subagent", the "1 working"
 * bar leaves, an answered question card folds, the composer shrinks), the bottom pin moves every row down
 * at once. This slides them down instead: the scroll position is already final, the rows start drawn
 * where they were (a translate) and move to their place on the compositor.
 *
 * Fork (perf-streaming): growth slides too. When content at the bottom grows by a block at once (a reply that
 * arrived whole, a table, a code block or a chart that appears mid-stream), the pin used to move every row up in
 * one frame; the rows now start drawn where they were (below their place) and slide up to it. Growth of a line
 * or two (streamed text) is still drawn at once.
 */

export interface BottomSlide {
  /**
   * Draws the rows `from` px off their place (< 0: above, > 0: below) and slides them to it; 0 ends the
   * slide. The caller works out `from` once per frame from what that frame painted.
   */
  slideFrom: (from: number) => void;
  /** The translate the rows are drawn with right now (px), for layout reads during a slide. */
  offset: () => number;
  /** Ends a slide at once (the reader scrolls, the chat changes). */
  finish: () => void;
}

const SLIDE_MS = MOTION.inMs;
/** Fork (perf-streaming): growth of at least this much in one frame slides in; less is drawn at once. */
export const RISE_SLIDE_MIN_PX = 48;
const LONG_SLIDE_MS = 320;
const LONG_SLIDE_PX = 400;

/** 200 ms for a short drop, up to 320 ms for a fold of 400 px or more, so no frame moves much. */
function slideMs(distance: number): number {
  const t = Math.min(1, Math.max(0, (distance - 100) / (LONG_SLIDE_PX - 100)));
  return Math.round(SLIDE_MS + (LONG_SLIDE_MS - SLIDE_MS) * t);
}

export function createBottomSlide(
  targets: () => readonly (HTMLElement | undefined)[],
  /** Runs after a slide starts (`from` as given). */
  onSlide?: (from: number) => void,
): BottomSlide {
  let animations: Animation[] = [];
  let slideStart = 0;

  // Fork (perf-streaming): from the animation's own eased progress, not from `getComputedStyle`, which forced a
  // style recalculation of the whole chat (20 ms when a long reply arrived during a slide) on every pin.
  const offset = (): number => {
    const animation = animations.find((candidate) => candidate.playState === "running");
    if (!animation) return 0;
    // A slide started in this frame has no start time yet (pending): it draws the rows at its start.
    if (animation.pending) return slideStart;
    const progress = animation.effect?.getComputedTiming().progress;
    if (typeof progress !== "number" || !Number.isFinite(progress)) return 0;
    return slideStart * (1 - progress);
  };
  const finish = () => {
    for (const animation of animations) animation.cancel();
    animations = [];
  };

  return {
    offset,
    finish,
    slideFrom(from) {
      finish();
      if (!(Math.abs(from) > 0.5) || prefersReducedMotion()) return;
      const elements = targets().filter((element): element is HTMLElement => element?.isConnected === true);
      if (elements.length === 0 || typeof elements[0]?.animate !== "function") return;
      const keyframes = [{ transform: `translateY(${from}px)` }, { transform: "translateY(0)" }];
      slideStart = from;
      animations = elements.map((element) =>
        element.animate(keyframes, { duration: slideMs(Math.abs(from)), easing: MOTION.easeMove, fill: "none" }),
      );
      onSlide?.(from);
      const own = animations;
      void Promise.all(own.map((animation) => animation.finished.catch(() => undefined))).then(() => {
        if (animations === own) animations = [];
      });
    },
  };
}

/**
 * The bottom pin can run several times in one frame (the resize observer, then the virtualizer's measure
 * of a new row: an estimated height first, the real one next). Only the frame's final scroll position is
 * painted, so the slide compares it with the position the previous frame painted, not with the last
 * intermediate one: a row estimated taller and then measured shorter in the same frame is no drop.
 */
export function createBottomDropTracker(
  slide: BottomSlide,
  requestFrame: (run: () => void) => void = (run) => requestAnimationFrame(run),
) {
  let frame: { painted: number; offset: number; sliding: boolean } | undefined;
  const start = (before: number) => {
    if (frame) return frame;
    const started = { painted: before, offset: slide.offset(), sliding: false };
    frame = started;
    requestFrame(() => {
      frame = undefined;
    });
    return started;
  };
  return {
    /**
     * Fork (perf-streaming): notes what this frame painted before something may end the running slide (a reply
     * placed at its start leaves the latest, which ends it): the next slide starts from where the rows are drawn.
     */
    painted(before: number): void {
      start(before);
    },
    /**
     * The pin (or a reply placed at its start) moved the view from `before` to `after` (scrollTop) in this
     * frame: a drop, or a rise of a block or more, slides.
     */
    moved(before: number, after: number, viewHeight: number): void {
      const frame = start(before);
      const drop = frame.painted - after;
      if ((drop > 0.5 || -drop >= RISE_SLIDE_MIN_PX) && Math.abs(drop) < viewHeight) {
        slide.slideFrom(frame.offset - drop);
        frame.sliding = true;
      } else if (frame.sliding) {
        // An earlier pin this frame started a slide that the final position does not need.
        slide.slideFrom(frame.offset);
        frame.sliding = false;
      }
    },
    reset(): void {
      frame = undefined;
    },
  };
}

/**
 * Fork (docs/fork/FEATURES.md, "The side panel and the chat move as one"): whether the chat's width
 * changed in this frame or the one before. While the side panel slides, the chat narrows or widens a
 * little every frame and every row re-wraps; the pin keeps the latest message on the bottom edge, and
 * that is no fold, so the rows must not slide from where the old wrap had them. The next frame counts
 * too: a row re-measured one frame after its width changed is still the same re-wrap.
 */
export function createRewrapFrames(requestFrame: (run: () => void) => void = (run) => requestAnimationFrame(run)) {
  let width: number | undefined;
  let generation = 0;
  let framesLeft = 0;
  return {
    /** The chat's width now (px); true while a width change is this frame's or the previous one's. */
    changed(next: number): boolean {
      if (width !== undefined && Math.abs(next - width) >= 0.5) {
        framesLeft = 2;
        generation += 1;
        const own = generation;
        const tick = () => {
          if (own !== generation) return;
          framesLeft -= 1;
          if (framesLeft > 0) requestFrame(tick);
        };
        requestFrame(tick);
      }
      width = next;
      return framesLeft > 0;
    },
  };
}

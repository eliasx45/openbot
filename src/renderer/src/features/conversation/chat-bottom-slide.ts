import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";

/**
 * Fork (docs/fork/FEATURES.md, "Hyper-smooth chat updates"): when the chat follows the latest message
 * and the content at its bottom gets shorter (a subagent card folds to "Ran 1 subagent", the "1 working"
 * bar leaves, an answered question card folds, the composer shrinks), the bottom pin moves every row down
 * at once. This slides them down instead: the scroll position is already final, the rows start drawn
 * where they were (a translate) and move to their place on the compositor.
 *
 * Rows only ever move down here, never back up: a later growth (a reply) is drawn at once by the pin
 * while the remaining slide offset keeps easing to zero.
 */
export interface BottomSlide {
  /**
   * Draws the rows `-from` px above their place and slides them down to it (`from` <= 0); 0 ends the
   * slide. The caller works out `from` once per frame from what that frame painted.
   */
  slideFrom: (from: number) => void;
  /** The translate the rows are drawn with right now (px, <= 0), for layout reads during a slide. */
  offset: () => number;
  /** Ends a slide at once (the reader scrolls, the chat changes). */
  finish: () => void;
}

const SLIDE_MS = MOTION.inMs;
const LONG_SLIDE_MS = 320;
const LONG_SLIDE_PX = 400;

/** 200 ms for a short drop, up to 320 ms for a fold of 400 px or more, so no frame moves much. */
function slideMs(distance: number): number {
  const t = Math.min(1, Math.max(0, (distance - 100) / (LONG_SLIDE_PX - 100)));
  return Math.round(SLIDE_MS + (LONG_SLIDE_MS - SLIDE_MS) * t);
}

export function createBottomSlide(targets: () => readonly (HTMLElement | undefined)[]): BottomSlide {
  let animations: Animation[] = [];

  const running = () => animations.filter((animation) => animation.playState === "running");
  const offset = (): number => {
    const effect = running()[0]?.effect;
    const first = typeof KeyframeEffect !== "undefined" && effect instanceof KeyframeEffect ? effect.target : null;
    if (!(first instanceof HTMLElement)) return 0;
    const value = new DOMMatrixReadOnly(getComputedStyle(first).transform).m42;
    return Number.isFinite(value) ? Math.min(0, value) : 0;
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
      if (!(from < -0.5) || prefersReducedMotion()) return;
      const elements = targets().filter((element): element is HTMLElement => element?.isConnected === true);
      if (elements.length === 0 || typeof elements[0]?.animate !== "function") return;
      const keyframes = [{ transform: `translateY(${from}px)` }, { transform: "translateY(0)" }];
      animations = elements.map((element) =>
        element.animate(keyframes, { duration: slideMs(-from), easing: MOTION.easeMove, fill: "none" }),
      );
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
  return {
    /** The pin moved the view from `before` to `after` (scrollTop) in this frame. */
    moved(before: number, after: number, viewHeight: number): void {
      if (!frame) {
        frame = { painted: before, offset: slide.offset(), sliding: false };
        requestFrame(() => {
          frame = undefined;
        });
      }
      const drop = frame.painted - after;
      if (drop > 0.5 && drop < viewHeight) {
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

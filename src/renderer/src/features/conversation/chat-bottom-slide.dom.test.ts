import { afterEach, describe, expect, it, vi } from "vitest";
import { createBottomDropTracker, createBottomSlide, createRewrapFrames, RISE_SLIDE_MIN_PX } from "./chat-bottom-slide";

interface FakeAnimation {
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  playState: string;
  cancel: () => void;
}

function animatedElement(calls: FakeAnimation[]): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  Object.defineProperty(element, "animate", {
    value: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      const animation = {
        keyframes,
        options,
        playState: "running",
        cancel: () => {
          animation.playState = "idle";
        },
        finished: new Promise<void>(() => undefined),
      };
      calls.push(animation);
      return animation;
    },
  });
  return element;
}

function reducedMotion(reduced: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query }));
}

describe("bottom slide (hyper-smooth pinned shrink)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("draws the rows where they were and slides them down with a transform only", () => {
    reducedMotion(false);
    const calls: FakeAnimation[] = [];
    const list = animatedElement(calls);
    const live = animatedElement(calls);
    const slide = createBottomSlide(() => [list, live]);
    slide.slideFrom(-108);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.keyframes).toEqual([{ transform: "translateY(-108px)" }, { transform: "translateY(0)" }]);
      expect(call.options.duration).toBe(203);
    }
  });

  it("takes longer for a long fold, so no frame moves far", () => {
    reducedMotion(false);
    const calls: FakeAnimation[] = [];
    const slide = createBottomSlide(() => [animatedElement(calls)]);
    slide.slideFrom(-60);
    slide.slideFrom(-400);
    slide.slideFrom(-900);
    expect(calls.map((call) => call.options.duration)).toEqual([200, 320, 320]);
  });

  it("starts the next slide from where the running one is, and ends at once when the reader scrolls", () => {
    reducedMotion(false);
    const calls: FakeAnimation[] = [];
    const list = animatedElement(calls);
    const slide = createBottomSlide(() => [list]);
    slide.slideFrom(-100);
    slide.finish();
    expect(calls[0]?.playState).toBe("idle");
    slide.slideFrom(-100);
    const style = document.createElement("div").style;
    style.transform = "matrix(1, 0, 0, 1, 0, -40)";
    vi.spyOn(window, "getComputedStyle").mockReturnValue(style);
    if (typeof KeyframeEffect === "undefined") return; // the DOM shim has no KeyframeEffect: offset() is 0
    slide.slideFrom(slide.offset() - 30);
    expect(calls[2]?.keyframes[0]).toEqual({ transform: "translateY(-70px)" });
    slide.finish();
    expect(calls.every((call) => call.playState === "idle")).toBe(true);
  });

  it("does nothing with reduced motion, for no drop, or without rows", () => {
    const calls: FakeAnimation[] = [];
    const list = animatedElement(calls);
    reducedMotion(true);
    createBottomSlide(() => [list]).slideFrom(-80);
    reducedMotion(false);
    createBottomSlide(() => [list]).slideFrom(0);
    createBottomSlide(() => [undefined]).slideFrom(-80);
    expect(calls).toHaveLength(0);
  });

  it("slides by what the previous frame painted, not by an intermediate pin in the same frame", () => {
    const from: number[] = [];
    const slide = { slideFrom: (value: number) => from.push(value), offset: () => 0, finish: () => undefined };
    const frames: (() => void)[] = [];
    const drop = createBottomDropTracker(slide, (run) => frames.push(run));
    // A new row estimated 128 px, then measured 51 px: the pin goes 2692 -> 2820 -> 2743. No drop: the final
    // position is 51 px past the painted one, so the row slides in by 51 px (perf-streaming), not by 128.
    drop.moved(2692, 2820, 725);
    drop.moved(2820, 2743, 725);
    expect(from).toEqual([128, 51]);
    frames.shift()?.();
    from.length = 0;
    // Next frame: a card folds by 108 px.
    drop.moved(2743, 2635, 725);
    expect(from).toEqual([-108]);
    // ...and a reply grows it back in the same frame: it rises 57 px past what was painted, so it slides up.
    drop.moved(2635, 2800, 725);
    expect(from).toEqual([-108, 57]);
    // ...and back to exactly where it was painted: the slide is withdrawn.
    drop.moved(2800, 2743, 725);
    expect(from).toEqual([-108, 57, 0]);
  });
});

describe("growth slide (perf-streaming)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function tracker(offset = () => 0) {
    const from: number[] = [];
    const frames: (() => void)[] = [];
    const slide = { slideFrom: (value: number) => from.push(value), offset, finish: () => undefined };
    return { from, frames, drop: createBottomDropTracker(slide, (run) => frames.push(run)) };
  }

  it("slides a block that appears at the bottom up from below instead of moving every row at once", () => {
    const { from, drop } = tracker();
    drop.moved(2000, 2000 + RISE_SLIDE_MIN_PX + 36, 725);
    expect(from).toEqual([RISE_SLIDE_MIN_PX + 36]);
  });

  it("draws a streamed line at once, and leaves a rise of a whole view to the pin", () => {
    const { from, drop, frames } = tracker();
    drop.moved(2000, 2026, 725);
    frames.shift()?.();
    drop.moved(2026, 2026 + 900, 725);
    expect(from).toEqual([]);
  });

  it("starts from where the running slide drew the rows, even when the placement ended that slide first", () => {
    let offset = -30;
    const { from, drop } = tracker(() => offset);
    // A subagent card fold slides the rows down (-30 left); a reply arrives and is placed at its start, which
    // leaves the latest and ends the slide before the placement reports the move.
    drop.painted(1000);
    offset = 0;
    drop.moved(1000, 1600, 725);
    expect(from).toEqual([570]);
  });

  it("reads the slide's offset from the animation's eased progress, not from a style recalculation", () => {
    reducedMotion(false);
    const element = document.createElement("div");
    document.body.append(element);
    const style = vi.spyOn(window, "getComputedStyle");
    Object.defineProperty(element, "animate", {
      value: () => ({
        playState: "running",
        cancel: () => undefined,
        effect: { getComputedTiming: () => ({ progress: 0.25 }) },
        finished: new Promise<void>(() => undefined),
      }),
    });
    const slide = createBottomSlide(() => [element]);
    slide.slideFrom(200);
    expect(slide.offset()).toBe(150);
    expect(style).not.toHaveBeenCalled();
  });

  it("draws a slide started in this frame at its start (its animation is still pending)", () => {
    reducedMotion(false);
    const element = document.createElement("div");
    document.body.append(element);
    Object.defineProperty(element, "animate", {
      value: () => ({
        playState: "running",
        pending: true,
        cancel: () => undefined,
        effect: { getComputedTiming: () => ({ progress: null }) },
        finished: new Promise<void>(() => undefined),
      }),
    });
    const style = vi.spyOn(window, "getComputedStyle");
    const slide = createBottomSlide(() => [element]);
    slide.slideFrom(84);
    expect(slide.offset()).toBe(84);
    expect(style).not.toHaveBeenCalled();
  });
});

describe("createRewrapFrames", () => {
  function frames() {
    const queue: (() => void)[] = [];
    return {
      request: (run: () => void) => queue.push(run),
      next: () => {
        for (const run of queue.splice(0)) run();
      },
    };
  }

  it("is false while the chat keeps its width", () => {
    const clock = frames();
    const rewrap = createRewrapFrames(clock.request);
    expect(rewrap.changed(800)).toBe(false);
    clock.next();
    expect(rewrap.changed(800)).toBe(false);
  });

  it("holds for the frame of a width change and the next one, then lets go", () => {
    const clock = frames();
    const rewrap = createRewrapFrames(clock.request);
    rewrap.changed(800);
    expect(rewrap.changed(780)).toBe(true);
    expect(rewrap.changed(780)).toBe(true);
    clock.next();
    expect(rewrap.changed(780)).toBe(true);
    clock.next();
    expect(rewrap.changed(780)).toBe(false);
  });

  it("stays on while the width changes every frame (the side panel slides)", () => {
    const clock = frames();
    const rewrap = createRewrapFrames(clock.request);
    rewrap.changed(800);
    for (let width = 790; width >= 500; width -= 10) {
      expect(rewrap.changed(width)).toBe(true);
      clock.next();
    }
    clock.next();
    clock.next();
    expect(rewrap.changed(500)).toBe(false);
  });
});

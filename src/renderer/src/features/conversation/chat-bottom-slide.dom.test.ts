import { afterEach, describe, expect, it, vi } from "vitest";
import { createBottomDropTracker, createBottomSlide, createRewrapFrames } from "./chat-bottom-slide";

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
    // A new row estimated 128 px, then measured 51 px: the pin goes 2692 -> 2820 -> 2743. No drop.
    drop.moved(2692, 2820, 725);
    drop.moved(2820, 2743, 725);
    expect(from).toEqual([]);
    frames.shift()?.();
    // Next frame: a card folds by 108 px.
    drop.moved(2743, 2635, 725);
    expect(from).toEqual([-108]);
    // ...and a reply grows it back in the same frame: the slide is withdrawn.
    drop.moved(2635, 2800, 725);
    expect(from).toEqual([-108, 0]);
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

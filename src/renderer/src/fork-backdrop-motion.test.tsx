import {
  holdMotion,
  OFFSCREEN_SWEEP_EVERY,
  OFFSCREEN_SWEEP_IDLE_MS,
  pauseOffscreenLoops,
  useMotionHolds,
} from "@openbot/ui/ambient-motion";
import { render } from "@solidjs/testing-library";
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKDROP_MAX_FPS,
  BACKDROP_SCROLL_REST_MS,
  backdropMotionMessage,
  backdropPageHtml,
  holdBackdropMotion,
  useBackdropMotion,
} from "../../../packages/ui/src/features/conversation/backdrop-motion";
import { setChatBackdrop } from "./chat-backdrop-preference";
import { WindowBackdrop } from "./features/window/WindowBackdrop";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a custom backdrop page", () => {
  const motionScript = (html: string) =>
    /<script id="openbot-backdrop-motion">([\s\S]*?)<\/script>/u.exec(html)?.[1] ?? "";

  it("gets the motion script before any script of its own", () => {
    const page = backdropPageHtml(
      "<!doctype html><html><head><script>window.loop()</script></head><body></body></html>",
    );
    expect(page.indexOf("openbot-backdrop-motion")).toBeGreaterThan(page.indexOf("<head>"));
    expect(page.indexOf("openbot-backdrop-motion")).toBeLessThan(page.indexOf("window.loop()"));
    expect(backdropPageHtml("<html><body><canvas></canvas></body></html>")).toMatch(
      /^<html><head><script id="openbot-backdrop-motion">/u,
    );
    expect(backdropPageHtml("<!doctype html><canvas></canvas>")).toMatch(
      /^<!doctype html><head><script id="openbot-backdrop-motion">/u,
    );
    expect(backdropPageHtml("<canvas></canvas><script>go()</script>")).toMatch(
      /^<!doctype html><html><head><script id="openbot-backdrop-motion">[\s\S]*<\/head><body><canvas><\/canvas><script>go\(\)<\/script><\/body><\/html>$/u,
    );
  });

  it("draws at most the frame budget, rests when told, and resumes from the frame it stopped at", () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    new Function(motionScript(backdropPageHtml("<canvas></canvas>")))();
    const frames: number[] = [];
    const loop = (time: number) => {
      frames.push(time);
      window.requestAnimationFrame(loop);
    };
    window.requestAnimationFrame(loop);
    vi.advanceTimersByTime(1000);
    expect(frames.length).toBeGreaterThanOrEqual(BACKDROP_MAX_FPS - 2);
    expect(frames.length).toBeLessThanOrEqual(BACKDROP_MAX_FPS + 1);

    const tell = (running: boolean) =>
      window.dispatchEvent(new MessageEvent("message", { data: backdropMotionMessage(running), source: window }));
    const ticks: string[] = [];
    window.setInterval(() => ticks.push("interval"), 100);
    tell(false);
    const restedAt = frames.length;
    const lastTime = frames[frames.length - 1] ?? 0;
    window.setTimeout(() => ticks.push("timeout"), 50);
    vi.advanceTimersByTime(2000);
    expect(frames.length).toBe(restedAt);
    expect(ticks).toEqual([]);

    tell(true);
    expect(ticks).toEqual(["timeout"]);
    vi.advanceTimersByTime(100);
    expect(frames.length).toBeGreaterThan(restedAt);
    // The two resting seconds are not in the page's clock.
    expect((frames[restedAt] ?? 0) - lastTime).toBeLessThan(200);
  });
});

describe("backdrop motion", () => {
  it("rests while a scroller scrolls and moves again shortly after", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const seen: boolean[] = [];
    const dispose = createRoot((dispose) => {
      const motion = useBackdropMotion();
      seen.push(motion());
      return { dispose, motion };
    });
    expect(seen).toEqual([true]);
    document.dispatchEvent(new Event("scroll"));
    flush();
    expect(dispose.motion()).toBe(false);
    vi.advanceTimersByTime(BACKDROP_SCROLL_REST_MS + 10);
    flush();
    expect(dispose.motion()).toBe(true);
    holdBackdropMotion(500);
    flush();
    expect(dispose.motion()).toBe(false);
    vi.advanceTimersByTime(510);
    flush();
    expect(dispose.motion()).toBe(true);
    dispose.dispose();
  });
});

describe("motion holds", () => {
  it("rest ambient motion only for interactions, and the backdrop also while the main thread is busy", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const root = createRoot((dispose) => ({ dispose, holds: useMotionHolds(), backdrop: useBackdropMotion() }));
    holdMotion(600, "busy");
    flush();
    expect(root.holds.interaction()).toBe(false);
    expect(root.holds.busy()).toBe(true);
    expect(root.backdrop()).toBe(false);
    vi.advanceTimersByTime(610);
    flush();
    expect(root.backdrop()).toBe(true);
    window.dispatchEvent(new Event("resize"));
    flush();
    expect(root.holds.interaction()).toBe(true);
    vi.advanceTimersByTime(1_000);
    flush();
    expect(root.holds.interaction()).toBe(false);
    root.dispose();
  });
});

describe("looping animations out of view", () => {
  it("pause while their element is out of view and play on when it returns", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    type Entry = { target: Element; isIntersecting: boolean };
    let report: (entries: Entry[]) => void = () => {};
    const observed: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Entry[]) => void) {
          report = callback;
        }
        observe(target: Element) {
          observed.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    class KeyframeEffectStub {
      constructor(
        readonly target: Element,
        readonly pseudoElement: string | null,
        readonly iterations: number,
      ) {}
      getTiming() {
        return { iterations: this.iterations };
      }
    }
    class CSSAnimationStub {
      playState = "running";
      constructor(
        readonly animationName: string,
        readonly effect: KeyframeEffectStub,
      ) {}
    }
    vi.stubGlobal("KeyframeEffect", KeyframeEffectStub);
    vi.stubGlobal("CSSAnimation", CSSAnimationStub);
    const spinner = document.createElement("span");
    const entering = document.createElement("span");
    document.body.append(spinner, entering);
    Object.defineProperty(spinner, "getAnimations", {
      value: () => [new CSSAnimationStub("spin", new KeyframeEffectStub(spinner, null, Infinity))],
    });
    Object.defineProperty(entering, "getAnimations", {
      value: () => [new CSSAnimationStub("rise", new KeyframeEffectStub(entering, null, 1))],
    });
    const stop = pauseOffscreenLoops();
    const start = (element: Element, name: string) => {
      const event = new Event("animationstart", { bubbles: true });
      Object.assign(event, { animationName: name, pseudoElement: "" });
      element.dispatchEvent(event);
    };
    start(spinner, "spin");
    start(entering, "rise");
    expect(observed).toEqual([spinner]);
    const entry = (isIntersecting: boolean) => [{ target: spinner, isIntersecting }];
    report(entry(false));
    expect(spinner.style.animationPlayState).toBe("paused");
    report(entry(true));
    expect(spinner.style.animationPlayState).toBe("");
    report(entry(false));
    stop();
    expect(spinner.style.animationPlayState).toBe("");
    spinner.remove();
    entering.remove();
  });
});

describe("looping animations that left the document", () => {
  // Fork (perf-idle): a removed element out of view gets no IntersectionObserver entry; the watcher used to
  // keep up to 400 of them (each with its removed row or working tray) for the rest of the session.
  it("are let go soon after they were removed", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const unobserved: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve(target: Element) {
          unobserved.push(target);
        }
        disconnect() {}
      },
    );
    class KeyframeEffectStub {
      constructor(readonly target: Element) {}
      readonly pseudoElement = null;
      getTiming() {
        return { iterations: Infinity };
      }
    }
    class CSSAnimationStub {
      playState = "running";
      constructor(
        readonly animationName: string,
        readonly effect: KeyframeEffectStub,
      ) {}
    }
    vi.stubGlobal("KeyframeEffect", KeyframeEffectStub);
    vi.stubGlobal("CSSAnimation", CSSAnimationStub);
    const spinner = (index: number) => {
      const element = document.createElement("span");
      element.className = `spinner-${index}`;
      Object.defineProperty(element, "getAnimations", {
        value: () => [new CSSAnimationStub("spin", new KeyframeEffectStub(element))],
      });
      document.body.append(element);
      return element;
    };
    const start = (element: Element) => {
      const event = new Event("animationstart", { bubbles: true });
      Object.assign(event, { animationName: "spin", pseudoElement: "" });
      element.dispatchEvent(event);
    };
    const stop = pauseOffscreenLoops();
    const removed = spinner(0);
    const kept = spinner(1);
    start(removed);
    start(kept);
    removed.remove();
    vi.advanceTimersByTime(OFFSCREEN_SWEEP_IDLE_MS);
    expect(unobserved).toEqual([removed]);

    // A busy stream of new loops sweeps on its own, without waiting for a quiet moment.
    const many = Array.from({ length: OFFSCREEN_SWEEP_EVERY - 1 }, (_, index) => spinner(index + 2));
    for (const element of many) start(element);
    many[0]?.remove();
    expect(unobserved).toEqual([removed]);
    start(spinner(99));
    expect(unobserved).toEqual([removed, many[0]]);
    stop();
    for (const element of document.querySelectorAll("[class^='spinner-']")) element.remove();
  });
});

describe("a backdrop change", () => {
  it("keeps the old backdrop under the new one until the new one has faded in", () => {
    vi.useFakeTimers();
    setChatBackdrop("pond");
    const view = render(() => <WindowBackdrop />);
    flush();
    const layers = () =>
      [...document.querySelectorAll<HTMLElement>("[data-backdrop-layer]")].map((layer) => ({
        id: layer.dataset.backdropLayer,
        hidden: layer.style.opacity === "0",
      }));
    expect(layers()).toEqual([{ id: "1", hidden: false }]);
    expect(document.documentElement.hasAttribute("data-openbot-window-backdrop")).toBe(true);

    setChatBackdrop("snowfall");
    flush();
    expect(layers()).toEqual([
      { id: "1", hidden: false },
      { id: "2", hidden: true },
    ]);
    vi.advanceTimersByTime(1_600);
    flush();
    expect(layers()).toEqual([{ id: "2", hidden: false }]);

    setChatBackdrop(null);
    flush();
    expect(layers()).toEqual([]);
    expect(document.documentElement.hasAttribute("data-openbot-window-backdrop")).toBe(false);
    view.unmount();
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOTION } from "./motion-tokens";
import { PRESENCE_ATTRIBUTE, Presence, type PresenceControl } from "./presence";

interface FakeAnimation {
  animation: Animation;
  finish: () => void;
  cancel: () => void;
}

function fakeAnimation(endTime = 150): FakeAnimation {
  let finish = () => {};
  let cancel = () => {};
  const finished = new Promise<Animation>((resolve, reject) => {
    finish = () => resolve(animation);
    cancel = () => reject(new DOMException("cancelled", "AbortError"));
  });
  const double = { currentTime: 0, finished, effect: { getComputedTiming: () => ({ endTime }) } };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members Presence reads.
  const animation = double as unknown as Animation;
  return { animation, finish, cancel };
}

function mount<T>(initial: T, animations?: (() => Animation[]) | "unsupported", exitTimeoutMs?: number) {
  const [when, setWhen] = createSignal<{ value: T }>({ value: initial });
  const container = document.createElement("div");
  document.body.append(container);
  const seen: Array<T | undefined> = [];
  let control: PresenceControl<T> | undefined;
  const dispose = render(
    () =>
      Presence<T>({
        get when() {
          return when().value;
        },
        exitTimeoutMs,
        children: (presence: PresenceControl<T>) => {
          control = presence;
          const element = document.createElement("div");
          element.className = "panel";
          if (animations === "unsupported") {
            Object.defineProperty(element, "getAnimations", { value: undefined });
          } else if (animations) {
            element.getAnimations = animations;
          }
          presence.ref(element);
          seen.push(presence.value());
          return element;
        },
      }),
    container,
  );
  flush();
  const panel = () => container.querySelector<HTMLElement>(".panel");
  const set = (value: T) => {
    setWhen({ value });
    flush();
  };
  return { set, panel, dispose, seen, control: () => control, container };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  flush();
}

function stubReducedMotion(reduced: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduced && query.includes("reduce"), media: query })),
  );
  window.matchMedia = globalThis.matchMedia;
}

describe("Presence", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("keeps the content mounted and marked closed until its exit animation finishes", async () => {
    stubReducedMotion(false);
    const exitAnimation = fakeAnimation();
    const view = mount(true, () => [exitAnimation.animation]);
    expect(view.panel()?.getAttribute(PRESENCE_ATTRIBUTE)).toBe("open");

    view.set(false);
    expect(view.panel()?.getAttribute(PRESENCE_ATTRIBUTE)).toBe("closed");
    await settle();
    expect(view.panel()).not.toBeNull();

    exitAnimation.finish();
    await settle();
    expect(view.panel()).toBeNull();
    view.dispose();
  });

  it("re-showing mid-exit keeps the same element, reopens it, and ignores the stale exit", async () => {
    stubReducedMotion(false);
    const exitAnimation = fakeAnimation();
    const view = mount(true, () => [exitAnimation.animation]);
    const first = view.panel();

    view.set(false);
    view.set(true);
    expect(view.panel()).toBe(first);
    expect(first?.getAttribute(PRESENCE_ATTRIBUTE)).toBe("open");

    exitAnimation.cancel();
    exitAnimation.finish();
    await settle();
    expect(view.panel()).toBe(first);
    view.dispose();
  });

  it("unmounts at once when nothing animates on exit, or only infinite loops do", async () => {
    stubReducedMotion(false);
    const none = mount(true, () => []);
    none.set(false);
    expect(none.panel()).toBeNull();
    none.dispose();

    const loop = fakeAnimation(Number.POSITIVE_INFINITY);
    const looping = mount(true, () => [loop.animation]);
    looping.set(false);
    expect(looping.panel()).toBeNull();
    looping.dispose();
  });

  it("unmounts at once under prefers-reduced-motion", () => {
    stubReducedMotion(true);
    const exitAnimation = fakeAnimation();
    const view = mount(true, () => [exitAnimation.animation]);
    view.set(false);
    expect(view.panel()).toBeNull();
    view.dispose();
  });

  it("unmounts after the timeout when the exit never reports finished", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    const stuck = fakeAnimation(150);
    const view = mount(true, () => [stuck.animation]);
    view.set(false);
    vi.advanceTimersByTime(200);
    flush();
    expect(view.panel()).not.toBeNull();
    vi.advanceTimersByTime(100);
    flush();
    expect(view.panel()).toBeNull();
    view.dispose();
  });

  it("falls back to exitTimeoutMs without the Web Animations API", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    const view = mount(true, "unsupported", 180);
    view.set(false);
    vi.advanceTimersByTime(179);
    flush();
    expect(view.panel()?.getAttribute(PRESENCE_ATTRIBUTE)).toBe("closed");
    vi.advanceTimersByTime(1);
    flush();
    expect(view.panel()).toBeNull();
    view.dispose();
  });

  it("leaves no timer behind when disposed mid-exit", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    const view = mount(true, "unsupported", 180);
    view.set(false);
    expect(vi.getTimerCount()).toBe(1);
    view.dispose();
    flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the last value for the content while it exits", async () => {
    stubReducedMotion(false);
    const exitAnimation = fakeAnimation();
    const view = mount<{ name: string } | undefined>({ name: "Ada" }, () => [exitAnimation.animation]);
    view.set(undefined);
    expect(view.control()?.value()).toEqual({ name: "Ada" });
    exitAnimation.finish();
    await settle();
    expect(view.panel()).toBeNull();

    view.set({ name: "Grace" });
    expect(view.seen.at(-1)).toEqual({ name: "Grace" });
    view.dispose();
  });

  it("mounts closed content only when shown", () => {
    stubReducedMotion(false);
    const view = mount(false);
    expect(view.panel()).toBeNull();
    view.set(true);
    expect(view.panel()?.getAttribute(PRESENCE_ATTRIBUTE)).toBe("open");
    view.dispose();
  });
});

describe("motion tokens", () => {
  it("the JS mirror matches tokens.css", () => {
    const css = readFileSync(resolve(process.cwd(), "packages/brand/src/tokens.css"), "utf8");
    const token = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
    expect(token("--motion-in-fast")).toBe(`${MOTION.inFastMs}ms`);
    expect(token("--motion-in")).toBe(`${MOTION.inMs}ms`);
    expect(token("--motion-in-slow")).toBe(`${MOTION.inSlowMs}ms`);
    expect(token("--motion-out-fast")).toBe(`${MOTION.outFastMs}ms`);
    expect(token("--motion-out")).toBe(`${MOTION.outMs}ms`);
    expect(token("--motion-out-slow")).toBe(`${MOTION.outSlowMs}ms`);
    expect(token("--openbot-ease-out")).toBe(MOTION.easeEnter);
    expect(token("--openbot-ease-in")).toBe(MOTION.easeExit);
    expect(token("--motion-ease-move")).toBe(MOTION.easeMove);
    expect(token("--motion-shift-sm")).toBe(`${MOTION.shiftSmPx}px`);
    expect(token("--motion-shift")).toBe(`${MOTION.shiftPx}px`);
    expect(token("--motion-scale-from")).toBe(String(MOTION.scaleFrom));
  });
});

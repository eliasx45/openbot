import type { MermaidRenderRequest, MermaidRenderResult } from "@openbot/contracts/chat-preview";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type DiagramModule = typeof import("../../../packages/ui/src/features/conversation/mermaid-diagram");

const CAMERA_DIAGRAM = [
  "flowchart LR",
  '  A["Raw 1080p REF vs Clone"] --> B["Bad Contact Sheet (v1)\\n• 6 rows stacked -> 3026px tall\\n• Model downscales -> 0.95x blur\\n• Dark bevel invisible at 1x\\n• Crop slices corner off"]',
  '  B --> C["Blind Flash Critic\\n4.0 / 7 (misses 2/3 bevels)"]',
  '  A --> D["Optical Sheet (v2)\\n• Separate <=1600px sheets (>=2x zoom)\\n• Full connected-shape padding\\n• Gamma-0.42 dark-surface lift\\n• Mask out swapped portrait zones"]',
  '  D --> E["Same Blind Flash Critic\\n6.0 / 7 (3/3 Bevel Alpha, 91.7% prec)"]',
  "",
].join("\n");

const svg = (width: number, height: number, padding = 0) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="max-width: 100%"><g>${"x".repeat(padding)}</g></svg>`;

function fakeHost() {
  const calls: string[] = [];
  const pending: Array<{ request: MermaidRenderRequest; resolve: (result: MermaidRenderResult) => void }> = [];
  const host = (request: MermaidRenderRequest) =>
    new Promise<MermaidRenderResult>((resolve) => {
      calls.push(request.source);
      pending.push({ request, resolve });
    });
  const finishNext = (result: MermaidRenderResult = { status: "ready", svg: svg(120, 60) }) => {
    const next = pending.shift();
    if (!next) throw new Error("No render is waiting.");
    next.resolve(result);
  };
  return { host, calls, finishNext, waiting: () => pending.length };
}

const until = async (condition: () => boolean) => {
  for (let tries = 0; tries < 200 && !condition(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(condition()).toBe(true);
};

describe("chat diagram render queue (fork perf F1)", () => {
  let diagrams: DiagramModule;
  let created: string[];
  let revoked: string[];

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    created = [];
    revoked = [];
    let count = 0;
    URL.createObjectURL = vi.fn(() => {
      count += 1;
      const url = `blob:openbot-app://app/diagram-${count}`;
      created.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    diagrams = await import("../../../packages/ui/src/features/conversation/mermaid-diagram");
  });

  afterEach(() => {
    diagrams.setMermaidRenderHost(undefined);
  });

  it("draws the diagram in view before diagrams near the view, and skips one that left", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const { MERMAID_PRIORITY } = diagrams;
    const first = diagrams.requestMermaidDiagram("graph TD; A-->B", "dark", MERMAID_PRIORITY.near);
    await until(() => fake.waiting() === 1);
    const near = diagrams.requestMermaidDiagram("graph TD; C-->D", "dark", MERMAID_PRIORITY.near);
    const gone = diagrams.requestMermaidDiagram("graph TD; E-->F", "dark", MERMAID_PRIORITY.near);
    const visible = diagrams.requestMermaidDiagram("graph TD; G-->H", "dark", MERMAID_PRIORITY.near);
    visible.prioritize(MERMAID_PRIORITY.visible);
    gone.cancel();
    fake.finishNext();
    await first.promise;
    await until(() => fake.waiting() === 1);
    fake.finishNext();
    await visible.promise;
    await until(() => fake.waiting() === 1);
    fake.finishNext();
    await near.promise;
    expect(fake.calls).toEqual(["graph TD; A-->B", "graph TD; G-->H", "graph TD; C-->D"]);
    expect(diagrams.cachedMermaidDiagram("graph TD; E-->F", "dark")).toBeUndefined();
  });

  it("answers from the cache at once, with the size, so a remount or theme return shows no placeholder", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const ticket = diagrams.requestMermaidDiagram("graph LR; A-->B", "light");
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "ready", svg: svg(640, 320) });
    await ticket.promise;
    const cached = diagrams.cachedMermaidDiagram("graph LR; A-->B", "light");
    expect(cached).toMatchObject({ status: "ready", width: 640, height: 320 });
    expect(cached?.status === "ready" && cached.url.startsWith("blob:")).toBe(true);
    expect(cached?.status === "ready" && cached.svg).toContain('width="640" height="320"');
    expect(diagrams.cachedMermaidDiagram("graph LR; A-->B", "dark")).toBeUndefined();
    expect(diagrams.rememberedMermaidSize("graph LR; A-->B")).toEqual({ width: 640, height: 320 });
    const again = diagrams.requestMermaidDiagram("graph LR; A-->B", "light");
    expect(await again.promise).toBe(cached);
    expect(fake.calls).toHaveLength(1);
  });

  it("keeps diagrams under the byte budget, oldest first, but never drops one on screen", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const big = 3_000_000;
    const sources = Array.from({ length: 6 }, (_, index) => `graph TD; N${index}-->M${index}`);
    const ready = [];
    for (const source of sources) {
      const ticket = diagrams.requestMermaidDiagram(source, "dark");
      await until(() => fake.waiting() === 1);
      fake.finishNext({ status: "ready", svg: svg(100, 100, big) });
      const result = await ticket.promise;
      if (result.status !== "ready") throw new Error("not ready");
      ready.push(result);
      void result.url;
      if (ready.length === 1) diagrams.retainMermaidDiagram(result);
    }
    expect(diagrams.mermaidCacheStats().bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(diagrams.cachedMermaidDiagram(sources[0] ?? "", "dark")).toBe(ready[0]);
    expect(diagrams.cachedMermaidDiagram(sources[1] ?? "", "dark")).toBeUndefined();
    expect(revoked).toContain(created[1]);
    expect(revoked).not.toContain(created[0]);
    expect(diagrams.cachedMermaidDiagram(sources[5] ?? "", "dark")).toBe(ready[5]);
  });

  it("shows a diagram that took too long twice as a failure, and draws it again after Retry", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const ticket = diagrams.requestMermaidDiagram("graph TD; slow", "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "timeout" });
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "timeout" });
    expect(await ticket.promise).toEqual({ status: "timeout" });
    expect(diagrams.cachedMermaidDiagram("graph TD; slow", "dark")).toEqual({ status: "timeout" });
    expect(diagrams.isMermaidSourceHung("graph TD; slow")).toBe(true);
    diagrams.forgetMermaidDiagram("graph TD; slow", "dark");
    const retry = diagrams.requestMermaidDiagram("graph TD; slow", "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext();
    expect((await retry.promise).status).toBe("ready");
    expect(fake.calls).toEqual(["graph TD; slow", "graph TD; slow", "graph TD; slow"]);
  });

  // Fork #174: Vegapunk's 5-node flowchart showed "takes too long" because one draw timed out on a busy Mac.
  it("draws a diagram whose first draw timed out by trying once more, and doesn't mark it as hung", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const ticket = diagrams.requestMermaidDiagram(CAMERA_DIAGRAM, "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "timeout" });
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "ready", svg: svg(900, 300) });
    expect(await ticket.promise).toMatchObject({ status: "ready", width: 900, height: 300 });
    expect(fake.calls).toEqual([CAMERA_DIAGRAM, CAMERA_DIAGRAM]);
    expect(diagrams.isMermaidSourceHung(CAMERA_DIAGRAM)).toBe(false);
  });

  it("forgets diagrams the old list marked as hung, which were timeouts of a background-priority window", async () => {
    const before = diagrams.mermaidSourceKey(CAMERA_DIAGRAM);
    localStorage.setItem("openbot.mermaidHung.v1", JSON.stringify([before]));
    vi.resetModules();
    const restarted: DiagramModule = await import("../../../packages/ui/src/features/conversation/mermaid-diagram");
    expect(localStorage.getItem("openbot.mermaidHung.v1")).toBeNull();
    expect(restarted.isMermaidSourceHung(CAMERA_DIAGRAM)).toBe(false);
    const fake = fakeHost();
    restarted.setMermaidRenderHost(fake.host);
    const ticket = restarted.requestMermaidDiagram(CAMERA_DIAGRAM, "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext();
    expect((await ticket.promise).status).toBe("ready");
    restarted.setMermaidRenderHost(undefined);
  });

  it("keeps an invalid diagram's message and does not draw it again", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const ticket = diagrams.requestMermaidDiagram("graph TD; A-->", "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "invalid", message: "Parse error on line 1" });
    expect(await ticket.promise).toEqual({ status: "invalid", message: "Parse error on line 1" });
    await diagrams.requestMermaidDiagram("graph TD; A-->", "dark").promise;
    expect(fake.calls).toHaveLength(1);
  });

  it("dispatches visible host renders on a microtask without waiting for setTimeout(0)", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      const first = diagrams.requestMermaidDiagram("graph TD; V1-->V2", "dark", diagrams.MERMAID_PRIORITY.visible);
      const second = diagrams.requestMermaidDiagram("graph TD; V3-->V4", "dark", diagrams.MERMAID_PRIORITY.visible);
      // One microtask lets both same-tick requests batch, then starts immediately with no setTimeout(0).
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.waiting()).toBe(1);
      expect(fake.calls).toEqual(["graph TD; V3-->V4"]);
      expect(timeoutSpy.mock.calls.some(([, delay]) => delay === 0)).toBe(false);
      fake.finishNext();
      await second.promise;
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.waiting()).toBe(1);
      expect(fake.calls).toEqual(["graph TD; V3-->V4", "graph TD; V1-->V2"]);
      expect(timeoutSpy.mock.calls.some(([, delay]) => delay === 0)).toBe(false);
      fake.finishNext();
      await first.promise;
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("shows a cached diagram immediately without an enter transition when enabled or switched", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const sourceA = "graph TD; CachedA-->B";
    const sourceB = "graph TD; CachedB-->C";
    const ticketA = diagrams.requestMermaidDiagram(sourceA, "dark", diagrams.MERMAID_PRIORITY.visible);
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "ready", svg: svg(300, 150) });
    await ticketA.promise;
    const ticketB = diagrams.requestMermaidDiagram(sourceB, "dark", diagrams.MERMAID_PRIORITY.visible);
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "ready", svg: svg(400, 200) });
    await ticketB.promise;

    const { createMermaidPreview } = await import(
      "../../../packages/ui/src/features/conversation/createMermaidPreview"
    );
    document.documentElement.setAttribute("data-openbot-color-scheme", "dark");

    let cleanup: (() => void) | undefined;
    try {
      const state = createRoot((dispose) => {
        cleanup = dispose;
        const [source, setSource] = createSignal(sourceA);
        const [enabled, setEnabled] = createSignal(false);
        const preview = createMermaidPreview({
          source,
          enabled,
          watched: () => false,
          element: () => undefined,
        });
        return { preview, setSource, setEnabled };
      });
      flush();
      expect(state.preview.shown()).toBeUndefined();
      // Enabling on an already-cached diagram shows it immediately without entering fade-in.
      state.setEnabled(true);
      flush();
      expect(state.preview.shown()?.status).toBe("ready");
      expect(state.preview.entering()).toBe(false);
      expect(state.preview.leaving()).toBeUndefined();
      // Switching to a different cached diagram also skips the enter/leave fade transition.
      state.setSource(sourceB);
      flush();
      expect(state.preview.shown()?.width).toBe(400);
      expect(state.preview.entering()).toBe(false);
      expect(state.preview.leaving()).toBeUndefined();
    } finally {
      cleanup?.();
    }
  });

  it("registers visible IntersectionObserver before near and implies near when visible", async () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const instances: IntersectionObserver[] = [];
    const observedOrder: Array<{ index: number; element: Element }> = [];
    class FakeIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin: string;
      readonly scrollMargin = "0px";
      readonly thresholds = [0];
      readonly #index: number;
      constructor(callback: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        this.#index = callbacks.length;
        this.rootMargin = init?.rootMargin ?? "0px";
        callbacks.push(callback);
        instances.push(this);
      }
      observe(target: Element): void {
        observedOrder.push({ index: this.#index, element: target });
      }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    const previous = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = FakeIntersectionObserver;
    try {
      const { watchDiagramViewport } = await import("../../../packages/ui/src/features/conversation/diagram-viewport");
      const element = document.createElement("div");
      const states: Array<{ near: boolean; visible: boolean }> = [];
      const stop = watchDiagramViewport(element, (state) => states.push(state));
      expect(callbacks).toHaveLength(2);
      expect(observedOrder.map((entry) => entry.index)).toEqual([0, 1]);
      const rect = {
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        top: 0,
        left: 0,
        bottom: 100,
        right: 100,
        toJSON: () => ({}),
      };
      const entry: IntersectionObserverEntry = {
        target: element,
        isIntersecting: true,
        boundingClientRect: rect,
        intersectionRatio: 1,
        intersectionRect: rect,
        rootBounds: rect,
        time: 0,
      };
      const visibleObserver = instances[0];
      const nearObserver = instances[1];
      if (!visibleObserver || !nearObserver) throw new Error("Expected two observers.");
      // Observer 0 is visible; intersecting it sets both visible and near in one notification.
      callbacks[0]?.([entry], visibleObserver);
      expect(states).toEqual([{ near: true, visible: true }]);
      // Observer 1 (near) firing afterward for the same element is a no-op.
      callbacks[1]?.([entry], nearObserver);
      expect(states).toEqual([{ near: true, visible: true }]);
      stop();
    } finally {
      globalThis.IntersectionObserver = previous;
    }
  });
});

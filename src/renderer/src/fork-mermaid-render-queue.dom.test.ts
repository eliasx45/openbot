import type { MermaidRenderRequest, MermaidRenderResult } from "@openbot/contracts/chat-preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type DiagramModule = typeof import("../../../packages/ui/src/features/conversation/mermaid-diagram");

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

  it("shows a diagram that took too long as a failure, and draws it again after Retry", async () => {
    const fake = fakeHost();
    diagrams.setMermaidRenderHost(fake.host);
    const ticket = diagrams.requestMermaidDiagram("graph TD; slow", "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext({ status: "timeout" });
    expect(await ticket.promise).toEqual({ status: "timeout" });
    expect(diagrams.cachedMermaidDiagram("graph TD; slow", "dark")).toEqual({ status: "timeout" });
    diagrams.forgetMermaidDiagram("graph TD; slow", "dark");
    const retry = diagrams.requestMermaidDiagram("graph TD; slow", "dark");
    await until(() => fake.waiting() === 1);
    fake.finishNext();
    expect((await retry.promise).status).toBe("ready");
    expect(fake.calls).toEqual(["graph TD; slow", "graph TD; slow"]);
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
});

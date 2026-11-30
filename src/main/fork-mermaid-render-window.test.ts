// Fork #174 (docs/fork/FEATURES.md): the hidden diagram window must run at normal priority, and a draw counts
// as stuck by the CPU time it used, not by the wall time a busy Mac makes it wait.
import type { MermaidRenderResult } from "@openbot/contracts/chat-preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => {
  const windows: FakeWindow[] = [];
  const draws: Array<{ resolve: (value: MermaidRenderResult) => void }> = [];
  class FakeWindow {
    readonly options: { paintWhenInitiallyHidden?: boolean };
    destroyed = false;
    readonly webContents = {
      setWindowOpenHandler: () => undefined,
      on: () => undefined,
      getOSProcessId: () => 4242,
      executeJavaScript: (code: string): Promise<unknown> => {
        if (code === "globalThis.openbotMermaidReady") return Promise.resolve(true);
        return new Promise<MermaidRenderResult>((resolve) => draws.push({ resolve }));
      },
    };
    constructor(options: { paintWhenInitiallyHidden?: boolean }) {
      this.options = options;
      windows.push(this);
    }
    static getAllWindows(): FakeWindow[] {
      return windows.filter((window) => !window.destroyed);
    }
    loadURL(): Promise<void> {
      return Promise.resolve();
    }
    once(): void {}
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  return { windows, draws, FakeWindow };
});

vi.mock("electron", () => ({
  app: { on: () => undefined, getAppMetrics: () => [] },
  BrowserWindow: electron.FakeWindow,
}));

const { MermaidRenderWindow } = await import("./mermaid-render");

const request = { source: "flowchart LR\n  A --> B", scheme: "dark" as const };
const drawn: MermaidRenderResult = { status: "ready", svg: "<svg></svg>" };

async function settle(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

describe("hidden diagram window (fork #174)", () => {
  let cpuSeconds = 0;
  let renderer: InstanceType<typeof MermaidRenderWindow>;

  beforeEach(() => {
    vi.useFakeTimers();
    electron.windows.length = 0;
    electron.draws.length = 0;
    cpuSeconds = 0;
    renderer = new MermaidRenderWindow({ processCpuSeconds: () => cpuSeconds });
  });

  afterEach(() => {
    renderer.dispose();
    vi.useRealTimers();
  });

  it("keeps its renderer at normal priority, so a busy Mac doesn't starve it", async () => {
    const result = renderer.render(request);
    await vi.waitFor(() => expect(electron.draws).toHaveLength(1));
    expect(electron.windows[0]?.options.paintWhenInitiallyHidden).toBe(true);
    electron.draws[0]?.resolve(drawn);
    expect(await result).toEqual(drawn);
  });

  it("lets a draw finish that waits 10 s for the CPU without using it", async () => {
    const result = renderer.render(request);
    await vi.waitFor(() => expect(electron.draws).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    cpuSeconds += 0.2;
    electron.draws[0]?.resolve(drawn);
    expect(await result).toEqual(drawn);
    expect(electron.windows[0]?.destroyed).toBe(false);
  });

  it("stops a draw that used 6 s of CPU, and closes the stuck window", async () => {
    const result = renderer.render(request);
    await vi.waitFor(() => expect(electron.draws).toHaveLength(1));
    for (let second = 0; second < 7; second += 1) {
      cpuSeconds += 1;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(await result).toEqual({ status: "timeout" });
    expect(electron.windows[0]?.destroyed).toBe(true);
  });

  it("starts a queued diagram's limit when its draw starts, not when it was queued", async () => {
    const first = renderer.render(request);
    const second = renderer.render({ ...request, source: "flowchart LR\n  C --> D" });
    await vi.waitFor(() => expect(electron.draws).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(50_000);
    electron.draws[0]?.resolve(drawn);
    expect(await first).toEqual(drawn);
    await settle();
    await vi.waitFor(() => expect(electron.draws).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(20_000);
    electron.draws[1]?.resolve(drawn);
    expect(await second).toEqual(drawn);
  });

  it("falls back to a 20 s wall limit when the window's CPU time can't be read", async () => {
    renderer.dispose();
    renderer = new MermaidRenderWindow({ processCpuSeconds: () => undefined });
    const result = renderer.render(request);
    await vi.waitFor(() => expect(electron.draws).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(20_500);
    expect(await result).toEqual({ status: "timeout" });
  });
});

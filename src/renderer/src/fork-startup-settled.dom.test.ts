import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StartupModule = typeof import("@openbot/ui/startup-settled");

async function freshModule(): Promise<StartupModule> {
  vi.resetModules();
  return import("@openbot/ui/startup-settled");
}

describe("start-up work that waits for the first chat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs at once (in an idle moment) in a window that never marks its start", async () => {
    const startup = await freshModule();
    const work = vi.fn();
    startup.afterStartupSettled(work);
    await vi.runAllTimersAsync();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("waits while the first chat opens, then runs once it has settled", async () => {
    const startup = await freshModule();
    startup.markStartupPending();
    const work = vi.fn();
    startup.afterStartupSettled(work);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(work).not.toHaveBeenCalled();

    startup.settleStartup();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(work).toHaveBeenCalledTimes(1);

    startup.settleStartup();
    await vi.runAllTimersAsync();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("stops waiting after the fallback when no chat ever opens", async () => {
    const startup = await freshModule();
    startup.markStartupPending(3_000);
    const work = vi.fn();
    startup.afterStartupSettled(work);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(work).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("waits after the first chat until no long task ran for a second", async () => {
    let report: (() => void) | undefined;
    class FakeObserver {
      static supportedEntryTypes = ["longtask"];
      constructor(callback: () => void) {
        report = callback;
      }
      observe() {}
      disconnect() {
        report = undefined;
      }
    }
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    try {
      const startup = await freshModule();
      startup.markStartupPending();
      const work = vi.fn();
      startup.afterStartupSettled(work);
      startup.settleStartup();
      for (let step = 0; step < 6; step += 1) {
        await vi.advanceTimersByTimeAsync(500);
        report?.();
      }
      expect(work).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(800);
      expect(work).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(600);
      expect(work).toHaveBeenCalledTimes(1);
      expect(report).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops cancelled work", async () => {
    const startup = await freshModule();
    startup.markStartupPending();
    const work = vi.fn();
    const cancel = startup.afterStartupSettled(work);
    cancel();
    startup.settleStartup();
    await vi.runAllTimersAsync();
    expect(work).not.toHaveBeenCalled();
  });
});

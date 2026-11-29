import { EventEmitter } from "node:events";
import type { RenderProcessGoneDetails } from "electron";
import { describe, expect, it, vi } from "vitest";
import { guardRenderer, RENDER_FAILURE_LOG_TAG } from "./renderer-guard";

function fakeContents() {
  let answer: (() => void) | null = null;
  const state = { crashed: false };
  return Object.assign(new EventEmitter(), {
    executeJavaScript: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          answer = () => resolve(0);
        }),
    ),
    answer() {
      answer?.();
      answer = null;
    },
    forcefullyCrashRenderer: vi.fn(() => {
      state.crashed = true;
    }),
    isDestroyed: () => false,
    isCrashed: () => state.crashed,
    isLoading: () => false,
    isDevToolsOpened: () => false,
  });
}

function guarded(shown = true) {
  const contents = fakeContents();
  let clock = 0;
  let tick: (() => void) | null = null;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const visible = { shown };
  const guard = guardRenderer({
    name: "test window",
    contents,
    isShown: () => visible.shown,
    isQuitting: () => false,
    logger,
    now: () => clock,
    setInterval: (run) => {
      tick = run;
      const handle = setInterval(() => {}, 1_000_000);
      clearInterval(handle);
      return handle;
    },
    clearInterval: () => {
      tick = null;
    },
    probeIntervalMs: 5_000,
    hangRecoverMs: 20_000,
  });
  const advance = (ms: number) => {
    for (let left = ms; left > 0; left -= 5_000) {
      clock += Math.min(5_000, left);
      tick?.();
    }
  };
  return { contents, guard, logger, advance, visible };
}

describe("renderer guard", () => {
  it("restarts a shown window that does not answer for 20 s", async () => {
    const { contents, advance, logger } = guarded();
    advance(5_000);
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
    advance(15_000);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
    advance(5_000);
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("stopped responding"), expect.anything());
  });

  it("keeps a window that answers, even when it is slow", async () => {
    const { contents, advance } = guarded();
    for (let round = 0; round < 10; round += 1) {
      advance(10_000);
      contents.answer();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it("does not restart a hidden window", () => {
    const { contents, advance, visible } = guarded();
    advance(5_000);
    visible.shown = false;
    advance(60_000);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it("restarts after an unresponsive event that lasts 20 s, and forgets one that ends", () => {
    const first = guarded(false);
    first.contents.emit("unresponsive");
    first.advance(10_000);
    first.contents.emit("responsive");
    first.advance(30_000);
    expect(first.contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
    const second = guarded(false);
    second.contents.emit("unresponsive");
    second.advance(20_000);
    expect(second.contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
  });

  it("logs a renderer that stopped by itself with its reason", () => {
    const { contents, logger } = guarded();
    const details: RenderProcessGoneDetails = { reason: "oom", exitCode: 9 };
    contents.emit("render-process-gone", {}, details);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("renderer stopped"), {
      reason: "oom",
      exitCode: 9,
    });
  });

  it("writes tagged render failures into the log, at most 30 a minute", () => {
    const { contents, logger } = guarded();
    for (let line = 0; line < 40; line += 1)
      contents.emit("console-message", { message: `${RENDER_FAILURE_LOG_TAG} message-block: TypeError` });
    contents.emit("console-message", { message: "unrelated" });
    expect(logger.warn).toHaveBeenCalledTimes(30);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("could not be shown"), {
      detail: "message-block: TypeError",
    });
  });
});

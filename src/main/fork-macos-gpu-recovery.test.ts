import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const appEmitter = new EventEmitter();
const appendSwitch = vi.fn();
const disableHardwareAcceleration = vi.fn();
const relaunch = vi.fn();
const quit = vi.fn();

vi.mock("electron", () => ({
  app: Object.assign(appEmitter, {
    commandLine: { appendSwitch },
    disableHardwareAcceleration,
    relaunch,
    quit,
  }),
  BrowserWindow: {
    getAllWindows: () => [],
  },
}));

describe("configureMacOsGpu (fork #201)", () => {
  beforeEach(() => {
    appEmitter.removeAllListeners();
    appendSwitch.mockReset();
    disableHardwareAcceleration.mockReset();
    relaunch.mockReset();
    quit.mockReset();
    vi.resetModules();
  });

  it("is a no-op on non-darwin platforms", async () => {
    const { configureMacOsGpu } = await import("./macos-gpu-recovery");
    const recovery = configureMacOsGpu({ ownsInstance: true, platform: "win32", argv: ["openbot"] });
    expect(recovery.softwareSession).toBe(false);
    expect(appendSwitch).not.toHaveBeenCalled();
    expect(appEmitter.listenerCount("child-process-gone")).toBe(0);
  });

  it("appends disable-gpu-process-crash-limit and repaints visible windows on GPU crash", async () => {
    const { configureMacOsGpu } = await import("./macos-gpu-recovery");
    const invalidateWindows = vi.fn();
    const scheduled: (() => void)[] = [];
    configureMacOsGpu({
      ownsInstance: true,
      platform: "darwin",
      argv: ["openbot"],
      invalidateWindows,
      scheduleRepaint: (run) => {
        scheduled.push(run);
        return () => {
          scheduled.length = 0;
        };
      },
    });

    expect(appendSwitch).toHaveBeenCalledWith("disable-gpu-process-crash-limit");

    appEmitter.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
    expect(invalidateWindows).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.();
    expect(invalidateWindows).toHaveBeenCalledTimes(1);
  });

  it("requests software restart after repeated GPU crashes on darwin", async () => {
    const { configureMacOsGpu, macOsGpuRelaunchArguments } = await import("./macos-gpu-recovery");
    const whenIdle = vi.fn();
    const now = vi.fn();
    let clock = 1_000;
    const recovery = configureMacOsGpu({
      ownsInstance: true,
      platform: "darwin",
      argv: ["openbot"],
      invalidateWindows: () => undefined,
      scheduleRepaint: () => () => undefined,
      now: () => clock,
    });
    recovery.onSoftwareRestart({ whenIdle, now });

    for (let i = 0; i < 6; i += 1) {
      clock += 1_000;
      appEmitter.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
    }

    expect(whenIdle).toHaveBeenCalledTimes(1);
    expect(macOsGpuRelaunchArguments()).toEqual(["--openbot-software-rendering-session"]);
  });
});

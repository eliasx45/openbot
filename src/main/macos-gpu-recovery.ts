import { createOpenBotLogger } from "@openbot/logging";
import { app, BrowserWindow } from "electron";

const SOFTWARE_SESSION_ARGUMENT = "--openbot-software-rendering-session";
const RESTART_LOOP_LIMIT = 10;
const RESTART_LOOP_WINDOW_MS = 60_000;
const REPEATED_FAILURE_LIMIT = 6;
const REPEATED_FAILURE_WINDOW_MS = 30 * 60_000;
const REPAINT_AFTER_GPU_RECOVERY_MS = 150;

const logger = createOpenBotLogger("macos-gpu");

export interface ConfigureMacOsGpuOptions {
  ownsInstance: boolean;
  platform?: NodeJS.Platform;
  argv?: string[];
  invalidateWindows?: () => void;
  scheduleRepaint?: (run: () => void, delayMs: number) => () => void;
  now?: () => number;
}

interface SoftwareRestart {
  whenIdle: () => void;
  now: () => void;
}

export interface MacOsGpuRecovery {
  softwareSession: boolean;
  onSoftwareRestart(restart: SoftwareRestart): void;
  setSessionEnding(ending: boolean): void;
}

let softwareRestartWanted = false;

export function macOsGpuRelaunchArguments(): string[] {
  return softwareRestartWanted ? [SOFTWARE_SESSION_ARGUMENT] : [];
}

/**
 * Fork (docs/fork/FEATURES.md #201, "macOS GPU stability"):
 * - Disables Chromium's 3-crash permanent black-screen wall (`disable-gpu-process-crash-limit`).
 * - Forces visible BrowserWindows to invalidate/repaint after a GPU process restart so surfaces
 *   do not remain stuck black.
 * - Falls back to software rendering if the GPU process enters a crash loop.
 */
export function configureMacOsGpu(options: ConfigureMacOsGpuOptions): MacOsGpuRecovery {
  const argv = options.argv ?? process.argv;
  const markerIndex = argv.indexOf(SOFTWARE_SESSION_ARGUMENT);
  if (markerIndex > 0) argv.splice(markerIndex, 1);
  const softwareSession = markerIndex > 0;
  let restart: SoftwareRestart | null = null;
  let quitting = false;
  let sessionEnding = false;
  const recovery: MacOsGpuRecovery = {
    softwareSession,
    onSoftwareRestart(handlers) {
      restart = handlers;
      if (softwareRestartWanted) handlers.whenIdle();
    },
    setSessionEnding(ending) {
      sessionEnding = ending;
    },
  };
  if ((options.platform ?? process.platform) !== "darwin") return recovery;

  app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
  if (softwareSession) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch("enable-unsafe-swiftshader");
    logger.warn("The GPU process stopped many times in the previous run, so this run renders on the CPU.");
  }
  if (!options.ownsInstance) return recovery;

  const now = options.now ?? (() => performance.now());
  const invalidateWindows = options.invalidateWindows ?? invalidateVisibleWindows;
  const scheduleRepaint =
    options.scheduleRepaint ??
    ((run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    });
  let cancelPendingRepaint: (() => void) | null = null;

  const clearPendingRepaint = () => {
    cancelPendingRepaint?.();
    cancelPendingRepaint = null;
  };

  app.once("before-quit", () => {
    quitting = true;
    clearPendingRepaint();
  });

  let recentExits = exitWindow(RESTART_LOOP_WINDOW_MS);
  const repeatedExits = exitWindow(REPEATED_FAILURE_WINDOW_MS);

  app.on("child-process-gone", (_event, details) => {
    if (quitting || sessionEnding || details.type !== "GPU" || details.reason === "clean-exit") return;
    const timestamp = now();
    const restartLoop = recentExits(timestamp) >= RESTART_LOOP_LIMIT;
    const repeatedFailure = repeatedExits(timestamp) >= REPEATED_FAILURE_LIMIT;
    const stopped = `The macOS GPU process stopped (${details.reason}, exit code ${details.exitCode}).`;

    if (softwareSession && restartLoop) {
      quitting = true;
      clearPendingRepaint();
      logger.error(`${stopped} It stopped ${RESTART_LOOP_LIMIT} times in 60 s on the CPU too, so OpenBot quits.`);
      app.quit();
      return;
    }

    if (softwareRestartWanted && restartLoop && !softwareSession) {
      quitting = true;
      clearPendingRepaint();
      logger.error(
        `${stopped} It still stops ${RESTART_LOOP_LIMIT} times in 60 s, so OpenBot restarts on the CPU now.`,
      );
      if (restart) {
        restart.now();
        return;
      }
      app.relaunch({ args: [...process.argv.slice(1), SOFTWARE_SESSION_ARGUMENT] });
      app.quit();
      return;
    }

    clearPendingRepaint();
    cancelPendingRepaint = scheduleRepaint(() => {
      cancelPendingRepaint = null;
      if (!quitting && !sessionEnding) invalidateWindows();
    }, REPAINT_AFTER_GPU_RECOVERY_MS);

    if (softwareSession || softwareRestartWanted || !(restartLoop || repeatedFailure)) {
      logger.warn(`${stopped} It starts again and visible windows will repaint.`);
      return;
    }

    softwareRestartWanted = true;
    recentExits = exitWindow(RESTART_LOOP_WINDOW_MS);
    logger.warn(`${stopped} It stops too often, so OpenBot restarts on the CPU when the agents are idle.`);
    restart?.whenIdle();
  });

  return recovery;
}

function invalidateVisibleWindows(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || !window.isVisible()) continue;
    const contents = window.webContents;
    if (!contents.isDestroyed()) contents.invalidate();
  }
}

function exitWindow(windowMs: number): (now: number) => number {
  const exits: number[] = [];
  return (now) => {
    while (exits.length > 0 && now - (exits[0] ?? now) >= windowMs) exits.shift();
    exits.push(now);
    return exits.length;
  };
}

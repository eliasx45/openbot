import { createOpenBotLogger, type Logger } from "@openbot/logging";
import type { RenderProcessGoneDetails } from "electron";

export const RENDERER_PROBE_INTERVAL_MS = 5_000;
export const RENDERER_HANG_RECOVER_MS = 30_000;
export const RENDER_FAILURE_LOG_TAG = "[openbot:render-failure]";
const RENDER_FAILURE_LINE_LIMIT = 400;
const RENDER_FAILURE_LINES_PER_MINUTE = 30;

const defaultLogger = createOpenBotLogger("renderer-guard");

export type GuardEvent = "unresponsive" | "responsive" | "did-finish-load" | "destroyed";
export type GoneListener = (event: unknown, details: RenderProcessGoneDetails) => void;
export type ConsoleListener = (event: { message: string }) => void;

export interface GuardedContents {
  on(event: GuardEvent, listener: () => void): unknown;
  on(event: "render-process-gone", listener: GoneListener): unknown;
  on(event: "console-message", listener: ConsoleListener): unknown;
  off(event: GuardEvent, listener: () => void): unknown;
  off(event: "render-process-gone", listener: GoneListener): unknown;
  off(event: "console-message", listener: ConsoleListener): unknown;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  forcefullyCrashRenderer(): void;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  isLoading(): boolean;
  isDevToolsOpened(): boolean;
}

export interface RendererGuardOptions {
  name: string;
  contents: GuardedContents;
  isShown: () => boolean;
  isQuitting: () => boolean;
  logger?: Pick<Logger, "info" | "warn" | "error">;
  now?: () => number;
  setInterval?: (run: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (timer: ReturnType<typeof setInterval>) => void;
  probeIntervalMs?: number;
  hangRecoverMs?: number;
}

export interface RendererGuard {
  stop: () => void;
  hungSince: () => number | null;
}

export function guardRenderer(options: RendererGuardOptions): RendererGuard {
  const logger = options.logger ?? defaultLogger;
  const now = options.now ?? (() => performance.now());
  const every = options.probeIntervalMs ?? RENDERER_PROBE_INTERVAL_MS;
  const recoverAfter = options.hangRecoverMs ?? RENDERER_HANG_RECOVER_MS;
  const startTimer = options.setInterval ?? ((run, ms) => setInterval(run, ms));
  const stopTimer = options.clearInterval ?? ((timer) => clearInterval(timer));
  const { contents, name } = options;
  let probeSentAt: number | null = null;
  let unresponsiveSince: number | null = null;
  let recovering = false;
  let stopped = false;

  const usable = () => !stopped && !contents.isDestroyed() && !contents.isCrashed();

  const recover = (stalledMs: number, cause: "probe" | "unresponsive") => {
    if (recovering || !usable() || options.isQuitting()) return;
    recovering = true;
    logger.error(`The ${name} stopped responding; it restarts with its saved state.`, { stalledMs, cause });
    try {
      contents.forcefullyCrashRenderer();
    } catch (error) {
      logger.warn(`Could not restart the ${name} after it stopped responding.`, {
        name: error instanceof Error ? error.name : typeof error,
      });
      recovering = false;
    }
  };

  const probe = () => {
    if (!usable() || recovering) return;
    const at = now();
    if (probeSentAt !== null) {
      if (at - probeSentAt >= recoverAfter && options.isShown()) recover(at - probeSentAt, "probe");
      return;
    }
    if (!options.isShown() || contents.isLoading() || contents.isDevToolsOpened()) return;
    probeSentAt = at;
    const sentAt = at;
    contents
      .executeJavaScript("0", false)
      .catch(() => undefined)
      .finally(() => {
        if (probeSentAt !== sentAt) return;
        probeSentAt = null;
        if (recovering) return;
        const waited = now() - sentAt;
        if (waited >= recoverAfter / 2 && !stopped) logger.warn(`The ${name} was busy.`, { busyMs: waited });
      });
  };

  const onUnresponsive = () => {
    if (unresponsiveSince !== null || !usable()) return;
    unresponsiveSince = now();
    logger.warn(`The ${name} is not responding.`);
  };

  const onResponsive = () => {
    if (unresponsiveSince === null) return;
    logger.info(`The ${name} responds again.`, { stalledMs: now() - unresponsiveSince });
    unresponsiveSince = null;
  };

  const onGone: GoneListener = (_event, details) => {
    probeSentAt = null;
    unresponsiveSince = null;
    if (!recovering)
      logger.error(`The ${name} renderer stopped.`, { reason: details.reason, exitCode: details.exitCode });
    recovering = false;
  };

  const onLoaded = () => {
    probeSentAt = null;
    unresponsiveSince = null;
    recovering = false;
  };

  const timer = startTimer(() => {
    probe();
    if (unresponsiveSince !== null && now() - unresponsiveSince >= recoverAfter) {
      recover(now() - unresponsiveSince, "unresponsive");
    }
  }, every);

  let failureMinute = 0;
  let failureLines = 0;
  const onConsole = (event: { message: string }) => {
    if (!event.message.startsWith(RENDER_FAILURE_LOG_TAG)) return;
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== failureMinute) {
      failureMinute = minute;
      failureLines = 0;
    }
    failureLines += 1;
    if (failureLines > RENDER_FAILURE_LINES_PER_MINUTE) return;
    const detail = event.message.slice(RENDER_FAILURE_LOG_TAG.length).trim().slice(0, RENDER_FAILURE_LINE_LIMIT);
    logger.warn(`A part of the ${name} could not be shown.`, { detail });
  };

  contents.on("console-message", onConsole);
  contents.on("unresponsive", onUnresponsive);
  contents.on("responsive", onResponsive);
  contents.on("render-process-gone", onGone);
  contents.on("did-finish-load", onLoaded);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopTimer(timer);
    if (contents.isDestroyed()) return;
    contents.off("console-message", onConsole);
    contents.off("unresponsive", onUnresponsive);
    contents.off("responsive", onResponsive);
    contents.off("render-process-gone", onGone);
    contents.off("did-finish-load", onLoaded);
  };
  contents.on("destroyed", stop);

  return { stop, hungSince: () => unresponsiveSince ?? probeSentAt };
}

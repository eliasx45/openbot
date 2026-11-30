// Fork (docs/fork/FEATURES.md #164): the main window marks its start as pending until its first chat has settled.
// Work the first chat does not need (the completion sound's audio device) waits for that and for the window to go
// quiet. A window that never marks its start (chat windows, helper surfaces, Storybook, the web client) runs that
// work at once, in an idle moment.

const IDLE_TIMEOUT_MS = 1_000;
const QUIET_MS = 1_000;
const QUIET_LIMIT_MS = 10_000;
const QUIET_CHECK_MS = 250;
/** A start that shows no chat (sign-in, setup, a page) stops waiting after this long. */
const STARTUP_SETTLE_FALLBACK_MS = 6_000;

let pendingNow = false;
let markedOnce = false;
let quietReached = false;
let fallback: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<() => void>();

export function markStartupPending(fallbackMs = STARTUP_SETTLE_FALLBACK_MS): void {
  if (pendingNow) return;
  pendingNow = true;
  markedOnce = true;
  fallback = setTimeout(settleStartup, fallbackMs);
}

/** The first chat came into view and settled: start-up ends; waiting work runs once the window is quiet. */
export function settleStartup(): void {
  if (!pendingNow) return;
  pendingNow = false;
  if (fallback !== undefined) clearTimeout(fallback);
  fallback = undefined;
  waitForQuiet(() => {
    quietReached = true;
    const callbacks = [...waiting];
    waiting.clear();
    for (const callback of callbacks) callback();
  });
}

/**
 * After the first chat, the window still draws diagrams, decodes pictures and lays out late rows. Queued start-up
 * work waits until no long task (over 50 ms) ran for QUIET_MS, or QUIET_LIMIT_MS passed.
 */
function waitForQuiet(done: () => void): void {
  const started = Date.now();
  let lastBusy = started;
  let observer: PerformanceObserver | undefined;
  if (typeof PerformanceObserver === "function" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    observer = new PerformanceObserver(() => {
      lastBusy = Date.now();
    });
    observer.observe({ type: "longtask" });
  }
  const check = () => {
    const now = Date.now();
    if (now - lastBusy >= QUIET_MS || now - started >= QUIET_LIMIT_MS) {
      observer?.disconnect();
      done();
    } else setTimeout(check, QUIET_CHECK_MS);
  };
  setTimeout(check, QUIET_CHECK_MS);
}

function idle(callback: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, 0);
  return () => clearTimeout(handle);
}

/**
 * Runs the callback in an idle moment once start-up has settled and the window went quiet (at once, in an idle
 * moment, in a window that never marked its start or after that). Returns a cancel.
 */
export function afterStartupSettled(callback: () => void): () => void {
  let cancelIdle: (() => void) | undefined;
  let cancelled = false;
  const run = () => {
    if (!cancelled) cancelIdle = idle(callback);
  };
  if (!pendingNow && (quietReached || !markedOnce)) {
    run();
  } else {
    waiting.add(run);
  }
  return () => {
    cancelled = true;
    waiting.delete(run);
    cancelIdle?.();
  };
}

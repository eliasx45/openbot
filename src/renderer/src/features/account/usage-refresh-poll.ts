import { createEffect, untrack } from "solid-js";

const USAGE_AUTO_REFRESH_MS = 5 * 60_000;
const USAGE_AUTO_REFRESH_CHECK_MS = 30_000;
// Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): while a reading is stale (offline, timed
// out), read again sooner, backing off, and at once when the network comes back.
const USAGE_RETRY_MS = 30_000;
const USAGE_RETRY_MAX_MS = 4 * 60_000;
const USAGE_ONLINE_SETTLE_MS = 2_000;

export interface UsageRefreshPollOptions {
  target: () => string | null;
  /** Fork: a refresh whose promise answers `false` (stale or failed reading) or fails is retried with backoff. */
  refresh: (target: string) => unknown;
  refreshAtStart: boolean;
  refreshMs?: number;
  checkMs?: number;
  /** Fork: refresh once the network comes back (`online`), after a short settle. */
  refreshWhenOnline?: boolean;
  retryMs?: number;
  retryMaxMs?: number;
  onlineSettleMs?: number;
}

export function usageRetryDelay(failures: number, retryMs = USAGE_RETRY_MS, retryMaxMs = USAGE_RETRY_MAX_MS): number {
  return Math.min(retryMs * 2 ** Math.max(0, failures - 1), retryMaxMs);
}

export function createUsageRefreshPoll(options: UsageRefreshPollOptions) {
  const refreshMs = options.refreshMs ?? USAGE_AUTO_REFRESH_MS;
  const checkMs = options.checkMs ?? USAGE_AUTO_REFRESH_CHECK_MS;
  let lastRefreshAt = 0;
  let failures = 0;
  let retryAt = Number.POSITIVE_INFINITY;
  let run = 0;

  function settle(current: number, fresh: boolean) {
    if (current !== run) return;
    if (fresh) {
      failures = 0;
      retryAt = Number.POSITIVE_INFINITY;
      return;
    }
    failures += 1;
    retryAt = Date.now() + usageRetryDelay(failures, options.retryMs, options.retryMaxMs);
  }

  function refresh(target: string) {
    lastRefreshAt = Date.now();
    const current = ++run;
    const result = options.refresh(target);
    if (result instanceof Promise)
      void result.then(
        (fresh: unknown) => settle(current, fresh !== false),
        () => settle(current, false),
      );
  }

  createEffect(options.target, (target) => {
    if (!target) return;
    const targetKey = target;
    failures = 0;
    retryAt = Number.POSITIVE_INFINITY;
    if (options.refreshAtStart) untrack(() => refresh(targetKey));
    else lastRefreshAt = Date.now();
    function refreshWhenDue() {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastRefreshAt < refreshMs && now < retryAt) return;
      refresh(targetKey);
    }
    let onlineTimer: number | undefined;
    function refreshWhenOnline() {
      window.clearTimeout(onlineTimer);
      onlineTimer = window.setTimeout(() => {
        failures = 0;
        retryAt = Number.POSITIVE_INFINITY;
        if (!document.hidden) refresh(targetKey);
      }, options.onlineSettleMs ?? USAGE_ONLINE_SETTLE_MS);
    }
    const timer = window.setInterval(refreshWhenDue, checkMs);
    document.addEventListener("visibilitychange", refreshWhenDue);
    if (options.refreshWhenOnline) window.addEventListener("online", refreshWhenOnline);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(onlineTimer);
      document.removeEventListener("visibilitychange", refreshWhenDue);
      window.removeEventListener("online", refreshWhenOnline);
      run += 1;
    };
  });
}

import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect, Semaphore } from "effect";

const USAGE_READ_INTERVAL_MS = 4 * 60_000;
const USAGE_RETRY_MS = 5 * 60_000;
const USAGE_RETRY_MAX_MS = 60 * 60_000;
// Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): a read that failed because the network
// is gone or the provider did not answer in time costs the provider nothing, so it is tried again sooner,
// and at once after any other usage read has worked again (the network is back).
const USAGE_NETWORK_RETRY_MS = 30_000;
const USAGE_NETWORK_RETRY_MAX_MS = USAGE_READ_INTERVAL_MS;

let lastReadWorkedAt = 0;

const NETWORK_FAILURE =
  /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE|socket hang up|network|fetch failed|offline|getaddrinfo|connection (?:closed|reset|refused)/i;

/** Fork: true when a usage read failed because of the network or a timeout, not because the provider refused. */
export function isNetworkUsageFailure(error: unknown, depth = 0): boolean {
  if (depth > 6 || error === null || error === undefined) return false;
  if (typeof error === "string") return NETWORK_FAILURE.test(error);
  if (!isDynamicRecord(error)) return false;
  for (const value of [error._tag, error.name, error.code, error.message])
    if (typeof value === "string" && NETWORK_FAILURE.test(value)) return true;
  return isNetworkUsageFailure(error.cause, depth + 1);
}

export class UsageReadGate {
  #nextReadAt = 0;
  #readAt = 0;
  #failures = 0;
  #failedAt = 0;
  #networkFailure = false;
  #generation = 0;
  readonly #lock = Semaphore.makeUnsafe(1);

  /** Fork: the last read failed, so a kept reading is the last known one, not a fresh one. */
  get failing(): boolean {
    return this.#failures > 0;
  }

  /** Fork: the last read failed because of the network or a timeout. */
  get offline(): boolean {
    return this.#failures > 0 && this.#networkFailure;
  }

  get readAt(): number {
    return this.#readAt;
  }

  run<A, E, R>(options: {
    read: Effect.Effect<A, E, R>;
    kept: () => A;
    stale?: (readAt: number) => boolean;
  }): Effect.Effect<A, E, R> {
    return this.#lock.withPermit(
      Effect.suspend(() => {
        const due =
          Date.now() >= this.#nextReadAt ||
          (this.#failures === 0 && options.stale?.(this.#readAt) === true) ||
          this.#networkBack();
        if (!due) return Effect.succeed(options.kept());
        const generation = this.#generation;
        const startedAt = Date.now();
        return options.read.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (generation === this.#generation) this.succeeded(startedAt);
            }),
          ),
          Effect.tapError((error) => Effect.sync(() => this.#failed(generation, error))),
        );
      }),
    );
  }

  unlessWaiting<A, E, R>(options: { read: Effect.Effect<A, E, R>; waiting: () => A }): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      if (this.#failures > 0 && Date.now() < this.#nextReadAt && !this.#networkBack())
        return Effect.succeed(options.waiting());
      const generation = this.#generation;
      return options.read.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (generation !== this.#generation) return;
            this.#failures = 0;
            this.#networkFailure = false;
            lastReadWorkedAt = Date.now();
          }),
        ),
        Effect.tapError((error) => Effect.sync(() => this.#failed(generation, error))),
      );
    });
  }

  #networkBack(): boolean {
    return this.#failures > 0 && this.#networkFailure && lastReadWorkedAt > this.#failedAt;
  }

  #failed(generation: number, error?: unknown): void {
    if (generation !== this.#generation) return;
    this.#failures += 1;
    this.#failedAt = Date.now();
    this.#networkFailure = isNetworkUsageFailure(error);
    const [base, max] = this.#networkFailure
      ? [USAGE_NETWORK_RETRY_MS, USAGE_NETWORK_RETRY_MAX_MS]
      : [USAGE_RETRY_MS, USAGE_RETRY_MAX_MS];
    this.#nextReadAt = Date.now() + Math.min(base * 2 ** (this.#failures - 1), max);
  }

  succeeded(startedAt = Date.now()): void {
    this.#failures = 0;
    this.#networkFailure = false;
    this.#readAt = startedAt;
    this.#nextReadAt = Date.now() + USAGE_READ_INTERVAL_MS;
    lastReadWorkedAt = Date.now();
  }

  reset(): void {
    this.#generation += 1;
    this.#failures = 0;
    this.#networkFailure = false;
    this.#readAt = 0;
    this.#nextReadAt = 0;
  }
}

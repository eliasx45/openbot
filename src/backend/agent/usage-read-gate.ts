import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect, Semaphore } from "effect";
import type { ModelAccountUsage } from "./account-usage";

const USAGE_READ_INTERVAL_MS = 4 * 60_000;
const USAGE_ASKED_READ_INTERVAL_MS = 60_000;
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
const USAGE_SOON_RETRY_MS = 60_000;
const USAGE_SOON_RETRY_MAX_MS = USAGE_READ_INTERVAL_MS;

export class UsageReadGate {
  #nextReadAt = 0;
  #readAt = 0;
  #observedAt = 0;
  #askedAt = 0;
  #failures = 0;
  #failedAt = 0;
  #networkFailure = false;
  #generation = 0;
  #failureGeneration = 0;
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

  get waitsAfterFailure(): boolean {
    return this.#failures > 0 && Date.now() < this.#nextReadAt;
  }

  recordReading(): void {
    this.#observedAt = Date.now();
  }

  hasRecentReading(): boolean {
    const age = Date.now() - this.#observedAt;
    return this.#observedAt > 0 && age >= 0 && age <= 10 * 60_000;
  }

  run<A, E, R>(options: {
    read: Effect.Effect<A, E, R>;
    kept: () => A;
    stale?: (readAt: number) => boolean;
    retriesSoon?: (error: E) => boolean;
    startsNoWait?: (error: E) => boolean;
    asked?: boolean;
  }): Effect.Effect<A, E, R> {
    return this.#lock.withPermit(
      Effect.suspend(() => {
        const due =
          Date.now() >= this.#nextReadAt ||
          this.#networkBack() ||
          (this.#failures === 0 &&
            (options.stale?.(this.#readAt) === true || (options.asked === true && this.#askedReadIsDue())));
        if (!due) return Effect.succeed(options.kept());
        if (options.asked) this.#askedAt = Date.now();
        const generation = this.#generation;
        const failureGeneration = this.#failureGeneration;
        const startedAt = Date.now();
        return options.read.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (generation === this.#generation) this.succeeded(startedAt);
            }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (options.startsNoWait?.(error)) {
                if (this.#failures === 0) this.#nextReadAt = 0;
                return;
              }
              this.#failed(generation, failureGeneration, options.retriesSoon?.(error) === true, error);
            }),
          ),
        );
      }),
    );
  }

  unlessWaiting<A, E, R>(options: {
    read: Effect.Effect<A, E, R>;
    waiting: () => A;
    retriesSoon?: (error: E) => boolean;
    startsNoWait?: (error: E) => boolean;
  }): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      if (this.#failures > 0 && Date.now() < this.#nextReadAt && !this.#networkBack())
        return Effect.succeed(options.waiting());
      const generation = this.#generation;
      const failureGeneration = this.#failureGeneration;
      return options.read.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (generation !== this.#generation) return;
            this.#failures = 0;
            this.#networkFailure = false;
            lastReadWorkedAt = Date.now();
          }),
        ),
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (options.startsNoWait?.(error)) return;
            this.#failed(generation, failureGeneration, options.retriesSoon?.(error) === true, error);
          }),
        ),
      );
    });
  }

  #networkBack(): boolean {
    return this.#failures > 0 && this.#networkFailure && lastReadWorkedAt > this.#failedAt;
  }

  endFailureWait(): void {
    this.#failureGeneration += 1;
    if (this.#failures === 0) return;
    this.#failures = 0;
    this.#nextReadAt = 0;
  }

  #askedReadIsDue(): boolean {
    return Date.now() - Math.max(this.#observedAt, this.#askedAt) >= USAGE_ASKED_READ_INTERVAL_MS;
  }

  #failed(generation: number, failureGeneration: number, soon: boolean, error: unknown): void {
    if (generation !== this.#generation || failureGeneration !== this.#failureGeneration) return;
    this.#failures += 1;
    this.#failedAt = Date.now();
    this.#networkFailure = isNetworkUsageFailure(error);
    const [first, max] = this.#networkFailure
      ? [USAGE_NETWORK_RETRY_MS, USAGE_NETWORK_RETRY_MAX_MS]
      : soon
        ? [USAGE_SOON_RETRY_MS, USAGE_SOON_RETRY_MAX_MS]
        : [USAGE_RETRY_MS, USAGE_RETRY_MAX_MS];
    this.#nextReadAt = Date.now() + Math.min(first * 2 ** (this.#failures - 1), max);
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
    this.#observedAt = 0;
    this.#askedAt = 0;
    this.#nextReadAt = 0;
  }
}

export class PacedUsageReads {
  readonly #reads = new Map<string, { gate: UsageReadGate; usage: ModelAccountUsage }>();

  run<E, R>(key: string, read: Effect.Effect<ModelAccountUsage, E, R>): Effect.Effect<ModelAccountUsage, E, R> {
    return Effect.suspend(() => {
      const paced = this.#reads.get(key) ?? { gate: new UsageReadGate(), usage: { limits: [] } };
      this.#reads.set(key, paced);
      return paced.gate.run({
        read: read.pipe(
          Effect.tap((usage) =>
            Effect.sync(() => {
              paced.usage = usage;
            }),
          ),
          Effect.tapError(() =>
            Effect.sync(() => {
              paced.usage = { limits: [] };
            }),
          ),
        ),
        kept: () => structuredClone(paced.usage),
      });
    });
  }

  forget(prefix: string): void {
    for (const key of [...this.#reads.keys()]) if (key.startsWith(prefix)) this.#reads.delete(key);
  }
}

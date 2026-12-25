import { Effect } from "effect";

const SYSTEM_SLEEP_MIN_MS = 1_000;

export function sleepMeasuringSystemSleep(ms: number): Effect.Effect<number> {
  return Effect.suspend(() => {
    const startedAt = Date.now();
    return Effect.sleep(ms).pipe(Effect.map(() => Date.now() - startedAt - ms));
  });
}

export function skipSystemSleep(at: number, asleepMs: number): number {
  return asleepMs < SYSTEM_SLEEP_MIN_MS ? at : Math.min(Date.now(), at + asleepMs);
}

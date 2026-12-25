import { Context, Effect } from "effect";

export const CheckingLiveCredential = Context.Reference<boolean>("openbot/CheckingLiveCredential", {
  defaultValue: () => false,
});

export const LIVE_CREDENTIAL_READ_LIMIT = "10 seconds";

export interface LiveCheckSteps {
  readonly steps: string[];
}

export const LiveCheckTrace = Context.Reference<LiveCheckSteps | null>("openbot/LiveCheckTrace", {
  defaultValue: () => null,
});

export function noteLiveCheck(step: string): Effect.Effect<void> {
  return Effect.gen(function* () {
    const trace = yield* LiveCheckTrace;
    if (trace) trace.steps.push(step);
  });
}

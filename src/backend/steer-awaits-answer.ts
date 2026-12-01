import { sourceText } from "@openbot/i18n/source";

// Fork (docs/fork/FEATURES.md #TBD, "A message steers in once a silent turn answers"): a provider that steers
// by a second prompt (Antigravity, Devin) can only take a steer once the turn has shown its first update. The
// quick steer try waits 10 s for it (a teammate's send waits on the result); when the model is still silent, it
// fails with this error, and the queue keeps the message "Steering in" and tries once more, without the 10 s
// limit, in the background. 1 Dec 2026: Kizaru (Gemini 4 Neon high) was silent for 48 s, and Devin's message
// sat as "Not steered" until the turn ended.

/** The `turn/steer` parameter of that background try: wait for the first update as long as the turn lasts. */
export const STEER_WAITS_FOR_FIRST_UPDATE = "waitsForFirstUpdate";

export class SteerAwaitsAnswerError extends Error {
  override readonly name = "SteerAwaitsAnswerError";

  constructor() {
    super(sourceText("error.backend.steerTurnChanged"));
  }
}

/** True when the failure (or a cause it wraps) is a steer that came before the turn's first update. */
export function steerAwaitsAnswer(failure: unknown): boolean {
  let current: unknown = failure;
  for (let depth = 0; depth < 6 && current !== null && typeof current === "object"; depth += 1) {
    if (current instanceof SteerAwaitsAnswerError) return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
}

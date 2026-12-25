import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Schema, Semaphore } from "effect";

const logger = createOpenBotLogger("provider-runtime");

const FETCH_TIMEOUT_MS = 5_000;
const FRESH_FOR_MS = 60 * 60 * 1_000;
const RETRY_AFTER_MS = 5 * 60 * 1_000;

const PublicList = Schema.Struct({ data: Schema.Array(Schema.Unknown) });

interface OpenRouterPublicListOptions<Value> {
  url: string;
  empty: Value;
  parse: (entries: readonly unknown[]) => Value;
  failureText: string;
}

export function openRouterPublicList<Value>({ url, empty, parse, failureText }: OpenRouterPublicListOptions<Value>) {
  let last = empty;
  let freshUntil = Number.NEGATIVE_INFINITY;
  const oneRead = Semaphore.makeUnsafe(1);
  const read = Effect.fn("OpenRouterPublicList.read")(
    function* () {
      if (Date.now() < freshUntil) return last;
      const body = yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetch(url, { signal, headers: { accept: "application/json" } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return await response.json();
        },
        catch: (cause) => cause,
      }).pipe(Effect.timeout(FETCH_TIMEOUT_MS));
      const { data } = yield* Schema.decodeUnknownEffect(PublicList)(body);
      last = parse(data);
      freshUntil = Date.now() + FRESH_FOR_MS;
      return last;
    },
    Effect.catch((cause) => {
      freshUntil = Date.now() + RETRY_AFTER_MS;
      logger.warn(failureText, { error: String(cause) });
      return Effect.succeed(last);
    }),
  );
  return {
    last: () => last,
    read: () => oneRead.withPermits(1)(read()),
    refresh: () => oneRead.withPermitsIfAvailable(1)(read()),
  };
}

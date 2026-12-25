import { Effect } from "effect";
import type { CustomProviderConfig } from "../backend/opencode-config";
import { probeModels } from "./model-server-probe";
import { OllamaUnknown, ollamaCapabilities, ollamaHeaders, ollamaRoot } from "./ollama-capabilities";

const REASONING_PROBE_TIMEOUT_MS = 3_000;

export const MODEL_REASONING_RETRY_WAITS_MS = [0, 5_000, 20_000, 60_000] as const;

const UNREACHABLE = "unreachable" as const;

type EndpointEfforts = NonNullable<CustomProviderConfig["endpointEfforts"]>;

const NO_EFFORTS: EndpointEfforts = new Map();

export type ReasoningProbe = (
  target: Pick<CustomProviderConfig, "baseUrl" | "apiKey" | "headers">,
  models: readonly string[],
) => Effect.Effect<EndpointEfforts | null | typeof UNREACHABLE>;

const ollamaEfforts = Effect.fn("ModelReasoningProbe.ollamaEfforts")(function* (
  root: string,
  headers: Headers,
  models: readonly string[],
): Effect.fn.Return<EndpointEfforts | null, OllamaUnknown> {
  const found = yield* ollamaCapabilities(root, headers, models);
  return (
    found && new Map([...found].flatMap(([model, shown]) => (shown.includes("thinking") ? [] : [[model, []] as const])))
  );
});

const listedEfforts = Effect.fn("ModelReasoningProbe.listedEfforts")(function* (
  target: Parameters<ReasoningProbe>[0],
  models: readonly string[],
): Effect.fn.Return<EndpointEfforts | null, OllamaUnknown> {
  const listed = yield* probeModels(target, REASONING_PROBE_TIMEOUT_MS, new Set(models)).pipe(
    Effect.mapError(
      (error) =>
        new OllamaUnknown({
          unreachable: error._tag === "ModelServerUnavailable" || error._tag === "ModelServerTimeout",
        }),
    ),
  );
  const efforts = new Map(
    listed.flatMap(({ id, reasoningEfforts }) =>
      reasoningEfforts ? [[id, reasoningEfforts.filter((effort) => effort !== "none")] as const] : [],
    ),
  );
  return efforts.size > 0 ? efforts : null;
});

const probeEndpointEfforts: ReasoningProbe = Effect.fn("ModelReasoningProbe.probe")(function* (target, models) {
  const root = ollamaRoot(target.baseUrl);
  return yield* Effect.gen(function* () {
    const headers = yield* Effect.try({
      try: () => ollamaHeaders(target),
      catch: () => new OllamaUnknown({ unreachable: false }),
    });
    const ollama =
      root === null
        ? null
        : yield* ollamaEfforts(root, headers, models).pipe(
            Effect.catch((unknown) => (unknown.unreachable ? Effect.fail(unknown) : Effect.succeed(null))),
          );
    return ollama ?? (yield* listedEfforts(target, models));
  }).pipe(
    Effect.catch((unknown) => Effect.succeed(unknown.unreachable ? UNREACHABLE : null)),
    Effect.timeoutOrElse({ duration: REASONING_PROBE_TIMEOUT_MS, orElse: () => Effect.succeed(UNREACHABLE) }),
  );
});

export interface ModelReasoningSupport {
  configs(): readonly CustomProviderConfig[];
  refresh(): Effect.Effect<{ changed: boolean; unreachable: boolean }>;
}

export function createModelReasoningSupport(
  source: () => readonly CustomProviderConfig[],
  probe: ReasoningProbe = probeEndpointEfforts,
): ModelReasoningSupport {
  let known = new Map<string, EndpointEfforts>();
  let latest = 0;
  const key = (provider: CustomProviderConfig) => `${provider.id}\n${provider.baseUrl}`;
  const comparable = (efforts: ReadonlyMap<string, EndpointEfforts>) =>
    JSON.stringify([...efforts].map(([id, models]) => [id, [...models].sort()]).sort());
  return {
    configs: () =>
      source().map((provider) => {
        const endpointEfforts = known.get(key(provider));
        return endpointEfforts ? { ...provider, endpointEfforts } : provider;
      }),
    refresh: Effect.fn("ModelReasoningSupport.refresh")(function* () {
      latest += 1;
      const run = latest;
      let unreachable = false;
      const answers = yield* Effect.forEach(
        source().filter((provider) => (provider.harness ?? "opencode") === "opencode"),
        (provider) => {
          const models = provider.models.filter((model) => model.reasoningEfforts === undefined).map(({ id }) => id);
          const answer = models.length > 0 ? probe(provider, models) : Effect.succeed(NO_EFFORTS);
          return answer.pipe(
            Effect.map((efforts) => {
              if (efforts === UNREACHABLE) unreachable = true;
              const answered = efforts === UNREACHABLE || efforts === null ? known.get(key(provider)) : efforts;
              return [key(provider), answered ?? NO_EFFORTS] as const;
            }),
          );
        },
        { concurrency: "unbounded" },
      );
      if (run !== latest) return { changed: false, unreachable: false };
      const next = new Map(answers.filter(([, efforts]) => efforts.size > 0));
      const changed = comparable(next) !== comparable(known);
      known = next;
      return { changed, unreachable };
    }),
  };
}

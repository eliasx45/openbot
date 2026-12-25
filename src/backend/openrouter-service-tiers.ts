import { type Effect, Option, Schema } from "effect";
import { openRouterPublicList } from "./openrouter-public-list";

const OPENROUTER_TIER_ENDPOINTS_URL = "https://openrouter.ai/api/v1/endpoints/zdr";

export const OPENROUTER_SERVICE_TIERS = ["fast", "ultrafast"] as const;
export type OpenRouterServiceTier = (typeof OPENROUTER_SERVICE_TIERS)[number];

export function isOpenRouterServiceTier(value: unknown): value is OpenRouterServiceTier {
  return OPENROUTER_SERVICE_TIERS.some((tier) => tier === value);
}

interface ModelServiceTier {
  readonly id: OpenRouterServiceTier;
  readonly name: OpenRouterServiceTier;
}

export type ModelServiceTiers = ReadonlyMap<string, readonly ModelServiceTier[]>;

const Endpoint = Schema.Struct({
  model_id: Schema.String,
  service_tier: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodeEndpoint = Schema.decodeUnknownOption(Endpoint);

const ENDPOINT_TIERS: Readonly<Record<string, OpenRouterServiceTier>> = { priority: "fast", ultrafast: "ultrafast" };

function tiersByModel(entries: readonly unknown[]): ModelServiceTiers {
  const found = new Map<string, Set<OpenRouterServiceTier>>();
  for (const entry of entries) {
    const endpoint = decodeEndpoint(entry);
    if (Option.isNone(endpoint)) continue;
    const { model_id: model, service_tier: endpointTier } = endpoint.value;
    const tier = endpointTier ? ENDPOINT_TIERS[endpointTier] : undefined;
    if (!tier) continue;
    const tiers = found.get(model) ?? new Set();
    tiers.add(tier);
    found.set(model, tiers);
  }
  const result = new Map<string, readonly ModelServiceTier[]>();
  for (const [model, tiers] of found)
    if (tiers.has("fast"))
      result.set(
        model,
        OPENROUTER_SERVICE_TIERS.filter((tier) => tiers.has(tier)).map((tier) => ({ id: tier, name: tier })),
      );
  return result;
}

export function openRouterServiceTiers(url = OPENROUTER_TIER_ENDPOINTS_URL): () => Effect.Effect<ModelServiceTiers> {
  return openRouterPublicList<ModelServiceTiers>({
    url,
    empty: new Map(),
    parse: tiersByModel,
    failureText: "OpenRouter's speed tiers could not be read.",
  }).read;
}

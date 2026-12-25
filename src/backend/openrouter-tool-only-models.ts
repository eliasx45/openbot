import { Effect, Option, Schema } from "effect";
import { openRouterPublicList } from "./openrouter-public-list";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const TOOL_ONLY_PARAMETERS: ReadonlySet<string> = new Set(["tools", "tool_choice", "max_tokens"]);

const ListedModel = Schema.Struct({
  id: Schema.String,
  supported_parameters: Schema.Array(Schema.String),
});

const decodeListedModel = Schema.decodeUnknownOption(ListedModel);

function toolOnlyIds(entries: readonly unknown[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    const model = decodeListedModel(entry);
    if (Option.isNone(model)) continue;
    const parameters = model.value.supported_parameters;
    if (parameters.includes("tools") && parameters.every((parameter) => TOOL_ONLY_PARAMETERS.has(parameter)))
      ids.add(model.value.id);
  }
  return ids;
}

export function openRouterToolOnlyModels(url = OPENROUTER_MODELS_URL): () => Effect.Effect<ReadonlySet<string>> {
  const list = openRouterPublicList<ReadonlySet<string>>({
    url,
    empty: new Set(),
    parse: toolOnlyIds,
    failureText: "OpenRouter's model capabilities could not be read.",
  });
  let readOnce = false;
  return () =>
    Effect.gen(function* () {
      if (!readOnce) {
        const ids = yield* list.read();
        readOnce = true;
        return ids;
      }
      yield* Effect.forkDetach(list.refresh());
      return list.last();
    });
}

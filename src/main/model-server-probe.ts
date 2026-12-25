import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { CustomProviderHeader, CustomProviderInputKind, DetectedModel } from "@openbot/contracts/ipc";
import {
  CUSTOM_PROVIDER_INPUT_KINDS,
  CUSTOM_PROVIDER_REASONING_EFFORTS,
  isCustomProviderContextWindow,
  isCustomProviderMaxOutput,
  PROVIDER_DETECTION_LIMITS,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { readLimitedBody } from "../backend/limited-body";
import { ollamaCapabilities, ollamaHeaders, ollamaRoot } from "./ollama-capabilities";

const MODEL_LIST_BODY_LIMIT = 1024 * 1024;

const OLLAMA_SHOW_MARGIN_MS = 100;

interface ModelServerTarget {
  baseUrl: string;
  apiKey: string | null;
  headers: readonly CustomProviderHeader[];
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "?";
  }
}

function endpointUrl(baseUrl: string, path: "models" | "chat/completions"): URL {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path}`;
  return url;
}

function requestHeaders(target: ModelServerTarget): Headers {
  const headers = new Headers({ Accept: "application/json" });
  for (const header of target.headers) headers.set(header.name, header.value);
  if (target.apiKey) headers.set("Authorization", `Bearer ${target.apiKey}`);
  return headers;
}

class ModelServerUnavailable extends Schema.TaggedError<ModelServerUnavailable>()("ModelServerUnavailable", {
  message: Schema.String,
}) {}

class ModelServerTimeout extends Schema.TaggedError<ModelServerTimeout>()("ModelServerTimeout", {
  message: Schema.String,
}) {}

class ModelServerRejected extends Schema.TaggedError<ModelServerRejected>()("ModelServerRejected", {
  message: Schema.String,
}) {}

class ModelListNotFound extends Schema.TaggedError<ModelListNotFound>()("ModelListNotFound", {
  message: Schema.String,
}) {}

class InvalidModelList extends Schema.TaggedError<InvalidModelList>()("InvalidModelList", {
  message: Schema.String,
}) {}

class ModelListTooLarge extends Schema.TaggedError<ModelListTooLarge>()("ModelListTooLarge", {
  message: Schema.String,
}) {}

export type ProbeError =
  | ModelServerUnavailable
  | ModelServerTimeout
  | ModelServerRejected
  | ModelListNotFound
  | InvalidModelList
  | ModelListTooLarge;

const ModelListEnvelope = Schema.Struct({ data: Schema.Array(Schema.Unknown) });

export const probeModels = Effect.fn("ModelServerProbe.probe")(function* (
  target: ModelServerTarget,
  timeoutMs: number,
  wanted?: ReadonlySet<string>,
): Effect.fn.Return<DetectedModel[], ProbeError> {
  const host = hostOf(target.baseUrl);
  const url = yield* Effect.try({
    try: () => endpointUrl(target.baseUrl, "models"),
    catch: () => new ModelServerRejected({ message: sourceText("error.provider.baseUrlInvalid") }),
  });
  const headers = requestHeaders(target);
  const unavailable = () =>
    new ModelServerUnavailable({ message: sourceText("error.provider.discoveryUnreachable", { host }) });
  const startedAt = yield* Clock.currentTimeMillis;
  const models = yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.gen(function* () {
        const response = yield* Effect.tryPromise({
          try: () => fetch(url, { method: "GET", headers, redirect: "manual", signal: controller.signal }),
          catch: unavailable,
        });
        if (response.status >= 300 && response.status < 400) {
          return yield* new ModelServerRejected({ message: sourceText("error.provider.discoveryRedirect", { host }) });
        }
        if (response.status === 401 || response.status === 403) {
          return yield* new ModelServerRejected({ message: sourceText("error.provider.discoveryRefused", { host }) });
        }
        if (response.status === 404) {
          return yield* new ModelListNotFound({
            message: sourceText("error.provider.discoveryHttp", { host, status: String(response.status) }),
          });
        }
        if (!response.ok) {
          return yield* new ModelServerRejected({
            message: sourceText("error.provider.discoveryHttp", { host, status: String(response.status) }),
          });
        }
        const text = yield* readLimited(response, host);
        const parsed = yield* Effect.try({
          try: (): unknown => JSON.parse(text),
          catch: () => new InvalidModelList({ message: sourceText("error.provider.discoveryInvalid", { host }) }),
        });
        const envelope = yield* Schema.decodeUnknownEffect(ModelListEnvelope)(parsed).pipe(
          Effect.mapError(
            () => new InvalidModelList({ message: sourceText("error.provider.discoveryInvalid", { host }) }),
          ),
        );
        return parseModelList(envelope.data, wanted);
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () =>
            Effect.fail(new ModelServerTimeout({ message: sourceText("error.provider.discoveryTimeout", { host }) })),
        }),
      ),
    (controller) => Effect.sync(() => controller.abort()),
  );
  return wanted ? models : yield* withOllamaInputs(target, models, startedAt + timeoutMs);
});

type ChatRoute = "answers" | "missing" | "unknown";

const probeChatRoute = Effect.fn("ModelServerProbe.chatRoute")(function* (
  target: ModelServerTarget,
  timeoutMs: number,
): Effect.fn.Return<ChatRoute> {
  const headers = requestHeaders(target);
  headers.set("Content-Type", "application/json");
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.tryPromise(() =>
        fetch(endpointUrl(target.baseUrl, "chat/completions"), {
          method: "POST",
          headers,
          body: "{}",
          redirect: "manual",
          signal: controller.signal,
        }),
      ).pipe(
        Effect.map(({ status }): ChatRoute => (status === 404 || status === 405 ? "missing" : "answers")),
        Effect.timeoutOrElse({
          duration: Math.max(0, timeoutMs),
          orElse: () => Effect.succeed<ChatRoute>("unknown"),
        }),
        Effect.orElseSucceed(() => "unknown" as const),
      ),
    (controller) => Effect.sync(() => controller.abort()),
  );
});

function ollamaInputs(capabilities: readonly string[]): CustomProviderInputKind[] {
  return capabilities.includes("vision") ? ["image"] : [];
}

const withOllamaInputs = Effect.fn("ModelServerProbe.ollamaInputs")(function* (
  target: ModelServerTarget,
  models: DetectedModel[],
  deadline: number,
) {
  const unknown = models.filter((model) => model.inputs === undefined).map(({ id }) => id);
  const left = deadline - (yield* Clock.currentTimeMillis);
  const root = ollamaRoot(target.baseUrl);
  if (root === null || unknown.length === 0 || left <= OLLAMA_SHOW_MARGIN_MS) return models;
  const found = yield* ollamaCapabilities(root, ollamaHeaders(target), unknown, deadline - OLLAMA_SHOW_MARGIN_MS).pipe(
    Effect.timeoutOrElse({ duration: left, orElse: () => Effect.succeed(null) }),
    Effect.orElseSucceed(() => null),
  );
  if (found === null) return models;
  return models.map((model) => {
    const capabilities = found.get(model.id);
    return model.inputs === undefined && capabilities ? { ...model, inputs: ollamaInputs(capabilities) } : model;
  });
});

export class ModelServerProbe extends Context.Service<
  ModelServerProbe,
  {
    probe(target: ModelServerTarget, timeoutMs: number): Effect.Effect<DetectedModel[], ProbeError>;
    chatRoute(target: ModelServerTarget, timeoutMs: number): Effect.Effect<ChatRoute>;
  }
>()("openbot/main/ModelServerProbe") {
  static readonly layer = Layer.succeed(ModelServerProbe, { probe: probeModels, chatRoute: probeChatRoute });
}

const readLimited = Effect.fn("ModelServerProbe.readLimited")(function* (response: Response, host: string) {
  const body = yield* readLimitedBody(response, MODEL_LIST_BODY_LIMIT, (reason) =>
    reason === "too-large"
      ? new ModelListTooLarge({ message: sourceText("error.provider.discoveryTooLarge", { host }) })
      : new ModelServerUnavailable({ message: sourceText("error.provider.discoveryUnreachable", { host }) }),
  );
  return body.toString("utf8");
});

function parseModelList(entries: readonly unknown[], wanted: ReadonlySet<string> | undefined): DetectedModel[] {
  const seen = new Set<string>();
  const answeringWithText: DetectedModel[] = [];
  const others: DetectedModel[] = [];
  for (const entry of entries) {
    if (!isDynamicRecord(entry) || !isString(entry.id)) continue;
    const id = entry.id.trim();
    if (!id || id.length > INPUT_LIMITS.identifier || seen.has(id) || wanted?.has(id) === false) continue;
    seen.add(id);
    (answersWithText(entry) ? answeringWithText : others).push({ id, ...modelDetails(entry) });
  }
  return [...answeringWithText, ...others].slice(0, PROVIDER_DETECTION_LIMITS.models);
}

function answersWithText(entry: DynamicRecord): boolean {
  const listed = [
    isDynamicRecord(entry.modalities) ? entry.modalities.output : undefined,
    isDynamicRecord(entry.architecture) ? entry.architecture.output_modalities : undefined,
  ].find(Array.isArray);
  return (
    !Array.isArray(listed) ||
    listed.length === 0 ||
    listed.some((kind) => isString(kind) && kind.toLowerCase() === "text")
  );
}

const LISTED_INPUT_KINDS: ReadonlyMap<string, CustomProviderInputKind> = new Map([
  ["image", "image"],
  ["pdf", "pdf"],
  ["file", "pdf"],
]);

function listedInputs(entry: DynamicRecord): CustomProviderInputKind[] | undefined {
  const listed = [
    isDynamicRecord(entry.modalities) ? entry.modalities.input : undefined,
    isDynamicRecord(entry.architecture) ? entry.architecture.input_modalities : undefined,
  ].find(Array.isArray);
  if (Array.isArray(listed)) {
    return CUSTOM_PROVIDER_INPUT_KINDS.filter((kind) =>
      listed.some((name) => isString(name) && LISTED_INPUT_KINDS.get(name) === kind),
    );
  }
  if (entry.supports_image_input === true) return ["image"];
  if (entry.supports_image_input === false) return [];
  return undefined;
}

function modelDetails(entry: DynamicRecord): Omit<DetectedModel, "id"> {
  const limit = isDynamicRecord(entry.limit) ? entry.limit : {};
  const topProvider = isDynamicRecord(entry.top_provider) ? entry.top_provider : {};
  const contextWindow = [limit.context, entry.context_length, entry.max_model_len].find(isCustomProviderContextWindow);
  const maxOutput = [limit.output, topProvider.max_completion_tokens].find(isCustomProviderMaxOutput);
  const inputs = listedInputs(entry);
  const reasoning = isDynamicRecord(entry.reasoning) ? entry.reasoning : {};
  const listedEfforts = [reasoning.supported_efforts, entry.reasoning_efforts].find(Array.isArray);
  const reasoningEfforts = Array.isArray(listedEfforts)
    ? CUSTOM_PROVIDER_REASONING_EFFORTS.filter((effort) => listedEfforts.includes(effort))
    : [];
  return {
    ...(inputs ? { inputs } : {}),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(contextWindow !== undefined && maxOutput !== undefined && maxOutput < contextWindow ? { maxOutput } : {}),
  };
}

import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Clock, Effect, Schema } from "effect";
import { readLimitedBody } from "../backend/limited-body";
import type { CustomProviderConfig } from "../backend/opencode-config";

const SHOW_BODY_LIMIT = 4 * 1024 * 1024;

const SHOW_CONCURRENCY = 4;

export class OllamaUnknown extends Schema.TaggedError<OllamaUnknown>()("OllamaUnknown", {
  unreachable: Schema.Boolean,
}) {}

export function ollamaRoot(baseUrl: string): string | null {
  const url = URL.parse(baseUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return path.endsWith("/v1") ? `${url.origin}${path.slice(0, -"/v1".length)}` : null;
}

export function ollamaHeaders(target: Pick<CustomProviderConfig, "apiKey" | "headers">): Headers {
  const headers = new Headers({ Accept: "application/json", "Content-Type": "application/json" });
  for (const header of target.headers) headers.set(header.name, header.value);
  if (target.apiKey) headers.set("Authorization", `Bearer ${target.apiKey}`);
  return headers;
}

const readJson = Effect.fn("OllamaCapabilities.readJson")(function* (
  url: string,
  headers: Headers,
  body: string | null,
): Effect.fn.Return<DynamicRecord, OllamaUnknown> {
  const response = yield* Effect.tryPromise({
    try: (signal) => fetch(url, { method: body === null ? "GET" : "POST", headers, body, redirect: "manual", signal }),
    catch: () => new OllamaUnknown({ unreachable: true }),
  });
  const refused = () => new OllamaUnknown({ unreachable: false });
  if (!response.ok) {
    yield* Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());
    return yield* refused();
  }
  const text = yield* readLimitedBody(response, SHOW_BODY_LIMIT, refused);
  const value = yield* Effect.try({ try: (): unknown => JSON.parse(text.toString("utf8")), catch: refused });
  return isDynamicRecord(value) ? value : yield* refused();
});

export const ollamaCapabilities = Effect.fn("OllamaCapabilities.read")(function* (
  root: string,
  headers: Headers,
  models: readonly string[],
  deadline = Number.POSITIVE_INFINITY,
): Effect.fn.Return<ReadonlyMap<string, readonly string[]> | null, OllamaUnknown> {
  const version = yield* readJson(`${root}/api/version`, headers, null);
  if (!isString(version.version)) return null;
  const found = new Map<string, readonly string[]>();
  const shows = Effect.forEach(
    models,
    (model) =>
      readJson(`${root}/api/show`, headers, JSON.stringify({ model })).pipe(
        Effect.tap((shown) =>
          Effect.sync(() => {
            if (Array.isArray(shown.capabilities)) found.set(model, shown.capabilities.filter(isString));
          }),
        ),
        Effect.catch(() => Effect.void),
      ),
    { concurrency: SHOW_CONCURRENCY, discard: true },
  );
  const left = deadline - (yield* Clock.currentTimeMillis);
  yield* Number.isFinite(left)
    ? shows.pipe(Effect.timeoutOrElse({ duration: Math.max(0, left), orElse: () => Effect.void }))
    : shows;
  return found;
});

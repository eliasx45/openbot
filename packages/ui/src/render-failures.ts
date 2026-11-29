export const RENDER_FAILURE_LOG_TAG = "[openbot:render-failure]";

const REPEAT_WINDOW_MS = 60_000;
const SEEN_LIMIT = 200;
const seen = new Map<string, number>();

function failureName(error: unknown): string {
  if (error instanceof Error) return error.name || "Error";
  return typeof error;
}

function failurePlace(error: unknown): string {
  if (!(error instanceof Error) || !error.stack) return "";
  const frame = error.stack
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .find((line) => line.startsWith("at "));
  return frame ? frame.replace(/\((?:[a-z-]+:\/\/[^/)]*)?([^)]*)\)/u, "($1)").slice(0, 200) : "";
}

export function reportRenderFailure(scope: string, error: unknown): void {
  const name = failureName(error);
  const place = failurePlace(error);
  const key = `${scope}|${name}|${place}`;
  const now = Date.now();
  const last = seen.get(key);
  if (last !== undefined && now - last < REPEAT_WINDOW_MS) return;
  seen.delete(key);
  seen.set(key, now);
  if (seen.size > SEEN_LIMIT) {
    const oldest = seen.keys().next();
    if (!oldest.done) seen.delete(oldest.value);
  }
  // biome-ignore lint/suspicious/noConsole: the main process writes these tagged lines into its log.
  console.error(`${RENDER_FAILURE_LOG_TAG} ${scope}: ${name}${place ? ` ${place}` : ""}`);
}

export interface ResizedRow {
  start: number;
  size: number;
}

export interface ChatViewport {
  offset: number;
  size: number;
}

export type RowResize = { kind: "first" } | { kind: "unknown" } | { kind: "at"; position: number };

export function keepsViewOnResize(row: ResizedRow, view: ChatViewport, resize: RowResize): boolean {
  const anchor = view.offset + view.size / 2;
  if (resize.kind === "first") return row.start < anchor;
  if (resize.kind === "at") return resize.position < anchor;
  return row.start + row.size <= anchor;
}

export function formerFirstKey(
  previousKeys: string | readonly (string | number | bigint)[],
  nextKeys: string | readonly (string | number | bigint)[],
): string | undefined {
  if (typeof previousKeys !== "string" && typeof nextKeys !== "string") {
    const first = previousKeys[0];
    if (first === undefined || nextKeys[0] === first) return undefined;
    return nextKeys.includes(first) ? String(first) : undefined;
  }
  const prev = typeof previousKeys === "string" ? previousKeys : previousKeys.join("\n");
  const next = typeof nextKeys === "string" ? nextKeys : nextKeys.join("\n");
  const end = prev.indexOf("\n");
  const first = end < 0 ? prev : prev.slice(0, end);
  if (!first || next.startsWith(`${first}\n`) || next === first) return undefined;
  return next.split("\n").includes(first) ? first : undefined;
}

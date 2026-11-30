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

export function formerFirstKey(previousKeys: string, nextKeys: string): string | undefined {
  const end = previousKeys.indexOf("\n");
  const first = end < 0 ? previousKeys : previousKeys.slice(0, end);
  if (!first || nextKeys.startsWith(`${first}\n`) || nextKeys === first) return undefined;
  return nextKeys.split("\n").includes(first) ? first : undefined;
}

// Fork (docs/fork/FEATURES.md #166): term chips. A reply marks a term as `[label](term:id)` and defines it in a
// fenced block anywhere in the same message, best at the end:
//
//   ```term id
//   Markdown with $math$, lists and $$display math$$.
//   ```
//
// The chat shows the label as a chip with the definition in a popover and hides the block. Here is the plain
// parsing that the renderer, the copied text and the previews share.

export const CHAT_TERM_FENCE = "term";

const TERM_HREF = /^term:([^\s()]+)$/iu;
const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\n`]*?)[ \t]*$/u;
const TERM_FENCE_ANYWHERE = /(?:`{3}|~{3})[ \t]*term/iu;
const TERM_LINK = /\[([^[\]\n]+)\]\(\s*<?term:[^\s()<>]+>?\s*\)/giu;

/** The same id for `Antidiagonal-Matrix`, `antidiagonal-matrix` and a percent-encoded link target. */
export function normalizeChatTermId(id: string): string {
  let value = id.trim();
  try {
    value = decodeURIComponent(value);
  } catch {}
  return value.normalize("NFC").toLowerCase();
}

/** The term id of a `term:` link target, else null. */
export function chatTermId(href: string): string | null {
  const id = TERM_HREF.exec(href.trim())?.[1];
  return id ? normalizeChatTermId(id) : null;
}

/** For a fence info string such as `term antidiagonal-matrix`: the id, "" for a term block without an id, else null. */
export function chatTermFenceId(info: string | undefined): string | null {
  const [language = "", id = ""] = (info ?? "").trim().split(/\s+/u);
  if (language.toLowerCase() !== CHAT_TERM_FENCE) return null;
  return normalizeChatTermId(id);
}

/** True for a fence language that a term block's opening line may still grow into while it streams. */
export function chatTermFencePrefix(language: string | undefined): boolean {
  const value = (language ?? "").trim().toLowerCase();
  return CHAT_TERM_FENCE.startsWith(value);
}

interface FencedBlock {
  /** Index of the opening line. */
  start: number;
  /** Index after the closing line, or the line count when the block is still open. */
  end: number;
  closed: boolean;
  termId: string | null;
  body: string;
}

function fencedBlocks(lines: readonly string[]): FencedBlock[] {
  const blocks: FencedBlock[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opening = FENCE_OPEN.exec(lines[index] ?? "");
    const fence = opening?.[2];
    if (!opening || !fence) continue;
    // A ``` fence's info string has no backtick; a line like ```a``` is inline code, not a fence.
    if (fence.startsWith("`") && (opening[3] ?? "").includes("`")) continue;
    const indent = opening[1]?.length ?? 0;
    const closing = new RegExp(`^[ \\t]*${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`, "u");
    let end = index + 1;
    while (end < lines.length && !closing.test(lines[end] ?? "")) end += 1;
    const closed = end < lines.length;
    const body = lines
      .slice(index + 1, end)
      .map((line) => line.replace(new RegExp(`^[ \\t]{0,${indent}}`, "u"), ""))
      .join("\n");
    blocks.push({ start: index, end: closed ? end + 1 : end, closed, termId: chatTermFenceId(opening[3]), body });
    index = closed ? end : end - 1;
  }
  return blocks;
}

/**
 * The term definitions of a message, by id. A block that is still open counts only when `open` is set, as for a
 * finished message whose last fence never closed. The first block of an id wins. Blocks inside other code blocks,
 * such as an example in a ```markdown block, are not definitions.
 */
export function chatTermDefinitions(body: string, options: { open?: boolean } = {}): ReadonlyMap<string, string> {
  const definitions = new Map<string, string>();
  // Most replies have no term block; this is the whole cost for them on each streamed chunk.
  if (!TERM_FENCE_ANYWHERE.test(body)) return definitions;
  for (const block of fencedBlocks(body.split("\n"))) {
    if (!block.termId || (!block.closed && options.open !== true) || definitions.has(block.termId)) continue;
    const definition = block.body.trim();
    if (definition) definitions.set(block.termId, definition);
  }
  return definitions;
}

/** The message as plain reading text: each term chip as its label, without the definition blocks. */
export function withoutChatTermMarkup(body: string): string {
  if (!/term/iu.test(body)) return body;
  const lines = body.split("\n");
  const kept: string[] = [];
  let cursor = 0;
  const labels = (from: number, to: number) => {
    for (const line of lines.slice(from, to)) kept.push(line.replace(TERM_LINK, "$1"));
  };
  for (const block of fencedBlocks(lines)) {
    labels(cursor, block.start);
    if (block.termId === null) kept.push(...lines.slice(block.start, block.end));
    else {
      // The blank lines around a removed block collapse to the one that separated it.
      const next = lines[block.end];
      if (next === undefined || next.trim() === "") while (kept.at(-1)?.trim() === "") kept.pop();
    }
    cursor = block.end;
  }
  labels(cursor, lines.length);
  return kept.join("\n");
}

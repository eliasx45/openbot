/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): the note body grammar. A note's `bodyMd` is
 * Markdown, one block per line, in a dialect built on Woday's (`- [ ]` is a real task, `@task:ID` an embed):
 *
 * - Blocks are separated by one blank line; list-like blocks (bullet, numbered, task, event, note) by none.
 *   Every extra blank line is an empty paragraph. Nesting is two spaces per level.
 * - `# `/`## `/`### ` heading, `- ` bullet, `1. ` numbered (the number is recomputed), `> ` quote, `---` divider,
 *   a ``` fence for code, `| a | b |` rows for a table (the first row is the header).
 * - `- [ ] Buy milk @task:ID` / `- [x] …`: a task line bound to a planner task; without `@task:ID` the line is a
 *   new to-do that becomes a task when it is saved. `@task:ID Title` alone on a line embeds an existing task.
 * - `@event:ID Title`, `@note:ID Title`, `@view:ID Title`: event, note and live-view blocks. `@event Title` and
 *   `@note Title` (no id) are lines whose item is created when saved.
 * - `![alt](src)` image, `!video[title](src)`, `!file[name](src)`, `!link[title](url)` bookmark. A bare
 *   `<https://…>` line is a bookmark and a bare YouTube/Vimeo address a video (both normalise).
 * - Inline: `**bold**`, `*italic*`, `<u>underline</u>`, `~~strike~~`, `` `code` ``, `[text](url)`, `<br>`, and
 *   mentions `@[Label](task:ID)` (also note, event, view, agent, chat). `#tags` are plain text.
 * - A backslash escapes the next punctuation character or space.
 *
 * `serializeNoteMarkdown(parseNoteMarkdown(md)) === md` for every canonical `md`, and
 * `parseNoteMarkdown(serializeNoteMarkdown(blocks))` deep-equals `blocks` for every normalised block list.
 */

import { isOneOf } from "./runtime-values";

export const NOTE_MARKS = ["bold", "italic", "strike", "underline", "code"] as const;
export type NoteMark = (typeof NOTE_MARKS)[number];

export const NOTE_MENTION_KINDS = ["task", "note", "event", "view", "agent", "chat"] as const;
export type NoteMentionKind = (typeof NOTE_MENTION_KINDS)[number];

export type NoteInline =
  | { type: "text"; text: string; marks?: NoteMark[]; href?: string }
  | { type: "mention"; kind: NoteMentionKind; id: string; label: string }
  | { type: "break" };

export const NOTE_MAX_INDENT = 6;

/** A heading level from a count of `#` (or an attribute): 1, 2 or 3. */
export function noteHeadingLevel(value: number): 1 | 2 | 3 {
  if (value >= 3) return 3;
  return value === 2 ? 2 : 1;
}

export type NoteBlock =
  | { type: "paragraph"; indent: number; content: NoteInline[] }
  | { type: "heading"; level: 1 | 2 | 3; content: NoteInline[] }
  | { type: "bullet"; indent: number; content: NoteInline[] }
  | { type: "ordered"; indent: number; content: NoteInline[] }
  | { type: "task"; indent: number; done: boolean; id: string | null; content: NoteInline[] }
  | { type: "event"; id: string | null; content: NoteInline[] }
  | { type: "note"; id: string | null; content: NoteInline[] }
  | { type: "quote"; content: NoteInline[] }
  | { type: "divider" }
  | { type: "code"; lang: string; text: string }
  | { type: "image"; src: string; alt: string }
  | { type: "video"; src: string; title: string }
  | { type: "link"; url: string; title: string }
  | { type: "file"; src: string; name: string }
  | { type: "table"; rows: NoteInline[][][] }
  | { type: "view"; id: string; title: string };
export type NoteBlockType = NoteBlock["type"];

const ITEM_ID = "[A-Za-z0-9_.:-]{1,128}";
const MENTION_ID = "[A-Za-z0-9_.:/-]{1,300}";
const EMBED_LINE = new RegExp(`^@(task|event|note|view)(?::(${ITEM_ID}))?(?: (.*))?$`, "u");
const TASK_ID_TAIL = new RegExp(`(?:^| )@task:(${ITEM_ID})$`, "u");
const VIDEO_HOST = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?|youtu\.be\/|vimeo\.com\/\d)/iu;
const MARK_ORDER: readonly NoteMark[] = ["bold", "italic", "strike", "underline", "code"];

// ---------- inline ----------

function escapeText(text: string, extra = ""): string {
  let out = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    const previous = text[index - 1] ?? "";
    if ("\\*`[]".includes(char) || extra.includes(char)) out += `\\${char}`;
    else if (char === "~" && (next === "~" || previous === "~" || index === 0 || index === text.length - 1))
      out += "\\~";
    else if (char === "<" && /^(?:u>|\/u>|br>)/u.test(text.slice(index + 1, index + 4))) out += "\\<";
    else out += char;
  }
  return out;
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = longest > 0 || text.startsWith(" ") || text.endsWith(" ") || text.startsWith("`") || text.endsWith("`");
  return pad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function escapeUrl(url: string): string {
  return url.replace(/[\\)]/gu, (char) => `\\${char}`);
}

const TOGGLE: Record<Exclude<NoteMark, "code">, [string, string]> = {
  bold: ["**", "**"],
  italic: ["*", "*"],
  strike: ["~~", "~~"],
  underline: ["<u>", "</u>"],
};
const TOGGLE_ORDER = ["bold", "italic", "strike", "underline"] as const;

/**
 * Serialises inline content. Marks are toggles (the parser flips a mark on each token), so between two runs
 * only the marks that change are written; a link is `[…](url)` around its runs. `extra` lists more characters
 * to escape (a table cell adds `|`).
 */
export function serializeNoteInline(content: readonly NoteInline[], extra = ""): string {
  let out = "";
  const on = new Set<NoteMark>();
  let link: string | undefined;
  const marksTo = (want: readonly NoteMark[]) => {
    for (const mark of TOGGLE_ORDER) {
      const wanted = want.includes(mark);
      if (wanted === on.has(mark)) continue;
      out += TOGGLE[mark][wanted ? 0 : 1];
      if (wanted) on.add(mark);
      else on.delete(mark);
    }
  };
  const linkTo = (href: string | undefined) => {
    if (href === link) return;
    if (link !== undefined) out += `](${escapeUrl(link)})`;
    if (href !== undefined) out += "[";
    link = href;
  };
  for (const node of mergeRuns(content)) {
    if (node.type === "text") {
      linkTo(node.href);
      marksTo(node.marks ?? []);
    } else linkTo(undefined);
    if (node.type === "break") out += "<br>";
    else if (node.type === "mention") out += `@[${escapeText(node.label, extra)}](${node.kind}:${node.id})`;
    else if (node.marks?.includes("code"))
      out += extra.includes("|") ? codeSpan(node.text).replaceAll("|", "\\|") : codeSpan(node.text);
    else out += escapeText(node.text, extra);
  }
  linkTo(undefined);
  marksTo([]);
  return out;
}

function mergeRuns(content: readonly NoteInline[]): NoteInline[] {
  const out: NoteInline[] = [];
  for (const node of content) {
    const last = out.at(-1);
    if (node.type === "text" && node.text === "") continue;
    if (node.type === "text" && last?.type === "text" && last.href === node.href && sameMarks(last.marks, node.marks))
      out[out.length - 1] = { ...last, text: last.text + node.text };
    else out.push(node);
  }
  return out;
}

function sameMarks(left: readonly NoteMark[] | undefined, right: readonly NoteMark[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((mark) => b.includes(mark));
}

function pushText(out: NoteInline[], text: string, marks: ReadonlySet<NoteMark>, href: string | undefined): void {
  if (text === "") return;
  const list = MARK_ORDER.filter((mark) => marks.has(mark));
  const last = out.at(-1);
  if (last?.type === "text" && last.href === href && sameMarks(last.marks, list)) {
    last.text += text;
    return;
  }
  out.push({
    type: "text",
    text,
    ...(list.length > 0 ? { marks: list } : {}),
    ...(href !== undefined ? { href } : {}),
  });
}

function findLinkEnd(source: string, from: number): { textEnd: number; url: string; end: number } | null {
  let depth = 0;
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "`") {
      const run = /^`+/u.exec(source.slice(index))?.[0].length ?? 1;
      const close = source.indexOf("`".repeat(run), index + run);
      if (close > 0) index = close + run - 1;
      continue;
    }
    if (char === "[") depth++;
    else if (char === "]") {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (source[index + 1] !== "(") return null;
      let url = "";
      for (let cursor = index + 2; cursor < source.length; cursor++) {
        const urlChar = source[cursor];
        if (urlChar === "\\" && cursor + 1 < source.length) {
          url += source[cursor + 1];
          cursor++;
        } else if (urlChar === ")") return { textEnd: index, url, end: cursor + 1 };
        else url += urlChar;
      }
      return null;
    }
  }
  return null;
}

/** Parses inline content. `cell` makes `\|` an escaped pipe (table cells). */
export function parseNoteInline(source: string): NoteInline[] {
  const out: NoteInline[] = [];
  parseInto(source, out, new Set(), undefined);
  return out;
}

function parseInto(source: string, out: NoteInline[], marks: Set<NoteMark>, href: string | undefined): void {
  let buffer = "";
  const flush = () => {
    pushText(out, buffer, marks, href);
    buffer = "";
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    const rest = source.slice(index);
    if (char === "\\" && index + 1 < source.length && /[\p{P}\p{S} ]/u.test(source[index + 1] ?? "")) {
      buffer += source[index + 1];
      index++;
      continue;
    }
    if (char === "`") {
      const run = /^`+/u.exec(rest)?.[0] ?? "`";
      const close = source.indexOf(run, index + run.length);
      let closeAt = close;
      while (closeAt > 0 && (source[closeAt + run.length] === "`" || source[closeAt - 1] === "`"))
        closeAt = source.indexOf(run, closeAt + 1);
      if (closeAt > 0) {
        flush();
        let code = source.slice(index + run.length, closeAt);
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ")) code = code.slice(1, -1);
        const withCode = new Set(marks).add("code");
        pushText(out, code, withCode, href);
        index = closeAt + run.length - 1;
        continue;
      }
    }
    if (rest.startsWith("**") || rest.startsWith("~~") || char === "*") {
      flush();
      const mark: NoteMark = rest.startsWith("**") ? "bold" : rest.startsWith("~~") ? "strike" : "italic";
      if (marks.has(mark)) marks.delete(mark);
      else marks.add(mark);
      if (mark !== "italic") index++;
      continue;
    }
    if (rest.startsWith("<u>") || rest.startsWith("</u>")) {
      flush();
      if (rest.startsWith("<u>")) marks.add("underline");
      else marks.delete("underline");
      index += rest.startsWith("<u>") ? 2 : 3;
      continue;
    }
    if (rest.startsWith("<br>")) {
      flush();
      out.push({ type: "break" });
      index += 3;
      continue;
    }
    if (rest.startsWith("@[")) {
      const link = findLinkEnd(source, index + 2);
      const target = link
        ? new RegExp(`^(${NOTE_MENTION_KINDS.join("|")}):(${MENTION_ID})$`, "u").exec(link.url)
        : null;
      const mentionKind = target?.[1];
      if (link && target && isOneOf(NOTE_MENTION_KINDS, mentionKind)) {
        flush();
        out.push({
          type: "mention",
          kind: mentionKind,
          id: target[2] ?? "",
          label: unescapePlain(source.slice(index + 2, link.textEnd)),
        });
        index = link.end - 1;
        continue;
      }
    }
    if (char === "[" && href === undefined) {
      const link = findLinkEnd(source, index + 1);
      if (link) {
        flush();
        parseInto(source.slice(index + 1, link.textEnd), out, marks, link.url);
        index = link.end - 1;
        continue;
      }
    }
    buffer += char;
  }
  flush();
}

function unescapePlain(text: string): string {
  return text.replace(/\\([\p{P}\p{S} ])/gu, "$1");
}

function escapePlain(text: string): string {
  return text.replace(/[\\[\]]/gu, (char) => `\\${char}`);
}

/** The visible text of inline content (mentions as their label, breaks as spaces). */
export function noteInlineText(content: readonly NoteInline[]): string {
  return content
    .map((node) => (node.type === "text" ? node.text : node.type === "mention" ? node.label : " "))
    .join("");
}

const HASHTAG = /(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]{0,59})/gu;

/** `#tags` in a piece of text, lower case, unique, in order. */
export function noteHashtags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(HASHTAG)) {
    const tag = (match[1] ?? "").toLowerCase();
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** A task or event title from a line: its text without `#tags`, trimmed. */
export function noteLineTitle(content: readonly NoteInline[]): string {
  return noteInlineText(content).replace(HASHTAG, " ").replace(/\s+/gu, " ").trim();
}

// ---------- blocks ----------

function isListLike(block: NoteBlock): boolean {
  return (
    block.type === "bullet" ||
    block.type === "ordered" ||
    block.type === "task" ||
    block.type === "event" ||
    block.type === "note"
  );
}

function isEmptyParagraph(block: NoteBlock): boolean {
  return block.type === "paragraph" && block.indent === 0 && block.content.length === 0;
}

function indentOf(block: NoteBlock): number {
  return "indent" in block ? block.indent : 0;
}

function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/^`+/gmu)].map((match) => match[0].length));
  return "`".repeat(longest + 1);
}

/** Keeps a paragraph a paragraph: escapes the character that would make its line another block. */
function escapeBlockStart(text: string): string {
  if (text.startsWith(" ")) return `\\${text}`;
  const parsed = parseLine(text);
  if (parsed === null || parsed.kind === "paragraph") return text;
  if (/^[\p{P}\p{S}]/u.test(text)) return `\\${text}`;
  const ordered = /^\d{1,9}(?=[.)])/u.exec(text);
  if (ordered) return `${ordered[0]}\\${text.slice(ordered[0].length)}`;
  return text.replace(":", "\\:");
}

function serializeBlock(block: NoteBlock, number: number): string[] {
  const pad = "  ".repeat(indentOf(block));
  switch (block.type) {
    case "paragraph":
      return [`${pad}${escapeBlockStart(serializeNoteInline(block.content))}`];
    case "heading":
      return [`${"#".repeat(block.level)} ${serializeNoteInline(block.content)}`];
    case "bullet":
      return [`${pad}- ${serializeNoteInline(block.content)}`];
    case "ordered":
      return [`${pad}${number}. ${serializeNoteInline(block.content)}`];
    case "task": {
      let text = serializeNoteInline(block.content);
      if (TASK_ID_TAIL.test(text)) text = text.replace(/@(task:[^ ]*)$/u, "\\@$1");
      const id = block.id === null ? "" : `${text === "" ? "" : " "}@task:${block.id}`;
      return [`${pad}- [${block.done ? "x" : " "}] ${text}${id}`];
    }
    case "event":
    case "note": {
      const text = serializeNoteInline(block.content);
      const head = `@${block.type}${block.id === null ? "" : `:${block.id}`}`;
      return [text === "" ? head : `${head} ${text}`];
    }
    case "view":
      return [block.title === "" ? `@view:${block.id}` : `@view:${block.id} ${block.title}`];
    case "quote":
      return [`> ${serializeNoteInline(block.content)}`];
    case "divider":
      return ["---"];
    case "code": {
      const fence = fenceFor(block.text);
      return [`${fence}${block.lang}`, ...block.text.split("\n"), fence];
    }
    case "image":
      return [`![${escapePlain(block.alt)}](${escapeUrl(block.src)})`];
    case "video":
      return [`!video[${escapePlain(block.title)}](${escapeUrl(block.src)})`];
    case "file":
      return [`!file[${escapePlain(block.name)}](${escapeUrl(block.src)})`];
    case "link":
      return [`!link[${escapePlain(block.title)}](${escapeUrl(block.url)})`];
    case "table": {
      const width = Math.max(1, ...block.rows.map((row) => row.length));
      const line = (row: NoteInline[][]) =>
        `|${Array.from({ length: width }, (_, index) => ` ${serializeNoteInline(row[index] ?? [], "|")} `).join("|")}|`;
      const [header = [], ...body] = block.rows;
      return [line(header), `|${Array.from({ length: width }, () => " --- ").join("|")}|`, ...body.map(line)];
    }
  }
}

/** Numbers for numbered items: each indent level counts on its own, and any other block restarts the count. */
export function noteListNumbers(blocks: readonly NoteBlock[]): number[] {
  const counters: number[] = [];
  return blocks.map((block) => {
    const indent = indentOf(block);
    if (block.type === "ordered") {
      counters.length = indent + 1;
      counters[indent] = (counters[indent] ?? 0) + 1;
      return counters[indent] ?? 1;
    }
    counters.length = Math.min(counters.length, indent);
    return 0;
  });
}

export function serializeNoteMarkdown(blocks: readonly NoteBlock[]): string {
  const lines: string[] = [];
  const numbers = noteListNumbers(blocks);
  let previous: NoteBlock | null = null;
  blocks.forEach((block, index) => {
    if (isEmptyParagraph(block)) {
      lines.push("");
      return;
    }
    if (previous !== null && !(isListLike(previous) && isListLike(block))) lines.push("");
    lines.push(...serializeBlock(block, numbers[index] ?? 1));
    previous = block;
  });
  return lines.join("\n");
}

type LineKind =
  | { kind: "paragraph"; indent: number; text: string }
  | { kind: "block"; block: NoteBlock }
  | { kind: "fence"; fence: string; lang: string }
  | { kind: "table" };

function parseLine(raw: string): LineKind | null {
  const spaces = /^ */u.exec(raw)?.[0].length ?? 0;
  const indent = Math.min(Math.floor(spaces / 2), NOTE_MAX_INDENT);
  const line = raw.slice(spaces);
  const inline = (text: string) => parseNoteInline(text);
  if (spaces === 0) {
    const fence = /^(`{3,})([^`]*)$/u.exec(line);
    if (fence) return { kind: "fence", fence: fence[1] ?? "```", lang: fence[2] ?? "" };
    const heading = /^(#{1,3}) (.*)$/u.exec(line);
    if (heading)
      return {
        kind: "block",
        block: { type: "heading", level: noteHeadingLevel(heading[1]?.length ?? 1), content: inline(heading[2] ?? "") },
      };
    if (/^(?:-{3,}|\*{3,}|_{3,})$/u.test(line)) return { kind: "block", block: { type: "divider" } };
    const quote = /^> ?(.*)$/u.exec(line);
    if (quote) return { kind: "block", block: { type: "quote", content: inline(quote[1] ?? "") } };
    const embed = EMBED_LINE.exec(line);
    if (embed) {
      const kind = embed[1];
      const id = embed[2] ?? null;
      const rest = embed[3] ?? "";
      if (kind === "view") return id ? { kind: "block", block: { type: "view", id, title: rest } } : null;
      if (kind === "task")
        return id
          ? { kind: "block", block: { type: "task", indent: 0, done: false, id, content: inline(rest) } }
          : null;
      if (kind === "event" || kind === "note")
        return { kind: "block", block: { type: kind, id, content: inline(rest) } };
      return null;
    }
    const media = /^!(|video|file|link)\[((?:\\.|[^\]\\])*)\]\(((?:\\.|[^)\\])*)\)$/u.exec(line);
    if (media) {
      const label = unescapePlain(media[2] ?? "");
      const target = (media[3] ?? "").replace(/\\([\\)])/gu, "$1");
      const type = media[1];
      if (type === "") return { kind: "block", block: { type: "image", src: target, alt: label } };
      if (type === "video") return { kind: "block", block: { type: "video", src: target, title: label } };
      if (type === "file") return { kind: "block", block: { type: "file", src: target, name: label } };
      return { kind: "block", block: { type: "link", url: target, title: label } };
    }
    const bookmark = /^<(https?:\/\/[^\s>]+)>$/u.exec(line);
    if (bookmark) return { kind: "block", block: { type: "link", url: bookmark[1] ?? "", title: "" } };
    if (VIDEO_HOST.test(line) && !/\s/u.test(line))
      return { kind: "block", block: { type: "video", src: line, title: "" } };
    if (/^\|.*\|$/u.test(line)) return { kind: "table" };
  }
  const task = /^[-*+] \[( |x|X)\](?: (.*))?$/u.exec(line);
  if (task) {
    let rest = task[2] ?? "";
    const tail = TASK_ID_TAIL.exec(rest);
    const id = tail?.[1] ?? null;
    if (tail) rest = rest.slice(0, tail.index);
    return {
      kind: "block",
      block: { type: "task", indent, done: task[1] !== " ", id, content: inline(rest) },
    };
  }
  const bullet = /^[-*+](?: (.*))?$/u.exec(line);
  if (bullet && line !== "--" && !/^\*\*/u.test(line))
    return { kind: "block", block: { type: "bullet", indent, content: inline(bullet[1] ?? "") } };
  const ordered = /^\d{1,9}[.)](?: (.*))?$/u.exec(line);
  if (ordered) return { kind: "block", block: { type: "ordered", indent, content: inline(ordered[1] ?? "") } };
  return { kind: "paragraph", indent, text: line };
}

function splitRow(line: string): string[] {
  const inner = line.slice(1, line.endsWith("|") && !line.endsWith("\\|") ? -1 : undefined);
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (char === "\\" && index + 1 < inner.length) {
      cell += inner[index + 1] === "|" ? "|" : `\\${inner[index + 1]}`;
      index++;
    } else if (char === "|") {
      cells.push(cell);
      cell = "";
    } else cell += char;
  }
  cells.push(cell);
  return cells.map((text) => {
    let trimmed = text.startsWith(" ") ? text.slice(1) : text;
    if (trimmed.endsWith(" ") && !trimmed.endsWith("\\ ")) trimmed = trimmed.slice(0, -1);
    return trimmed;
  });
}

const TABLE_RULE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*)?\|?$/u;

export function parseNoteMarkdown(markdown: string): NoteBlock[] {
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: NoteBlock[] = [];
  let blanks = 0;
  let previous: NoteBlock | null = null;
  const emit = (block: NoteBlock) => {
    const separator = previous !== null && !(isListLike(previous) && isListLike(block)) ? 1 : 0;
    for (let count = blanks - separator; count > 0; count--) blocks.push({ type: "paragraph", indent: 0, content: [] });
    blanks = 0;
    blocks.push(block);
    previous = block;
  };
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    if (raw === "") {
      blanks++;
      continue;
    }
    const kind = parseLine(raw);
    if (kind === null || kind.kind === "paragraph") {
      const indent = kind?.indent ?? 0;
      const text = kind?.text ?? raw;
      emit({ type: "paragraph", indent, content: parseNoteInline(text) });
      continue;
    }
    if (kind.kind === "block") {
      emit(kind.block);
      continue;
    }
    if (kind.kind === "fence") {
      const body: string[] = [];
      let cursor = index + 1;
      while (cursor < lines.length && lines[cursor] !== kind.fence) body.push(lines[cursor++] ?? "");
      emit({ type: "code", lang: kind.lang, text: body.join("\n") });
      index = cursor;
      continue;
    }
    const rule = lines[index + 1] ?? "";
    if (!TABLE_RULE.test(rule)) {
      emit({ type: "paragraph", indent: 0, content: parseNoteInline(raw) });
      continue;
    }
    const rows: NoteInline[][][] = [splitRow(raw).map((cell) => parseNoteInline(cell))];
    let cursor = index + 2;
    while (cursor < lines.length && /^\|.*\|$/u.test(lines[cursor] ?? ""))
      rows.push(splitRow(lines[cursor++] ?? "").map((cell) => parseNoteInline(cell)));
    const width = Math.max(...rows.map((row) => row.length));
    emit({ type: "table", rows: rows.map((row) => Array.from({ length: width }, (_, at) => row[at] ?? [])) });
    index = cursor - 1;
  }
  for (let count = blanks; count > 0; count--) blocks.push({ type: "paragraph", indent: 0, content: [] });
  if (blocks.length === 0) blocks.push({ type: "paragraph", indent: 0, content: [] });
  return blocks;
}

/** Every item a note body points at: bound task, event and note lines, view blocks and mentions. */
export function noteReferences(blocks: readonly NoteBlock[]): { kind: NoteMentionKind; id: string }[] {
  const refs = new Map<string, { kind: NoteMentionKind; id: string }>();
  const add = (kind: NoteMentionKind, id: string | null) => {
    if (id) refs.set(`${kind}:${id}`, { kind, id });
  };
  const inline = (content: readonly NoteInline[]) => {
    for (const node of content) if (node.type === "mention") add(node.kind, node.id);
  };
  for (const block of blocks) {
    if (block.type === "task" || block.type === "event" || block.type === "note") add(block.type, block.id);
    if (block.type === "view") add("view", block.id);
    if ("content" in block) inline(block.content);
    if (block.type === "table") for (const row of block.rows) for (const cell of row) inline(cell);
  }
  return [...refs.values()];
}

/** The note's own `#tags`: tags written outside task and event lines (those tag their item). */
export function noteBodyTags(blocks: readonly NoteBlock[]): string[] {
  const tags: string[] = [];
  for (const block of blocks) {
    if (block.type === "task" || block.type === "event" || block.type === "code") continue;
    const text =
      "content" in block
        ? noteInlineText(block.content)
        : block.type === "table"
          ? block.rows.flat().map(noteInlineText).join(" ")
          : "";
    for (const tag of noteHashtags(text)) if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** The title a day note gets: "Tue, 1 Dec 2026". */
export function plainTextNoteMarkdown(text: string): string {
  return serializeNoteMarkdown(
    text
      .replace(/\r\n?/gu, "\n")
      .split("\n")
      .map(
        (line): NoteBlock => ({ type: "paragraph", indent: 0, content: line ? [{ type: "text", text: line }] : [] }),
      ),
  );
}

export function noteDayTitle(date: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

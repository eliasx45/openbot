import { Marked, type Token, Tokenizer, type TokenizerExtension, type Tokens } from "marked";
import { attachmentReferenceAt } from "./attachment-references";
import { blockChatMath, chatMathBlockStart, chatMathStart, inlineChatMath } from "./chat-math";
import { maskEmphasisInMath, tokenizeTableWithMath } from "./chat-table-math";
import { chatTagReferenceAt, expandChatTagReferences } from "./chat-tag-references";
import { chatTermFenceId } from "./chat-terms";
import { texPreviewText } from "./tex-preview-text";

function mathExtension(level: "inline" | "block"): TokenizerExtension {
  const block = level === "block";
  const name = block ? "blockMath" : "inlineMath";
  const scan = block ? blockChatMath : inlineChatMath;
  return {
    name,
    level,
    start: block ? chatMathBlockStart : chatMathStart,
    tokenizer(input) {
      const match = scan(input);
      if (!match) return;
      return { raw: match.raw, text: match.tex, type: name };
    },
  };
}

function readTag(input: string): Tokens.Generic | undefined {
  const type = "chatTag";
  const attachment = attachmentReferenceAt(input);
  if (attachment) return { type, text: attachment.name, raw: attachment.marker };
  const tag = chatTagReferenceAt(input);
  if (!tag) return;
  const raw = input.substring(0, tag.end);
  return { type, raw, text: tag.kind === "quote" ? `“${tag.name}”` : expandChatTagReferences(raw) };
}

const markdown = new Marked({
  breaks: true,
  tokenizer: {
    table(source) {
      const tokenize = (text: string) => Tokenizer.prototype.table.call(this, text);
      return tokenizeTableWithMath(source, this.rules.block.table, tokenize, this.lexer);
    },
    emStrong(source, masked, previous) {
      return Tokenizer.prototype.emStrong.call(this, source, maskEmphasisInMath(source, masked), previous);
    },
    del(source, masked, previous) {
      return Tokenizer.prototype.del.call(this, source, maskEmphasisInMath(source, masked), previous);
    },
  },
  gfm: true,
  extensions: [
    mathExtension("block"),
    mathExtension("inline"),
    { name: "chatTag", level: "inline", start: (input) => input.indexOf("@["), tokenizer: readTag },
  ],
});

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

type MathText = (tex: string) => string;

const texSource: MathText = (tex) => tex;

function plainText(token: Token, lineBreak = " ", math: MathText = texSource): string {
  switch (token.type) {
    case "space":
    case "hr":
    case "def":
    case "checkbox":
      return "";
    case "br":
      return lineBreak;
    case "code":
      // Fork #166: a term chip's definition block is no reading text; the chip's label is.
      return chatTermFenceId(token.lang) === null ? token.text : "";
    case "html":
      return token.raw.replace(/<[^>]*>/gu, " ");
    case "inlineMath":
    case "blockMath":
      return math(typeof token.text === "string" ? token.text : token.raw);
    case "list":
      return token.items.map((item: Tokens.ListItem) => plainText(item, " ", math)).join(" ");
    case "blockquote":
    case "list_item":
      return (token.tokens ?? []).map((child) => plainText(child, " ", math)).join(" ");
    case "table":
      return [token.header, ...token.rows]
        .flat()
        .map((cell) => inlineText(cell.tokens, " ", math))
        .join(" ");
  }
  if ("tokens" in token && Array.isArray(token.tokens)) return inlineText(token.tokens, lineBreak, math);
  return "text" in token && typeof token.text === "string" ? token.text : token.raw;
}

function plainTextOf({ tokens }: Tokens.TableCell): string {
  return inlineText(tokens);
}

function inlineText(tokens: Token[], lineBreak = " ", math: MathText = texSource): string {
  let text = "";
  for (const [index, token] of tokens.entries()) {
    const intraword = isWordStarEmphasis(token, text, tokens[index + 1]?.raw ?? "");
    text += intraword ? token.raw : plainText(token, lineBreak, math);
  }
  return text;
}

export function isWordStarEmphasis(token: Token, before: string, after: string): boolean {
  return (
    token.type === "em" &&
    token.raw.startsWith("*") &&
    (WORD_CHARACTER.test(before.at(-1) ?? "") || WORD_CHARACTER.test(after.at(0) ?? ""))
  );
}

export const MARKDOWN_PREVIEW_SOURCE_LIMIT = 8_192;

export function markdownPreviewText(body: string): string {
  return markdown
    .lexer(body)
    .map((token) => plainText(token, " ", texPreviewText))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
}

const PREVIEW_SOURCE_FACTOR = 16;
const PREVIEW_ELLIPSIS = "…";
const graphemeSegmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;

export function textPrefix(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (!graphemeSegmenter) {
    const end = /[\uDC00-\uDFFF]/u.test(text.charAt(limit)) ? limit - 1 : limit;
    return text.slice(0, end);
  }
  let end = 0;
  for (const { index, segment } of graphemeSegmenter.segment(text)) {
    if (index + segment.length > limit) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

export function markdownPreviewSource(body: string, limit = MARKDOWN_PREVIEW_SOURCE_LIMIT): string {
  if (body.length <= limit) return body;
  if (limit >= MARKDOWN_PREVIEW_SOURCE_LIMIT) {
    const lastKept = body.charCodeAt(limit - 1);
    const end = lastKept >= 0xd800 && lastKept <= 0xdbff ? limit - 1 : limit;
    return `${body.slice(0, end).trimEnd()}${PREVIEW_ELLIPSIS}`;
  }
  const room = limit - PREVIEW_ELLIPSIS.length;
  const whole = markdownPreviewText(body.slice(0, limit * PREVIEW_SOURCE_FACTOR));
  const fallback = textPrefix(whole, room).trimEnd();
  for (let end = textPrefix(body, room).length; end > 0; end = body.slice(0, end).search(/\s+\S*$/u)) {
    const text = markdownPreviewText(body.slice(0, end));
    if (!whole.startsWith(text)) continue;
    if (text.length * 2 < fallback.length) break;
    return text === whole ? body.slice(0, end).trimEnd() : `${body.slice(0, end).trimEnd()}${PREVIEW_ELLIPSIS}`;
  }
  return fallback === whole ? fallback : `${fallback}${PREVIEW_ELLIPSIS}`;
}

const PLAIN_INLINE_TOKENS = new Set(["text", "escape", "br"]);

export function markdownSpanRanges(body: string): [number, number][] {
  const ranges: [number, number][] = [];
  let offset = 0;
  for (const token of new markdown.Lexer(markdown.defaults).inlineTokens(body)) {
    if (!PLAIN_INLINE_TOKENS.has(token.type)) ranges.push([offset, offset + token.raw.length]);
    offset += token.raw.length;
  }
  return ranges;
}

export function markdownImageName(alt: string, url: string): string {
  if (alt.trim()) return alt.trim();
  try {
    const path = new URL(url).pathname;
    const name = decodeURIComponent(path.split(/[\\/]/u).pop() ?? "");
    if (name) return name;
  } catch {}
  return url;
}

function childTokens(token: Token): Token[] {
  if (token.type === "list") return token.items;
  if (token.type === "table") return [token.header, ...token.rows].flat().flatMap((cell) => cell.tokens);
  return "tokens" in token && Array.isArray(token.tokens) ? token.tokens : [];
}

function imageNames(tokens: readonly Token[]): string[] {
  return tokens.flatMap((token) =>
    token.type === "image" ? [markdownImageName(token.text, token.href)] : imageNames(childTokens(token)),
  );
}

export function markdownImageNames(body: string): string[] {
  return imageNames(markdown.lexer(body));
}

export function markdownInlineTokensText(tokens: Token[]): string {
  return inlineText(tokens);
}

export function markdownInlinePlainText(body: string): string {
  return inlineText(new markdown.Lexer(markdown.defaults).inlineTokens(body)).replace(/\s+/gu, " ").trim();
}

function listLines(token: Tokens.List, depth: number): string[] {
  const start = typeof token.start === "number" ? token.start : 1;
  return token.items.flatMap((item, index) => {
    const marker = token.ordered ? `${start + index}.` : "•";
    const indent = "  ".repeat(depth);
    const nested = item.tokens.filter(isList);
    const text = item.tokens
      .filter((child) => !isList(child))
      .map((child) => plainText(child))
      .filter(Boolean)
      .join(" ")
      .replace(/\n+/gu, " ")
      .trim();
    return [`${indent}${marker} ${text}`, ...nested.flatMap((list) => listLines(list, depth + 1))];
  });
}

function isList(token: Token): token is Tokens.List {
  return token.type === "list";
}

function blockText(token: Token): string {
  if (isList(token)) return listLines(token, 0).join("\n");
  switch (token.type) {
    case "code":
    case "blockMath":
      return typeof token.text === "string" ? token.text : token.raw;
    case "blockquote":
      return (token.tokens ?? []).map(blockText).filter(Boolean).join("\n");
    case "table":
      return [token.header, ...token.rows].map((row) => row.map(plainTextOf).join("\t")).join("\n");
    case "paragraph":
    case "heading":
    case "text":
      return inlineText(token.tokens ?? [], "\n");
  }
  return plainText(token).trim();
}

export function markdownPlainText(body: string): string {
  return markdown
    .lexer(body)
    .map(blockText)
    .filter((text) => text.trim())
    .join("\n\n")
    .trim();
}

const CHARACTER_REFERENCE = /&(?:#\d{1,7}|#[Xx][\dA-Fa-f]{1,6}|[A-Za-z]+);/gu;
const LAST_CODE_POINT = 0x10ffff;
const AMPERSAND_CODE_POINT = 38;
const REPLACEMENT_CHARACTER = "�";

type ShownReference = (reference: string, literal: boolean) => string;

interface CopyPart {
  raw: string;
  copied?: (reference: string) => string;
}

function numericReferenceText(reference: string, literal: boolean): string {
  if (literal || reference[1] !== "#") return reference;
  const hexadecimal = /^x/iu.test(reference.slice(2));
  const codePoint = Number.parseInt(reference.slice(hexadecimal ? 3 : 2, -1), hexadecimal ? 16 : 10);
  if (codePoint === 0 || codePoint > LAST_CODE_POINT || (codePoint >= 0xd800 && codePoint <= 0xdfff))
    return REPLACEMENT_CHARACTER;
  return codePoint === AMPERSAND_CODE_POINT ? "&amp;" : String.fromCodePoint(codePoint);
}

function tableCellText(shown: string, reference: string): string {
  return /[\n\r]/u.test(shown) ? reference : shown.replace(/[\\|]/gu, "\\$&");
}

function copyParts(token: Token, shown: ShownReference, inTable = false): CopyPart[] {
  const children = token.type === "link" || token.type === "image" ? [] : childTokens(token);
  if (children.length > 0) {
    const childInTable = inTable || token.type === "table";
    return [{ raw: "\n" }, ...children.flatMap((child) => copyParts(child, shown, childInTable)), { raw: "\n" }];
  }
  if (token.type !== "text") return [{ raw: token.raw }];
  const literal = "escaped" in token && token.escaped === true;
  return [
    {
      raw: token.raw,
      copied: (reference) => {
        const text = shown(reference, literal);
        return inTable ? tableCellText(text, reference) : text;
      },
    },
  ];
}

function copiedReferences(block: Token, shown: ShownReference): string[] {
  const source = block.raw.match(CHARACTER_REFERENCE) ?? [];
  if (source.length === 0) return [];
  const parts = copyParts(block, shown);
  const found = [
    ...parts
      .map((part) => part.raw)
      .join("")
      .matchAll(CHARACTER_REFERENCE),
  ];
  if (found.length !== source.length || found.some((match, index) => match[0] !== source[index])) return source;
  let index = 0;
  let end = parts[0]?.raw.length ?? 0;
  return found.map((match) => {
    while (end <= match.index && index < parts.length - 1) {
      index += 1;
      end += parts[index]?.raw.length ?? 0;
    }
    return parts[index]?.copied?.(match[0]) ?? match[0];
  });
}

export function markdownCopyText(
  body: string,
  chatTokens: (body: string) => Token[],
  shown: ShownReference = numericReferenceText,
): string {
  const source = body.match(CHARACTER_REFERENCE);
  if (!source) return body;
  const copied = chatTokens(body).flatMap((block) => copiedReferences(block, shown));
  if (copied.length !== source.length) return body;
  let index = 0;
  return body.replace(CHARACTER_REFERENCE, (reference) => copied[index++] ?? reference);
}

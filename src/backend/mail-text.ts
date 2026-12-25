import { replaceTags, withoutComments, withoutElements } from "./html-text";

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  bull: "•",
  middot: "·",
  zwnj: "",
  zwj: "",
  shy: "",
};

function codePointText(value: number): string {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "";
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/giu, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return codePointText(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return codePointText(Number.parseInt(body.slice(1), 10));
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

const BLOCK_TAGS =
  /<\s*(?:\/\s*)?(?:p|div|br|tr|li|ul|ol|table|h[1-6]|blockquote|section|article|header|footer|hr|pre)\b[^>]*>/giu;

export function closingTag(name: string): string {
  return `[\\s\\S]*?<\\s*/\\s*${name}\\s*>`;
}

export function htmlToText(html: string): string {
  const visible = withoutElements(
    withoutComments(html),
    /<\s*(script|style|head|title|template)\b/giu,
    closingTag,
  ).replace(/<\s*(?:script|style|head)\b[\s\S]*$/iu, "");
  const stripped = replaceTags(replaceTags(visible, BLOCK_TAGS, "\n"), /<[^>]*>/gu, "");
  return collapseBlankLines(
    decodeEntities(stripped)
      .split("\n")
      .map((line) => line.replace(/[ \t\f\v ]+/gu, " ").trim())
      .join("\n"),
  );
}

export function collapseBlankLines(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

const LEADING_MIME_HEADERS = /^(?:(?:content-[a-z-]+|mime-version)[ \t]*:[^\n]*\n(?:[ \t][^\n]*\n)*)+[ \t]*\n/iu;
const TEXT_PART_TYPE = /^content-type[ \t]*:[ \t]*text\/(?:plain|html)\b/imu;

export function withoutLeadingMimeHeaders(text: string): string {
  const block = LEADING_MIME_HEADERS.exec(`${text}\n\n`)?.[0];
  return block && TEXT_PART_TYPE.test(block) ? text.slice(block.length).trimStart() : text;
}

const INVISIBLE_FILLER = /\u00AD|\u034F|\u200B|\u2060|\uFEFF/gu;
const LONE_JOINERS = /(?<!\S)(?:\u200C|\u200D)+|(?<!\u200C|\u200D)(?:\u200C|\u200D)+(?!\S)/gu;

function withoutFiller(text: string): string {
  const visible = text.replace(INVISIBLE_FILLER, "").replace(LONE_JOINERS, "");
  return collapseBlankLines(
    visible
      .split("\n")
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .join("\n"),
  );
}

const WEB_ADDRESS = /\b(?:https?:\/\/|www\.)[^\s<>"]+/giu;
const STUB_TEXT_CHARS = 500;
const RICHER_HTML_FACTOR = 3;

function comparableText(text: string): string {
  return text.replace(WEB_ADDRESS, " ").replace(/\s+/gu, " ").trim().toLowerCase();
}

function saysMuchMore(htmlText: string, plain: string): boolean {
  const longHtml = comparableText(htmlText);
  const shortPlain = comparableText(plain);
  if (shortPlain === "") return longHtml !== "";
  if (longHtml.length < shortPlain.length * RICHER_HTML_FACTOR) return false;
  return shortPlain.length <= STUB_TEXT_CHARS || longHtml.includes(shortPlain);
}

export function richerHtmlText(plain: string, html: string, readable: (text: string) => string): string | null {
  if (html.length < comparableText(plain).length * RICHER_HTML_FACTOR) return null;
  const whole = withoutFiller(htmlToText(html));
  if (!saysMuchMore(whole, plain)) return null;
  const shown = readable(whole);
  return saysMuchMore(shown, readable(plain)) ? shown : null;
}

import { isDynamicRecord, isString } from "./runtime-values";

export type ChatPreviewKind = "html" | "mermaid";

const PREVIEW_LANGUAGES = new Map<string, ChatPreviewKind>([
  ["html", "html"],
  ["htm", "html"],
  ["xhtml", "html"],
  ["mermaid", "mermaid"],
  ["mmd", "mermaid"],
]);

export function chatPreviewKind(language: string | undefined): ChatPreviewKind | null {
  const name = language?.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  return PREVIEW_LANGUAGES.get(name) ?? null;
}

export const CHAT_HTML_PREVIEW_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export const CHAT_HTML_PREVIEW_TEXT_PROPERTIES = {
  fontFamily: "--openbot-preview-font-family",
  fontSize: "--openbot-preview-font-size",
  lineHeight: "--openbot-preview-line-height",
} as const;

const SYSTEM_TEXT_STYLE = "body{margin:0;padding:12px;font-family:system-ui,sans-serif}";

const CHAT_TEXT_STYLE = [
  ":where(html){",
  `font-family:var(${CHAT_HTML_PREVIEW_TEXT_PROPERTIES.fontFamily},system-ui,sans-serif);`,
  `font-size:var(${CHAT_HTML_PREVIEW_TEXT_PROPERTIES.fontSize},medium);`,
  `line-height:var(${CHAT_HTML_PREVIEW_TEXT_PROPERTIES.lineHeight},normal)}`,
  "body{margin:0;padding:12px}",
].join("");

export function chatHtmlPreviewDocument(html: string, options: { chatText?: boolean } = {}): string {
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CHAT_HTML_PREVIEW_POLICY}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<base target="_blank">',
    `<style>html{color-scheme:light;background:Canvas;color:CanvasText}${options.chatText ? CHAT_TEXT_STYLE : SYSTEM_TEXT_STYLE}</style>`,
    "</head><body>",
    html,
    "</body></html>",
  ].join("");
}

// Fork: upstream matched bare words (/img|image|icon|sprite|href|src|url|import|http|\/\/|\\|&#/), so a label that
// said "import" or "image" kept the diagram from drawing. Only syntax that can make a request counts now. It is
// checked on the source as written and again after HTML/Mermaid entities and CSS escapes are decoded, so an encoded
// address still counts. Mermaid here registers no icon packs, so an icon name alone loads nothing.
const MERMAID_REMOTE_CONTENT_SYNTAX = [
  // An address the browser would fetch: "https:host", "//host", "\\host".
  /\b(?:https?|wss?|ftps?|file):[^\s"'`<>]/iu,
  /[\\/]{2,}[^\s\\/"'`<>]/u,
  // Mermaid links and picture shapes: `click A href "…"`, `A@{ img: "…" }`.
  /^[ \t]*click\s.*\bhref\b/imu,
  /@\{[^}]{0,2000}?\bimg\s*:/iu,
  // An HTML tag with an attribute that loads something: <img src=…>, <image href=…>, <object data=…>.
  /<[a-z][^<>]{0,1000}?[\s/](?:src|srcset|srcdoc|href|xlink:href|poster|background|data|content|action|formaction)\s*=/iu,
  // CSS that loads something, in themeCSS, classDef, style or init config.
  /\burl\(/iu,
  /\b(?:-webkit-)?image(?:-set)?\(/iu,
  /\bcross-fade\(/iu,
  /@(?:import|font-face)\b/iu,
];

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  bsol: "\\",
  colon: ":",
  commat: "@",
  equals: "=",
  gt: ">",
  lpar: "(",
  lt: "<",
  newline: "\n",
  num: "#",
  period: ".",
  quot: '"',
  rpar: ")",
  semi: ";",
  sol: "/",
  tab: "\t",
};

function codePointText(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]{1,6});?|#x([0-9a-f]{1,6});/giu, (_, html?: string, mermaid?: string) =>
      codePointText(Number.parseInt(html ?? mermaid ?? "", 16)),
    )
    .replace(/&#(\d{1,7});?|#(\d{1,7});/gu, (_, html?: string, mermaid?: string) =>
      codePointText(Number(html ?? mermaid)),
    )
    .replace(/[&#]([a-z]{2,8});/giu, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function decodeCssEscapes(text: string): string {
  return text
    .replace(/\\([0-9a-f]{1,6})[ \t\n]?/giu, (_, hex: string) => codePointText(Number.parseInt(hex, 16)))
    .replace(/\\([^\n0-9a-f])/giu, "$1");
}

function hasRemoteSyntax(text: string): boolean {
  return MERMAID_REMOTE_CONTENT_SYNTAX.some((pattern) => pattern.test(text));
}

export function mermaidMayLoadRemoteContent(source: string): boolean {
  if (hasRemoteSyntax(source)) return true;
  let decoded = source;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decodeCssEscapes(decodeEntities(decoded));
    if (next === decoded) break;
    decoded = next;
    if (hasRemoteSyntax(decoded)) return true;
  }
  // The URL parser drops tabs and line breaks, so "ht<tab>tps:" still fetches.
  return hasRemoteSyntax(decoded.replace(/[\t\n\r]/gu, ""));
}

export const CHAT_MERMAID_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export interface MermaidSvgSize {
  width: number;
  height: number;
}

export function mermaidSvgSize(svg: string): MermaidSvgSize | null {
  const viewBox = /<svg\b[^>]*\bviewBox="([^"]+)"/u.exec(svg)?.[1];
  const [, , width, height] =
    viewBox
      ?.trim()
      .split(/[\s,]+/u)
      .map(Number) ?? [];
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

export function sizedMermaidSvg(svg: string): string {
  const size = mermaidSvgSize(svg);
  if (!size) return svg;
  return svg.replace(/<svg\b[^>]*>/u, (tag) =>
    tag
      .replace(/\s(?:width|height)="[^"]*"/gu, "")
      .replace(/\sstyle="[^"]*"/u, "")
      .replace(/^<svg/u, `<svg width="${size.width}" height="${size.height}"`),
  );
}

export function mermaidImageUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedMermaidSvg(svg))}`;
}

export type MermaidColorScheme = "light" | "dark";

export const MERMAID_SOURCE_LIMIT = 200_000;
export const MERMAID_SVG_LIMIT = 16_000_000;
export const MERMAID_MESSAGE_LIMIT = 2_000;

export interface MermaidRenderRequest {
  source: string;
  scheme: MermaidColorScheme;
}

export type MermaidRenderResult =
  | { status: "ready"; svg: string }
  | { status: "invalid"; message: string }
  | { status: "timeout" }
  | { status: "unavailable" };

function isMermaidColorScheme(value: unknown): value is MermaidColorScheme {
  return value === "light" || value === "dark";
}

export function parseMermaidRenderRequest(value: unknown): MermaidRenderRequest {
  if (!isDynamicRecord(value)) throw new Error("Invalid diagram request.");
  const { source, scheme } = value;
  if (!isString(source) || source.length === 0 || source.length > MERMAID_SOURCE_LIMIT) {
    throw new Error("Invalid diagram source.");
  }
  if (!isMermaidColorScheme(scheme)) throw new Error("Invalid diagram color scheme.");
  return { source, scheme };
}

export function decodeMermaidRenderResult(value: unknown): MermaidRenderResult {
  if (!isDynamicRecord(value)) throw new Error("Invalid diagram result.");
  const { status, svg, message } = value;
  if (status === "ready") {
    if (isString(svg) && svg.length > 0 && svg.length <= MERMAID_SVG_LIMIT) return { status, svg };
  } else if (status === "invalid") {
    if (isString(message)) return { status, message: message.slice(0, MERMAID_MESSAGE_LIMIT) };
  } else if (status === "timeout" || status === "unavailable") {
    return { status };
  }
  throw new Error("Invalid diagram result.");
}

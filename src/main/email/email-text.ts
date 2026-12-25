import { EMAIL_LIMITS } from "@openbot/contracts/ipc";
import { withoutComments, withoutElements } from "../../backend/html-text";
import { closingTag } from "../../backend/mail-text";

export function mailHtml(html: string | undefined): string | null {
  if (!html) return null;
  const cleaned = withoutElements(
    withoutComments(html),
    /<\s*(script|noscript|template|title)\b/giu,
    closingTag,
  ).trim();
  if (!cleaned || cleaned.length > EMAIL_LIMITS.html) return null;
  return cleaned;
}

export function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}

const QUOTE_HEADER_PATTERN =
  /^(?:on\b.*\bwrote:|am\b(?=.*:$).*\bschrieb\b.*:|le\b.*\ba écrit\s*:|-{2,}\s*original message\s*-{2,})$/iu;

export function previewText(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith(">")) continue;
    if (QUOTE_HEADER_PATTERN.test(line)) break;
    if (line) lines.push(line);
    if (lines.join(" ").length > EMAIL_LIMITS.preview) break;
  }
  return lines.join(" ").replace(/\s+/gu, " ").trim().slice(0, EMAIL_LIMITS.preview);
}

const REPLY_PREFIX = /^\s*(?:re|fwd?|fw|aw|sv|wg)\s*(?:\[\d+\]\s*)?:\s*/iu;

export function normalizeSubject(subject: string): string {
  let current = subject;
  for (let step = 0; step < 10 && REPLY_PREFIX.test(current); step += 1) current = current.replace(REPLY_PREFIX, "");
  return current.trim();
}

export function hasReplyPrefix(subject: string): boolean {
  return REPLY_PREFIX.test(subject);
}

function decodeCharset(buffer: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset?.trim() || "utf-8").decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

function decodeQuotedPrintable(text: string): Uint8Array {
  const joined = text.replace(/=\r?\n/gu, "");
  const bytes: number[] = [];
  for (let index = 0; index < joined.length; index += 1) {
    const char = joined[index];
    const hex = joined.slice(index + 1, index + 3);
    if (char === "=" && /^[0-9a-f]{2}$/iu.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else {
      bytes.push(...Buffer.from(char ?? "", "latin1"));
    }
  }
  return Uint8Array.from(bytes);
}

function decodeBase64(text: string): Uint8Array {
  const compact = text.replace(/[^A-Za-z0-9+/=]/gu, "");
  return Buffer.from(compact.slice(0, compact.length - (compact.length % 4)), "base64");
}

export function decodePart(
  content: Buffer,
  options: { encoding: string | undefined; charset: string | undefined; decoded: boolean },
): string {
  const encoding = options.decoded ? "" : (options.encoding ?? "").toLowerCase();
  const bytes =
    encoding === "base64"
      ? decodeBase64(content.toString("latin1"))
      : encoding === "quoted-printable"
        ? decodeQuotedPrintable(content.toString("latin1"))
        : content;
  return decodeCharset(bytes, options.charset);
}

export function messageIds(value: string | undefined | null): string[] {
  if (!value) return [];
  return [...value.matchAll(/<[^<>\s]{1,998}>/gu)].map((match) => match[0]);
}

export function parseHeaderBlock(headers: Buffer | undefined): Map<string, string> {
  const values = new Map<string, string>();
  if (!headers) return values;
  const unfolded = headers.toString("utf8").replace(/\r?\n[ \t]+/gu, " ");
  for (const line of unfolded.split(/\r?\n/u)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    values.set(name, values.has(name) ? `${values.get(name)} ${value}` : value);
  }
  return values;
}

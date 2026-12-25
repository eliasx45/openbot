import { SPEECH_LIMITS } from "@openbot/contracts/ipc";
import { joinDottedTokens } from "@openbot/contracts/speech-text";

const FIRST_PART_MINIMUM = 40;
const FIRST_PART_LENGTH = 80;
const PART_GROWTH = 3;
const PART_LENGTH = 400;
const SELECTION_PART_LENGTH = 200;
const SYNTHESIS_SHARE = 0.8;
const DOTTED_TOKEN = /\p{N}+(?:\.\p{N}+)+|[เ-ไ]?(?:\p{L}\p{M}*\.){2,}/gu;

export class SpeechParts {
  readonly #sentences: string[];
  readonly #growth: number;
  #last: string | undefined;

  constructor(text: string, locale: string | undefined, speed = 1) {
    const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
    this.#sentences = sentencesOf(text, segmenter)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    this.#growth = PART_GROWTH / Math.max(1, speed);
  }

  next(budget = Number.POSITIVE_INFINITY): string | undefined {
    const last = this.#last;
    const first = last === undefined;
    const length = first
      ? FIRST_PART_LENGTH
      : Math.min(PART_LENGTH, Math.max(FIRST_PART_LENGTH, Math.floor(last.length * this.#growth)));
    const limit = Math.min(length, Math.max(budget, FIRST_PART_LENGTH));
    let part = "";
    for (let sentence = this.#sentences[0]; sentence !== undefined; sentence = this.#sentences[0]) {
      const piece = sentence.length > length ? firstPiece(sentence, length) : sentence;
      if (part && part.length + piece.length + 1 > limit) break;
      part = part ? `${part} ${piece}` : piece;
      const rest = sentence.slice(piece.length).trim();
      if (rest) {
        this.#sentences[0] = rest;
        break;
      }
      this.#sentences.shift();
      if (part.length >= limit || (first && part.length >= FIRST_PART_MINIMUM)) break;
    }
    if (!part) return undefined;
    this.#last = part;
    return part.slice(0, SPEECH_LIMITS.maximumTextLength);
  }
}

export class SelectionSpeechParts {
  readonly #sentences: Intl.Segmenter;
  readonly #graphemes: Intl.Segmenter;
  #remaining: string;
  #lastLength = 0;

  constructor(text: string, locale: string | undefined) {
    this.#remaining = text.trim();
    this.#sentences = new Intl.Segmenter(locale, { granularity: "sentence" });
    this.#graphemes = new Intl.Segmenter(locale, { granularity: "grapheme" });
  }

  next(budget = Number.POSITIVE_INFINITY, speed = 1): string | undefined {
    if (!this.#remaining) return undefined;
    const growth = Math.floor((this.#lastLength * PART_GROWTH) / Math.max(1, speed));
    const limit = Math.max(FIRST_PART_LENGTH, Math.min(SELECTION_PART_LENGTH, growth, budget));
    const sample = this.#remaining.slice(0, limit + FIRST_PART_MINIMUM);
    let end = 0;
    let start = 0;
    for (const sentence of sentencesOf(sample, this.#sentences)) {
      const length = sentence.trimEnd().length;
      if (start + length > limit) break;
      if (length) end = start + length;
      start += sentence.length;
      if (end >= FIRST_PART_MINIMUM) break;
    }
    if (!end) end = firstPiece(sample, limit, this.#graphemes).length;
    const part = this.#remaining.slice(0, end);
    this.#remaining = this.#remaining.slice(end).trimStart();
    this.#lastLength = end;
    return part;
  }
}

export function partBudget(part: string, seconds: number, synthesisMs: number, speed: number): number {
  if (!part || synthesisMs <= 0) return Number.POSITIVE_INFINITY;
  const playMs = (seconds * 1000) / Math.max(speed, Number.EPSILON);
  return Math.floor((playMs * SYNTHESIS_SHARE * part.length) / synthesisMs);
}

function sentencesOf(text: string, segmenter: Intl.Segmenter): string[] {
  return joinDottedTokens(Array.from(segmenter.segment(text), ({ segment }) => segment));
}

function endOutsideDottedToken(sentence: string, limit: number): number {
  for (const { 0: token, index } of sentence.slice(0, limit * 2).matchAll(DOTTED_TOKEN)) {
    if (index >= limit) break;
    if (index > 0 && index + token.length > limit) return index;
  }
  return limit;
}

function firstPiece(sentence: string, limit: number, graphemes?: Intl.Segmenter): string {
  const window = sentence.slice(0, limit);
  const comma = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf("、"));
  if (comma > limit / 2) return window.slice(0, comma + 1).trimEnd();
  if (graphemes) {
    if (/\s/u.test(sentence.charAt(limit))) return window.trimEnd();
    const space = /\s+\S*$/u.exec(window)?.index;
    if (space) return window.slice(0, space);
    const boundary = graphemes.segment(sentence).containing(endOutsideDottedToken(sentence, limit))?.index;
    if (boundary) return window.slice(0, boundary);
  }
  const space = window.lastIndexOf(" ");
  if (space > limit / 2) return window.slice(0, space).trimEnd();
  const piece = window.slice(0, endOutsideDottedToken(sentence, limit));
  return /[\uD800-\uDBFF]$/u.test(piece) ? piece.slice(0, -1) : piece;
}

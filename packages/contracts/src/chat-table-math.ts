import type { Lexer, Tokens } from "marked";
import { chatMathStart, inlineChatMath } from "./chat-math";

const MATH_PIPE = "\uE000";

interface MaskedSource {
  source: string;
  masked: string;
  result: string;
}

const MASK_CACHE_LIMIT = 8;
const maskedSources: MaskedSource[] = [];

/**
 * Masks `*`, `_`, and `~` inside inline/display math spans so Markdown emphasis/strikethrough
 * tokenizers never split or close on math operators (used on desktop, mobile, and previews).
 */
export function maskEmphasisInMath(source: string, masked: string): string {
  if (chatMathStart(source) === undefined) return masked;
  const known = maskedSources.find(
    (entry) =>
      entry.masked === masked &&
      entry.source.length >= source.length &&
      entry.source.slice(entry.source.length - source.length) === source,
  );
  if (known) return known.result.slice(known.result.length - source.length);
  const result = maskedMath(source, masked.slice(masked.length - source.length));
  if (maskedSources.unshift({ source, masked, result }) > MASK_CACHE_LIMIT) maskedSources.pop();
  return result;
}

function maskedMath(source: string, tail: string): string {
  const candidates = /[$\\`]/gu;
  const parts: string[] = [];
  let copied = 0;
  for (let match = candidates.exec(source); match; match = candidates.exec(source)) {
    const index = match.index;
    const math = mathAt(source, index);
    if (math) {
      const end = index + math.length;
      parts.push(tail.slice(copied, index), tail.slice(index, end).replace(/[*_~]/gu, "a"));
      copied = end;
      candidates.lastIndex = end;
      continue;
    }
    candidates.lastIndex = index + (codeSpanLength(source, index) ?? (source[index] === "\\" ? 2 : 1));
  }
  parts.push(tail.slice(copied));
  return parts.join("");
}

/**
 * Splits a table row at its unescaped `|`. A `|` inside a formula (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`)
 * belongs to the formula, so `$\big|$` or `$|x|$` stay in one cell. When `keepCode` is true, a `|`
 * inside a closed inline code span (`` `|x|` ``, `` `string | number` ``) also stays in one cell.
 * `keepMath: false` gives the plain GFM split, for a row whose formula-aware split does not match
 * its delimiter row.
 */
export function splitTableRow(source: string, keepMath = true, keepCode = false): string[] {
  const cells: string[] = [];
  let start = 0;
  for (const pipe of scanTableRow(source, keepMath, keepCode).pipes) {
    cells.push(source.slice(start, pipe));
    start = pipe + 1;
  }
  cells.push(source.slice(start));
  return cells;
}

/**
 * marked's GFM `table` tokenizer with formula- and code-span-aware splitting: unescaped `|` inside
 * formulas and closed inline code spans are hidden from marked's own split and put back in the cells,
 * falling back to math-only and then plain GFM if a row had literal unmatched backticks across cells.
 * Each `\|` in a formula is kept as written.
 */
export function tokenizeTableWithMath(
  source: string,
  tableRule: RegExp,
  tokenize: (source: string) => Tokens.Table | undefined,
  lexer: Lexer,
): Tokens.Table | undefined {
  const region = tableRule.exec(source)?.[0];
  if (region === undefined) return undefined;
  let table: Tokens.Table | undefined;
  if (!source.includes(MATH_PIPE)) {
    const tail = source.slice(region.length);
    const maskedWithCode = maskTablePipes(region, true);
    if (maskedWithCode !== region) table = tokenize(maskedWithCode + tail);
    if (!table) {
      const maskedMathOnly = maskTablePipes(region, false);
      if (maskedMathOnly !== region && maskedMathOnly !== maskedWithCode) {
        table = tokenize(maskedMathOnly + tail);
      }
    }
    if (table) {
      unmaskMathPipes(table, lexer);
      table.raw = source.slice(0, table.raw.length);
    }
  }
  if (!table) table = tokenize(source);
  if (table) keepMathInTableCells(table, lexer);
  return table;
}

function scanTableRow(
  source: string,
  keepMath: boolean,
  keepCode: boolean,
): { pipes: number[]; math: [number, number][]; code: [number, number][] } {
  const pipes: number[] = [];
  const math: [number, number][] = [];
  const code: [number, number][] = [];
  let codeEnd = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (index >= codeEnd) {
      if (keepMath) {
        const formula = mathAt(source, index);
        if (formula) {
          math.push([index, index + formula.length]);
          index += formula.length - 1;
          continue;
        }
      }
      if (keepMath || keepCode) {
        const span = codeSpanAt(source, index);
        if (span !== undefined) {
          if (keepCode && span.closed) {
            code.push([index, index + span.length]);
            index += span.length - 1;
            continue;
          }
          codeEnd = index + span.length;
        }
      }
    }
    if (source[index] === "\\") {
      index += 1;
    } else if (source[index] === "|") {
      pipes.push(index);
    }
  }
  return { pipes, math, code };
}

function maskUnescapedPipes(segment: string): string {
  if (!segment.includes("|")) return segment;
  let result = "";
  for (let index = 0; index < segment.length; index += 1) {
    if (segment[index] === "|") {
      let slashes = 0;
      for (let cursor = index - 1; cursor >= 0 && segment[cursor] === "\\"; cursor -= 1) slashes += 1;
      result += slashes % 2 === 0 ? MATH_PIPE : "|";
    } else {
      result += segment[index];
    }
  }
  return result;
}

function maskTablePipes(region: string, keepCode: boolean): string {
  if (!/[$\\`]/u.test(region)) return region;
  const lines = region.split("\n");
  const expectedCols = lines[1] ? trimRowCells(splitTableRow(lines[1], false, false)).length : undefined;
  return lines
    .map((line, lineIndex) => {
      if (lineIndex === 1 || !line.includes("|")) return line;
      let maskCode = keepCode;
      if (maskCode && expectedCols !== undefined) {
        const withCodeCount = trimRowCells(splitTableRow(line, true, true)).length;
        const mathOnlyCount = trimRowCells(splitTableRow(line, true, false)).length;
        if (withCodeCount < expectedCols && mathOnlyCount === expectedCols) maskCode = false;
      }
      const scanned = scanTableRow(line, true, maskCode);
      let masked = line;
      for (const [start, end] of scanned.math) {
        masked = masked.slice(0, start) + masked.slice(start, end).replaceAll("|", MATH_PIPE) + masked.slice(end);
      }
      if (maskCode) {
        for (const [start, end] of scanned.code) {
          masked = masked.slice(0, start) + maskUnescapedPipes(masked.slice(start, end)) + masked.slice(end);
        }
      }
      return masked;
    })
    .join("\n");
}

function unmaskMathPipes(table: Tokens.Table, lexer: Lexer): void {
  for (const cell of [...table.header, ...table.rows.flat()]) {
    if (!cell.text.includes(MATH_PIPE)) continue;
    cell.text = cell.text.replaceAll(MATH_PIPE, "|");
    cell.tokens = lexer.inline(cell.text);
  }
}

export function mapTextOutsideMath(cell: string, mapText: (text: string) => string): string {
  let result = "";
  let text = "";
  let index = 0;
  while (index < cell.length) {
    const math = mathAt(cell, index);
    if (math) {
      result += mapText(text) + math;
      text = "";
      index += math.length;
      continue;
    }
    const length = codeSpanLength(cell, index) ?? (cell[index] === "\\" ? 2 : 1);
    text += cell.slice(index, index + length);
    index += length;
  }
  return result + mapText(text);
}

function keepMathInTableCells(table: Tokens.Table, lexer: Lexer): void {
  const lines = table.raw.split("\n");
  [table.header, ...table.rows].forEach((cells, row) => {
    const line = lines[row === 0 ? 0 : row + 1];
    if (!line?.includes("\\|")) return;
    const sources = markdownRowCells(line, cells.length);
    cells.forEach((cell, column) => {
      const source = sources[column];
      if (source === undefined || markdownCellText(source) !== cell.text) return;
      const text = mapTextOutsideMath(source, markdownCellText);
      if (text === cell.text) return;
      cell.text = text;
      cell.tokens = lexer.inline(text);
    });
  });
}

function mathAt(cell: string, index: number): string | undefined {
  if (cell[index] !== "$" && !cell.startsWith("\\(", index) && !cell.startsWith("\\[", index)) return undefined;
  return inlineChatMath(cell.slice(index))?.raw;
}

function codeSpanAt(cell: string, index: number) {
  if (cell[index] !== "`") return undefined;
  let fence = index;
  while (cell[fence] === "`") fence += 1;
  const width = fence - index;
  for (let cursor = fence; cursor < cell.length; ) {
    if (cell[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    let end = cursor;
    while (cell[end] === "`") end += 1;
    if (end - cursor === width) return { length: end - index, closed: true };
    cursor = end;
  }
  return { length: width, closed: false };
}

function codeSpanLength(cell: string, index: number): number | undefined {
  return codeSpanAt(cell, index)?.length;
}

function trimRowCells(cells: string[]): string[] {
  const trimmed = [...cells];
  if (!trimmed[0]?.trim()) trimmed.shift();
  if (!trimmed.at(-1)?.trim()) trimmed.pop();
  return trimmed.map((cell) => cell.trim());
}

function markdownRowCells(line: string, expectedColumns?: number): string[] {
  const withCode = trimRowCells(splitTableRow(line, true, true));
  if (expectedColumns === undefined || withCode.length === expectedColumns) return withCode;
  const mathOnly = trimRowCells(splitTableRow(line, true, false));
  if (mathOnly.length === expectedColumns) return mathOnly;
  const plain = trimRowCells(splitTableRow(line, false, false));
  return plain.length === expectedColumns ? plain : mathOnly;
}

function markdownCellText(source: string): string {
  return source.replace(/\\\|/gu, "|");
}

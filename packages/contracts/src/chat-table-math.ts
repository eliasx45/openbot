import type { Lexer, Tokens } from "marked";
import { inlineChatMath } from "./chat-math";

const MATH_PIPE = "\uE000";

/**
 * Splits a table row at its unescaped `|`. A `|` inside a formula (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`)
 * belongs to the formula, so `$\big|$` or `$|x|$` stay in one cell. `keepMath: false` gives the plain GFM
 * split, for a header row whose formula-aware split does not match its delimiter row.
 */
export function splitTableRow(source: string, keepMath = true): string[] {
  const cells: string[] = [];
  let start = 0;
  for (const pipe of scanTableRow(source, keepMath).pipes) {
    cells.push(source.slice(start, pipe));
    start = pipe + 1;
  }
  cells.push(source.slice(start));
  return cells;
}

/**
 * marked's GFM `table` tokenizer with the formula-aware split: the `|` inside formulas are hidden from
 * marked's own split and put back in the cells, then each `\|` in a formula is kept as written.
 */
export function tokenizeTableWithMath(
  source: string,
  tableRule: RegExp,
  tokenize: (source: string) => Tokens.Table | undefined,
  lexer: Lexer,
): Tokens.Table | undefined {
  const region = tableRule.exec(source)?.[0];
  if (region === undefined) return undefined;
  const masked = source.includes(MATH_PIPE) ? region : maskMathPipes(region);
  let table = masked === region ? undefined : tokenize(masked + source.slice(region.length));
  if (table) {
    unmaskMathPipes(table, lexer);
    table.raw = source.slice(0, table.raw.length);
  } else {
    table = tokenize(source);
  }
  if (table) keepMathInTableCells(table, lexer);
  return table;
}

function scanTableRow(source: string, keepMath: boolean): { pipes: number[]; math: [number, number][] } {
  const pipes: number[] = [];
  const math: [number, number][] = [];
  let codeEnd = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (keepMath && index >= codeEnd) {
      const formula = mathAt(source, index);
      if (formula) {
        math.push([index, index + formula.length]);
        index += formula.length - 1;
        continue;
      }
      const code = codeSpanLength(source, index);
      if (code !== undefined) codeEnd = index + code;
    }
    if (source[index] === "\\") {
      index += 1;
    } else if (source[index] === "|") {
      pipes.push(index);
    }
  }
  return { pipes, math };
}

function maskMathPipes(region: string): string {
  if (!/[$\\]/u.test(region)) return region;
  return region
    .split("\n")
    .map((line) => {
      if (!line.includes("|")) return line;
      let masked = line;
      for (const [start, end] of scanTableRow(line, true).math) {
        masked = masked.slice(0, start) + masked.slice(start, end).replaceAll("|", MATH_PIPE) + masked.slice(end);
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

export function keepMathInTableCells(table: Tokens.Table, lexer: Lexer): void {
  const lines = table.raw.split("\n");
  [table.header, ...table.rows].forEach((cells, row) => {
    const line = lines[row === 0 ? 0 : row + 1];
    if (!line?.includes("\\|")) return;
    const sources = markdownRowCells(line);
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

export function mathAt(cell: string, index: number): string | undefined {
  if (cell[index] !== "$" && !cell.startsWith("\\(", index) && !cell.startsWith("\\[", index)) return undefined;
  return inlineChatMath(cell.slice(index))?.raw;
}

export function codeSpanLength(cell: string, index: number): number | undefined {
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
    if (end - cursor === width) return end - index;
    cursor = end;
  }
  return width;
}

function markdownRowCells(line: string): string[] {
  const cells = splitTableRow(line);
  if (!cells[0]?.trim()) cells.shift();
  if (!cells.at(-1)?.trim()) cells.pop();
  return cells.map((cell) => cell.trim());
}

function markdownCellText(source: string): string {
  return source.replace(/\\\|/gu, "|");
}

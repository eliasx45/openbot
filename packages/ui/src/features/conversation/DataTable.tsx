import { mapTextOutsideMath, splitTableRow } from "@openbot/contracts/chat-table-math";
import { rangeTextWithFormulas } from "./math-plain-text";
export type DataTableAlignment = "left" | "center" | "right";

export interface DataTableBlock {
  type: "table";
  headers: string[];
  alignments: DataTableAlignment[];
  rows: string[][];
}

export interface ComparisonTableBlock {
  type: "comparison-table";
  headers: string[];
  rows: string[][];
}

export interface MessageTextBlock {
  type: "text";
  text: string;
}

export interface MessageCodeBlock {
  type: "code";
  code: string;
  language: string;
  filename?: string;
}

export type MessageContentBlock = ComparisonTableBlock | DataTableBlock | MessageCodeBlock | MessageTextBlock;

import { Button, Check, Copy } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import type { Tokens } from "marked";
import { createMemo, createSignal, For, onCleanup } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { firstTextDirection, plainTextDirectionOverride } from "../../content-direction";
import { useText } from "../../text";

type DataTableFormat = "markdown" | "csv";

export function DataTable(props: {
  table: Tokens.Table | DataTableBlock;
  renderCell?: (cell: Tokens.TableCell) => JSX.Element;
  selectionMessageId?: string | undefined;
}) {
  const source = createMemo((): Tokens.Table => {
    const block = props.table;
    if ("header" in block) return block;
    const cells = (values: string[], header: boolean): Tokens.TableCell[] =>
      values.map((text, index) => ({ text, tokens: [], header, align: block.alignments[index] ?? null }));
    return {
      type: "table",
      raw: dataTableMarkdown(block),
      header: cells(block.headers, true),
      align: block.alignments,
      rows: block.rows.map((row) => cells(row, false)),
    };
  });

  const { t } = useText();
  const [copied, setCopied] = createSignal<DataTableFormat | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let table: HTMLTableElement | undefined;
  onCleanup(() => {
    if (copiedTimer) clearTimeout(copiedTimer);
  });

  const copy = async (format: DataTableFormat) => {
    const text =
      format === "markdown"
        ? source()
            .raw.replace(/^[ \t]+/gmu, "")
            .trimEnd()
            .split("\n")
            .map((line, index) =>
              index === 1
                ? `| ${source()
                    .align.map((a) => (a === "center" ? ":---:" : a === "right" ? "---:" : "---"))
                    .join(" | ")} |`
                : line,
            )
            .join("\n")
        : dataTableCsv([...(table?.rows ?? [])].map((row) => [...row.cells].map(renderedCellText)));
    try {
      await navigator.clipboard.writeText(text);
      setCopied(format);
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(null), 1_500);
    } catch {
      setCopied(null);
    }
  };

  const copyButton = (format: DataTableFormat, label: string) => (
    <Button type="button" variant="ghost" size="xs" class="message-code-copy" onClick={() => void copy(format)}>
      <span class="message-code-copy-icons" aria-hidden="true">
        <span data-visible={copied() !== format ? "true" : undefined}>
          <Copy />
        </span>
        <span data-visible={copied() === format ? "true" : undefined}>
          <Check />
        </span>
      </span>
      <span>{copied() === format ? t("common.copied") : label}</span>
    </Button>
  );

  return (
    <div class="message-data-table-frame">
      <ScrollEdges
        axis="x"
        class="message-table-frame"
        viewClass="message-data-table-scroll"
        label={t("chat.table.data")}
      >
        <table
          ref={(element) => (table = element)}
          class="message-data-table"
          data-selection-message-id={props.selectionMessageId}
          style={`--message-data-table-columns: ${source().header.length}`}
          dir={firstTextDirection([...source().header, ...source().rows.flat()].map((cell) => cell.text))}
        >
          <TableRows table={source()} renderCell={(cell) => (props.renderCell ? props.renderCell(cell) : cell.text)} />
        </table>
      </ScrollEdges>
      <div class="message-data-table-actions">
        {copyButton("markdown", t("chat.table.copyMarkdown"))}
        {copyButton("csv", t("chat.table.copyCsv"))}
      </div>
    </div>
  );
}

export function TableRows(props: {
  table: Tokens.Table;
  renderCell: (cell: Tokens.TableCell, column: number) => JSX.Element;
  cellDirection?: (cell: Tokens.TableCell) => "rtl" | undefined;
}) {
  const direction = (cell: Tokens.TableCell) =>
    props.cellDirection ? props.cellDirection(cell) : plainTextDirectionOverride(cell.text);
  return (
    <>
      <thead>
        <tr>
          <For each={props.table.header}>
            {(cell, index) => (
              <th scope="col" data-align={cell.align} dir={direction(cell)}>
                {props.renderCell(cell, index())}
              </th>
            )}
          </For>
        </tr>
      </thead>
      <tbody>
        <For each={props.table.rows}>
          {(row) => (
            <tr>
              <For each={row}>
                {(cell, index) => (
                  <td data-align={cell.align} dir={direction(cell)}>
                    {props.renderCell(cell, index())}
                  </td>
                )}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </>
  );
}

export function dataTableCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((cells) => cells.map((cell) => (/[",\r\n]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)).join(","))
    .join("\n");
}

export function dataTableMarkdown(table: Pick<DataTableBlock, "headers" | "alignments" | "rows">): string {
  const row = (cells: readonly string[]) =>
    `| ${cells.map((cell) => mapTextOutsideMath(cell, escapedCellText)).join(" | ")} |`;
  const separator = table.headers.map((_, index) => {
    const alignment = table.alignments[index];
    return alignment === "center" ? ":---:" : alignment === "right" ? "---:" : "---";
  });
  return [row(table.headers), `| ${separator.join(" | ")} |`, ...table.rows.map(row)].join("\n");
}

function escapedCellText(text: string): string {
  return text.replace(/\\(?=\||$)/gu, "\\\\").replace(/\|/gu, "\\|");
}

function renderedCellText(cell: HTMLTableCellElement): string {
  if (!cell.querySelector(".katex")) return cell.innerText.trim();
  const range = cell.ownerDocument.createRange();
  range.selectNodeContents(cell);
  return rangeTextWithFormulas(range)
    .replace(/\s*\n\s*/gu, " ")
    .trim();
}

export function messageContentBlocks(body: string, streaming = false): MessageContentBlock[] {
  const lines = body.split("\n");
  const blocks: MessageContentBlock[] = [];
  let textLines: string[] = [];
  let foundStructuredBlock = false;

  const flushText = () => {
    while (textLines[0] === "") textLines.shift();
    while (textLines.at(-1) === "") textLines.pop();
    if (textLines.length > 0) blocks.push({ type: "text", text: textLines.join("\n") });
    textLines = [];
  };

  for (let index = 0; index < lines.length; ) {
    const code = parseCodeAt(lines, index, streaming);
    if (code && isMathFence(code.block)) {
      textLines.push(...lines.slice(index, code.nextIndex));
      index = code.nextIndex;
      continue;
    }
    if (code) {
      flushText();
      blocks.push(code.block);
      foundStructuredBlock = true;
      index = code.nextIndex;
      continue;
    }

    const table = parseTableAt(lines, index, streaming && !body.endsWith("\n"));
    if (!table) {
      textLines.push(lines[index] ?? "");
      index += 1;
      continue;
    }
    if (isListItemContent(lines[index] ?? "", textLines)) {
      textLines.push(...lines.slice(index, table.nextIndex));
      index = table.nextIndex;
      continue;
    }

    flushText();
    blocks.push(table.block);
    foundStructuredBlock = true;
    index = table.nextIndex;
  }

  flushText();
  return foundStructuredBlock ? blocks : [{ type: "text", text: body }];
}

export function reuseUnchangedBlocks(
  previous: readonly MessageContentBlock[],
  next: MessageContentBlock[],
): MessageContentBlock[] {
  return next.map((block, index) => {
    const earlier = previous[index];
    if (!earlier) return block;
    if (sameContentBlock(earlier, block)) return earlier;
    if (earlier.type === "table" && block.type === "table") {
      return {
        ...block,
        headers: sameRow(earlier.headers, block.headers) ? earlier.headers : block.headers,
        alignments: sameRow(earlier.alignments, block.alignments) ? earlier.alignments : block.alignments,
        rows: reuseUnchangedRows(earlier.rows, block.rows),
      };
    }
    if (earlier.type === "comparison-table" && block.type === "comparison-table") {
      return {
        ...block,
        headers: sameRow(earlier.headers, block.headers) ? earlier.headers : block.headers,
        rows: reuseUnchangedRows(earlier.rows, block.rows),
      };
    }
    return block;
  });
}

function reuseUnchangedRows(earlier: readonly string[][], rows: string[][]): string[][] {
  return rows.map((row, index) => {
    const before = earlier[index];
    return before && sameRow(before, row) ? before : row;
  });
}

function sameRow<T>(earlier: readonly T[], row: readonly T[]): boolean {
  return earlier.length === row.length && earlier.every((cell, index) => cell === row[index]);
}

function sameContentBlock(earlier: MessageContentBlock, block: MessageContentBlock): boolean {
  switch (earlier.type) {
    case "text":
      return block.type === "text" && earlier.text === block.text;
    case "code":
      return (
        block.type === "code" &&
        earlier.code === block.code &&
        earlier.language === block.language &&
        earlier.filename === block.filename
      );
    case "table":
      return (
        block.type === "table" &&
        sameRows(
          [earlier.headers, earlier.alignments, ...earlier.rows],
          [block.headers, block.alignments, ...block.rows],
        )
      );
    case "comparison-table":
      return (
        block.type === "comparison-table" &&
        sameRows([earlier.headers, ...earlier.rows], [block.headers, ...block.rows])
      );
  }
}

function sameRows(earlier: readonly (readonly string[])[], rows: readonly (readonly string[])[]): boolean {
  return (
    earlier.length === rows.length &&
    earlier.every((row, index) => {
      const other = rows[index];
      return other !== undefined && sameRow(row, other);
    })
  );
}

function parseCodeAt(
  lines: string[],
  startIndex: number,
  streaming: boolean,
): { block: MessageCodeBlock; nextIndex: number } | null {
  const opening = /^( {0,3})(?:(`{3,})([^`]*)|(~{3,})(.*))$/u.exec(lines[startIndex] ?? "");
  if (!opening) return null;

  const indent = opening[1]?.length ?? 0;
  const fence = opening[2] ?? opening[4] ?? "```";
  const closingPattern = new RegExp(`^(?: {0,3})${fence[0]}{${fence.length},}\\s*$`, "u");
  let closingIndex = startIndex + 1;
  while (closingIndex < lines.length && !closingPattern.test(lines[closingIndex] ?? "")) closingIndex += 1;

  const hasClosingFence = closingIndex < lines.length;
  if (!hasClosingFence && !streaming) return null;

  const { language, filename } = parseCodeInfo(opening[3] ?? opening[5] ?? "");
  return {
    block: {
      type: "code",
      code: lines
        .slice(startIndex + 1, hasClosingFence ? closingIndex : lines.length)
        .map((line) => withoutFenceIndent(line, indent))
        .join("\n"),
      language,
      ...(filename ? { filename } : {}),
    },
    nextIndex: hasClosingFence ? closingIndex + 1 : lines.length,
  };
}

function withoutFenceIndent(line: string, indent: number): string {
  let start = 0;
  while (start < indent && line[start] === " ") start += 1;
  return line.slice(start);
}

function isMathFence(block: MessageCodeBlock): boolean {
  return block.language.toLowerCase() === "math";
}

export function parseCodeInfo(info: string): { language: string; filename?: string } {
  const [language = "", ...filenameParts] = info.trim().split(/\s+/u).filter(Boolean);
  const filename = filenameParts.join(" ");
  return {
    language,
    ...(filename ? { filename } : {}),
  };
}

function parseTableAt(
  lines: string[],
  startIndex: number,
  incompleteLastLine: boolean,
): { block: ComparisonTableBlock | DataTableBlock; nextIndex: number } | null {
  if (startIndex + 2 >= lines.length) return null;
  if (incompleteLastLine && startIndex + 1 === lines.length - 1) return null;

  const separatorCells = parseRow(lines[startIndex + 1] ?? "", false, false);
  const headers = separatorCells ? parseRowForColumns(lines[startIndex] ?? "", separatorCells.length, true) : null;
  if (!headers || headers.length < 2 || !separatorCells || separatorCells.length !== headers.length) return null;

  const alignments: DataTableAlignment[] = [];
  for (const separator of separatorCells) {
    const alignment = separatorAlignment(separator);
    if (!alignment) return null;
    alignments.push(alignment);
  }

  const rows: string[][] = [];
  let nextIndex = startIndex + 2;
  while (nextIndex < lines.length) {
    if (incompleteLastLine && nextIndex === lines.length - 1) break;
    const line = lines[nextIndex] ?? "";
    const row = parseRowForColumns(line, headers.length, false);
    if (!row) {
      if (hasUnescapedPipe(line.trim())) return null;
      break;
    }
    if (row.length > headers.length) return null;
    while (row.length < headers.length) row.push("");
    rows.push(row);
    nextIndex += 1;
  }
  if (rows.length === 0) return null;

  if (headers.length >= 3 && rows.every((row) => row.slice(1).every(isComparisonValue))) {
    return {
      block: {
        type: "comparison-table",
        headers,
        rows,
      },
      nextIndex,
    };
  }

  return {
    block: {
      type: "table",
      headers,
      alignments,
      rows,
    },
    nextIndex,
  };
}

const LIST_ITEM_LINE = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\S/u;
const THEMATIC_BREAK_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/u;
const INDENTED_CODE_DEPTH = 4;

function leadingSpaces(line: string): number {
  return line.length - line.trimStart().length;
}

function listItemContentOffset(line: string): number | undefined {
  if (THEMATIC_BREAK_LINE.test(line)) return undefined;
  return LIST_ITEM_LINE.exec(line)?.[1]?.length;
}

function isListItemContent(line: string, textBefore: readonly string[]): boolean {
  const indent = leadingSpaces(line);
  if (indent === 0) return false;
  for (let index = textBefore.length - 1; index >= 0; index -= 1) {
    const previous = textBefore[index] ?? "";
    if (previous.trim() === "") continue;
    const offset = listItemContentOffset(previous);
    if (offset !== undefined) return indent >= offset && indent < offset + INDENTED_CODE_DEPTH;
    if (leadingSpaces(previous) === 0) return false;
  }
  return false;
}

function isComparisonValue(value: string): boolean {
  return value === "✓" || value === "—";
}

function parseRowForColumns(line: string, expectedColumns: number, allowPlainFallback: boolean): string[] | null {
  const withCode = parseRow(line, true, true);
  if (withCode && withCode.length === expectedColumns) return withCode;
  const mathOnly = parseRow(line, true, false);
  if (mathOnly && mathOnly.length === expectedColumns) return mathOnly;
  if (allowPlainFallback) {
    const plain = parseRow(line, false, false);
    if (plain && plain.length === expectedColumns) return plain;
    return withCode ?? mathOnly ?? plain;
  }
  return withCode ?? mathOnly;
}

function parseRow(line: string, keepMath = true, keepCode = true): string[] | null {
  let source = line.trim();
  if (!hasUnescapedPipe(source)) return null;
  if (source.startsWith("|")) source = source.slice(1);
  if (endsWithUnescapedPipe(source)) source = source.slice(0, -1);

  const cells = splitTableRow(source, keepMath, keepCode).map((cell) =>
    mapTextOutsideMath(cell.trim(), unescapedCellText),
  );
  return cells.length >= 2 ? cells : null;
}

function unescapedCellText(text: string): string {
  return text.replace(/((?:^|[^\\])(?:\\\\)*)\\\|/gu, "$1|");
}

function hasUnescapedPipe(value: string): boolean {
  if (!value.includes("|")) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "|") continue;
    let slashCount = 0;
    for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashCount += 1;
    if (slashCount % 2 === 0) return true;
  }
  return false;
}

function endsWithUnescapedPipe(value: string): boolean {
  if (!value.endsWith("|")) return false;
  let slashCount = 0;
  for (let index = value.length - 2; index >= 0 && value[index] === "\\"; index -= 1) slashCount += 1;
  return slashCount % 2 === 0;
}

function separatorAlignment(value: string): DataTableAlignment | null {
  if (!/^:?-+:?$/u.test(value)) return null;
  if (value.startsWith(":") && value.endsWith(":")) return "center";
  return value.endsWith(":") ? "right" : "left";
}

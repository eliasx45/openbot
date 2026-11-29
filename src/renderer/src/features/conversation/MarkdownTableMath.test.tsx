import type { AgentMessage } from "@openbot/ui/data";
import { messageContentBlocks } from "@openbot/ui/features/conversation/DataTable";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeAll, describe, expect, it, vi } from "vitest";

const PMATRIX = String.raw`\begin{pmatrix}1&-2&-1\\-1&1&0\\-1&0&-1\end{pmatrix}`;
const BMATRIX = String.raw`\begin{bmatrix}a&b\\c&d\end{bmatrix}`;
const SCALED_MATRIX = String.raw`\frac{1}{\sqrt{2}}\begin{pmatrix}1&1\\1&-1\end{pmatrix}`;
const UNIT_BALL = String.raw`\{v \in \mathbb{R}^3 : \|v\| \le 1\}`;
const COLUMN = String.raw`\begin{bmatrix}1\\2\end{bmatrix}`;
const BIG_BAR = String.raw`$M=\big(f(e_1)\ \big|\ f(e_2)\big)$`;
const OWL_TABLE = [
  "| Step | General | Here |",
  "|---|---|---|",
  "| Image of brick 1 | $f(e_1)$ | $f(1,0)=(1+0,\\ 2\\cdot 1)=(1,2)$ |",
  "| Image of brick 2 | $f(e_2)$ | $f(0,1)=(0+1,\\ 0)=(1,0)$ |",
  `| Stack as columns | ${BIG_BAR} |`,
].join("\n");

function formulaTex(formula: string): string {
  return formula.replace(/^(?:\$\$|\$|\\[([])|(?:\$\$|\$|\\[)\]])$/gu, "");
}

function tableBody(cell: string): string {
  return ["| Matrix | Value |", "|---|---|", `| case | ${cell} |`].join("\n");
}

function replyMessage(body: string): AgentMessage {
  return { id: "table-math-reply", author: "agent", body, time: "11:21", attachments: [] };
}

function renderReply(body: string) {
  return render(() => (
    <MessageBody
      message={replyMessage(body)}
      agents={[]}
      onSelectAgent={vi.fn()}
      onOpenLink={vi.fn()}
      onPreview={vi.fn()}
      onAttachmentAction={vi.fn()}
    />
  ));
}

function renderMarkdown(body: string) {
  return render(() => <MarkdownMessageText body={body} agents={[]} onSelectAgent={vi.fn()} onOpenLink={vi.fn()} />);
}

function bodyRow(container: HTMLElement): HTMLTableRowElement {
  return tableRow(container, "tbody tr");
}

function tableRow(container: HTMLElement, selector: string): HTMLTableRowElement {
  const row = container.querySelector(selector);
  if (!(row instanceof HTMLTableRowElement)) throw new Error("no table row");
  return row;
}

function valueCell(container: HTMLElement): HTMLTableCellElement {
  const cell = bodyRow(container).cells[1];
  if (!cell) throw new Error("no value cell");
  return cell;
}

function typesetTex(cell: Element): string[] {
  return Array.from(cell.querySelectorAll("annotation"), (annotation) => annotation.textContent ?? "");
}

beforeAll(async () => {
  const { container } = renderMarkdown("$x$");
  await waitFor(() => expect(typesetTex(container)).toEqual(["x"]));
  cleanup();
});

describe.each([
  ["a reply's table", renderReply],
  ["a Markdown table", renderMarkdown],
])("math in %s", (_name, renderTable) => {
  it("typesets a pmatrix with its row breaks", () => {
    const { container } = renderTable(tableBody(`$${PMATRIX}$`));
    expect(typesetTex(valueCell(container))).toEqual([PMATRIX]);
    expect(valueCell(container).textContent).not.toContain("$");
  });

  it("typesets a bmatrix with its row breaks and column separators", () => {
    const { container } = renderTable(tableBody(`$${BMATRIX}$`));
    expect(typesetTex(valueCell(container))).toEqual([BMATRIX]);
  });

  it("typesets a fraction next to a matrix", () => {
    const { container } = renderTable(tableBody(`$${SCALED_MATRIX}$`));
    expect(typesetTex(valueCell(container))).toEqual([SCALED_MATRIX]);
  });

  it("keeps escaped braces and an escaped bar in the formula, and the bar does not split the cell", () => {
    const { container } = renderTable(tableBody(`$${UNIT_BALL}$`));
    expect(bodyRow(container).cells).toHaveLength(2);
    expect(typesetTex(valueCell(container))).toEqual([UNIT_BALL]);
  });

  it("typesets two formulas in one cell", () => {
    const { container } = renderTable(tableBody(`$A$ and $${BMATRIX}$`));
    expect(typesetTex(valueCell(container))).toEqual(["A", BMATRIX]);
  });

  it("typesets display math in a cell", () => {
    const { container } = renderTable(tableBody(`$$${PMATRIX}$$`));
    expect(typesetTex(valueCell(container))).toEqual([PMATRIX]);
  });

  it("keeps a backslash escape in the text outside the formula", () => {
    const { container } = renderTable(tableBody(String.raw`x \\ y, $${COLUMN}$`));
    expect(typesetTex(valueCell(container))).toEqual([COLUMN]);
    expect(valueCell(container).textContent).toMatch(/^x \\ y, /u);
  });

  it("shows escaped text without math as before", () => {
    const { container } = renderTable(tableBody(`${String.raw`a \\ b, \*not bold\* costs $5.00, `}\`a\\|b\``));
    expect(typesetTex(valueCell(container))).toEqual([]);
    expect(valueCell(container).textContent).toBe(String.raw`a \ b, *not bold* costs $5.00, a|b`);
  });

  it.each([
    ["\\big| in a matrix of columns", BIG_BAR],
    ["\\mid in a set", String.raw`$\{x \mid x > 0\}$`],
    ["an absolute value", "$|x|$"],
    ["a norm with escaped bars", String.raw`$\|v\|$`],
    ["a bar in display math", "$$a|b$$"],
    ["an absolute value in \\(…\\)", String.raw`\(|x|\)`],
  ])("keeps %s in one cell and typesets it", (_name, formula) => {
    const { container } = renderTable(tableBody(formula));
    expect(bodyRow(container).cells).toHaveLength(2);
    expect(typesetTex(valueCell(container))).toEqual([formulaTex(formula)]);
    expect(valueCell(container).textContent).not.toMatch(/\$|\\\(/u);
  });

  it("splits at a column separator right after a formula", () => {
    const { container } = renderTable(["| A | B | C |", "|---|---|---|", "| a | $|x|$| b |"].join("\n"));
    const cells = bodyRow(container).cells;
    expect(cells).toHaveLength(3);
    expect([cells[0]?.textContent, cells[2]?.textContent]).toEqual(["a", "b"]);
    expect(typesetTex(cells[1] ?? bodyRow(container))).toEqual(["|x|"]);
  });

  it("keeps an escaped bar outside math in the cell", () => {
    const { container } = renderTable(tableBody(String.raw`a \| b`));
    expect(bodyRow(container).cells).toHaveLength(2);
    expect(valueCell(container).textContent).toBe("a | b");
  });

  it("splits a row with prices as before", () => {
    const { container } = renderTable(["| A | B |", "|---|---|", "| costs $5 | $10 |"].join("\n"));
    expect(Array.from(bodyRow(container).cells, (cell) => cell.textContent)).toEqual(["costs $5", "$10"]);
    expect(typesetTex(bodyRow(container))).toEqual([]);
  });

  it("shows Owl's table with the matrix of columns typeset", () => {
    const { container } = renderTable(OWL_TABLE);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    const last = tableRow(container, "tbody tr:last-child");
    expect(last.cells).toHaveLength(3);
    expect(last.cells[0]?.textContent).toBe("Stack as columns");
    expect(typesetTex(last)).toEqual([formulaTex(BIG_BAR)]);
    expect(last.textContent).not.toContain("$");
  });

  it("reads a formula with a bar in the header", () => {
    const { container } = renderTable(["| $|x|$ | B |", "|---|---|", "| 1 | 2 |"].join("\n"));
    const header = tableRow(container, "thead tr");
    expect(header.cells).toHaveLength(2);
    expect(typesetTex(header)).toEqual(["|x|"]);
  });
});

describe("a reply's table with a bar in a formula", () => {
  it("copies the formula as written", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderReply(["| Step | General |", "|---|---|", `| Stack as columns | ${BIG_BAR} |`].join("\n"));
    fireEvent.click(screen.getByText("Copy as Markdown"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] ?? "";
    expect(copied).toBe(["| Step | General |", "| --- | --- |", `| Stack as columns | ${BIG_BAR} |`].join("\n"));
    const block = messageContentBlocks(copied)[0];
    expect(block?.type === "table" ? block.rows : []).toEqual([["Stack as columns", BIG_BAR]]);
  });

  it("keeps a streaming row with an unclosed formula out of the table until its line ends", () => {
    const head = ["| Step | General |", "|---|---|", "| One | $|x|$ |"].join("\n");
    const partial = `${head}\n| Stack as columns | $M=\\big(f(e_1)\\ \\big|\\ f`;
    const blocks = messageContentBlocks(partial, true);
    expect(blocks[0]?.type === "table" ? blocks[0].rows : []).toEqual([["One", "$|x|$"]]);
    expect(blocks[1]).toEqual({ type: "text", text: String.raw`| Stack as columns | $M=\big(f(e_1)\ \big|\ f` });
    const done = messageContentBlocks(`${head}\n| Stack as columns | ${BIG_BAR} |\n`, true);
    expect(done[0]?.type === "table" ? done[0].rows : []).toEqual([
      ["One", "$|x|$"],
      ["Stack as columns", BIG_BAR],
    ]);
  });
});

describe("copying a reply's table with math", () => {
  it("copies the formulas as they were written", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderReply(
      ["| Matrix | Value |", "|---|---|", `| $A$ (std) | $${PMATRIX}$ |`, `| ball | $${UNIT_BALL}$ |`].join("\n"),
    );

    fireEvent.click(screen.getByText("Copy as Markdown"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toBe(
      ["| Matrix | Value |", "| --- | --- |", `| $A$ (std) | $${PMATRIX}$ |`, `| ball | $${UNIT_BALL}$ |`].join("\n"),
    );
  });
});

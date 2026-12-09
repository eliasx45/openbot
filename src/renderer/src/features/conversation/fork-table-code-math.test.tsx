// Fork (docs/fork/FEATURES.md, "#199 Pipes in code spans and backslashes in table cells"):
// tables with `|` inside inline code spans (e.g. `|x|`, `string | number`) stay intact, backslashes inside
// code spans are not eaten, and literal unmatched backticks across cells still fall back cleanly.
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import type { AgentMessage } from "@openbot/ui/data";
import { messageContentBlocks } from "@openbot/ui/features/conversation/DataTable";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { liveActivityMarkdown } from "../../../../../packages/team-client/src/live-activity-text";

const OWL_POWER_SERIES_TABLE = [
  String.raw`### ⚡ Quick Pattern Table for $x^{\varphi(n)}$`,
  `${String.raw`| Power $\varphi(n)$ | Limit `}\`< 1\` | Isolate \`|x|\` | $R$ |`,
  "|---|---|---|---|",
  String.raw`| $x^n$ | $L|x| < 1$ | $|x| < \frac{1}{L}$ | $\frac{1}{L}$ |`,
  String.raw`| $x^{2n}$ | $L|x|^2 < 1$ | $|x| < \frac{1}{\sqrt{L}}$ | $\frac{1}{\sqrt{L}}$ |`,
  String.raw`| $x^{3n}$ | $L|x|^3 < 1$ | $|x| < \frac{1}{\sqrt[3]{L}}$ | $\frac{1}{\sqrt[3]{L}}$ |`,
  String.raw`| $x^{n^2}$ *(e.g. $\sum 2^n x^{n^2}$)* | $2|x|^{2n+1} \to 0$ iff $|x|<1$ | $|x| < 1$ | $1$ |`,
].join("\n");

function renderReply(body: string) {
  const message: AgentMessage = { id: "table-code-reply", author: "agent", body, time: "06:43", attachments: [] };
  return render(() => (
    <MessageBody
      message={message}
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

function typesetTex(element: Element): string[] {
  return Array.from(element.querySelectorAll("annotation"), (annotation) => annotation.textContent ?? "");
}

beforeAll(async () => {
  const { container } = renderMarkdown("$x$");
  await waitFor(() => expect(typesetTex(container)).toEqual(["x"]));
  cleanup();
});

describe.each([
  ["a reply's table", renderReply],
  ["a Markdown table", renderMarkdown],
])("code spans and math in %s (#199)", (_name, renderTable) => {
  it("renders Owl's power-series table with `|x|` in the header and math pipes in body rows", () => {
    const { container } = renderTable(OWL_POWER_SERIES_TABLE);
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    const headerCells = table?.querySelectorAll("thead th") ?? [];
    expect(headerCells).toHaveLength(4);
    expect(headerCells[2]?.querySelector("code")?.textContent).toBe("|x|");
    const rows = table?.querySelectorAll("tbody tr") ?? [];
    expect(rows).toHaveLength(4);
    const firstRow = rows[0];
    expect(firstRow).toBeDefined();
    expect(firstRow?.querySelectorAll("td")).toHaveLength(4);
    expect(firstRow ? typesetTex(firstRow) : []).toEqual([
      "x^n",
      "L|x| < 1",
      String.raw`|x| < \frac{1}{L}`,
      String.raw`\frac{1}{L}`,
    ]);
    expect(container.textContent).not.toContain("|---|");
  });

  it("keeps unescaped pipes inside code spans when the table has no math at all", () => {
    const md = ["| Prop | Type |", "|---|---|", "| id | `string | number` |", "| cmd | `ls | grep foo` |"].join("\n");
    const { container } = renderTable(md);
    const rows = container.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelectorAll("td")[1]?.querySelector("code")?.textContent).toBe("string | number");
    expect(rows[1]?.querySelectorAll("td")[1]?.querySelector("code")?.textContent).toBe("ls | grep foo");
  });

  it("keeps both `|x|` code span and escaped math norm `\\|v\\|` in the same row", () => {
    const md = ["| Code | Norm |", "|---|---|", `| \`|x|\` ${String.raw`| $\|v\|$ |`}`].join("\n");
    const { container } = renderTable(md);
    const cells = container.querySelectorAll("tbody tr td");
    expect(cells).toHaveLength(2);
    expect(cells[0]?.querySelector("code")?.textContent).toBe("|x|");
    const normCell = cells[1];
    expect(normCell ? typesetTex(normCell) : []).toEqual([String.raw`\|v\|`]);
  });

  it("still unescapes GFM-escaped pipes `\\|` inside a code span", () => {
    const md = ["| Code | Note |", "|---|---|", "| `a\\|b` | ok |"].join("\n");
    const { container } = renderTable(md);
    const cells = container.querySelectorAll("tbody tr td");
    expect(cells).toHaveLength(2);
    expect(cells[0]?.querySelector("code")?.textContent).toBe("a|b");
  });

  it("preserves double backslashes inside inline code spans in table cells", () => {
    const md = ["| OS | Path |", "|---|---|", "| Win | `C:\\\\Users\\\\USER` |"].join("\n");
    const { container } = renderTable(md);
    const cells = container.querySelectorAll("tbody tr td");
    expect(cells).toHaveLength(2);
    expect(cells[1]?.querySelector("code")?.textContent).toBe(String.raw`C:\\Users\\USER`);
  });

  it("falls back when two separate cells contain literal unmatched backticks", () => {
    const md = ["| A | B |", "|---|---|", "| a ` b | c ` d |"].join("\n");
    const { container } = renderTable(md);
    const cells = container.querySelectorAll("tbody tr td");
    expect(cells).toHaveLength(2);
    expect([cells[0]?.textContent, cells[1]?.textContent]).toEqual(["a ` b", "c ` d"]);
  });
});

describe("copying and previewing tables with code-span pipes (#199)", () => {
  it("round-trips `|x|` and `C:\\\\Users\\\\USER` through Copy as Markdown", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const md = ["| Isolate `|x|` | Path |", "|---|---|", "| `a | b` | `C:\\\\Users\\\\USER` |"].join("\n");
    renderReply(md);
    fireEvent.click(screen.getByText("Copy as Markdown"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] ?? "";
    const blocks = messageContentBlocks(copied);
    expect(blocks[0]?.type).toBe("table");
    if (blocks[0]?.type === "table") {
      expect(blocks[0].headers).toEqual(["Isolate `|x|`", "Path"]);
      expect(blocks[0].rows).toEqual([["`a | b`", "`C:\\\\Users\\\\USER`"]]);
    }
  });

  it("keeps `|x|` intact in markdown previews and Live Activity", () => {
    expect(markdownPreviewText(OWL_POWER_SERIES_TABLE)).toContain("Isolate |x|");
    expect(liveActivityMarkdown("| Power | Isolate `|x|` | $R$ |", 200)).toBe("Power · Isolate `|x|` · R");
  });
});

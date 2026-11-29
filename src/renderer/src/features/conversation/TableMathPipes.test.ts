// @vitest-environment node
import { splitTableRow } from "@openbot/contracts/chat-table-math";
import { markdownPlainText, markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import { describe, expect, it } from "vitest";
import { liveActivityMarkdown } from "../../../../../packages/team-client/src/live-activity-text";

const BIG_BAR = String.raw`$M=\big(f(e_1)\ \big|\ f(e_2)\big)$`;

function cells(row: string): string[] {
  return splitTableRow(row).map((cell) => cell.trim());
}

describe("a | in a formula of a table row", () => {
  it.each([
    ["\\big| in a matrix of columns", BIG_BAR],
    ["\\mid in a set", String.raw`$\{x \mid x > 0\}$`],
    ["an absolute value", "$|x|$"],
    ["a norm with escaped bars", String.raw`$\|v\|$`],
    ["a bar in display math", "$$a|b$$"],
    ["an absolute value in \\(…\\)", String.raw`\(|x|\)`],
    ["a bar in \\[…\\]", String.raw`\[a|b\]`],
  ])("keeps %s in one cell", (_name, formula) => {
    expect(cells(`Stack as columns | ${formula} | x`)).toEqual(["Stack as columns", formula, "x"]);
  });

  it("splits at a column separator right after a formula", () => {
    expect(cells("a | $|x|$| b")).toEqual(["a", "$|x|$", "b"]);
    expect(cells(`${BIG_BAR}|b`)).toEqual([BIG_BAR, "b"]);
  });

  it("does not split at an escaped bar outside math", () => {
    expect(cells(String.raw`a \| b | c`)).toEqual([String.raw`a \| b`, "c"]);
  });

  it("splits a row with prices as before", () => {
    expect(cells("costs $5 | $10")).toEqual(["costs $5", "$10"]);
    expect(cells("$5|$10|$15")).toEqual(["$5", "$10", "$15"]);
    expect(cells(String.raw`\$5 | x \$ | y`)).toEqual([String.raw`\$5`, String.raw`x \$`, "y"]);
  });

  it("splits a streaming row with an unclosed $ as before", () => {
    expect(cells(String.raw`a | $M=\big(f(e_1)\ \big|\ f`)).toEqual([
      "a",
      String.raw`$M=\big(f(e_1)\ \big`,
      String.raw`\ f`,
    ]);
  });

  it("splits at a bar in a code span as GFM does, and finds no formula in it", () => {
    expect(cells("`$a|` | $b$")).toEqual(["`$a", "`", "$b$"]);
    expect(cells("`$a` | b$ | c")).toEqual(["`$a`", "b$", "c"]);
  });

  it("gives the plain split when asked", () => {
    expect(splitTableRow("a | $|x|$", false).map((cell) => cell.trim())).toEqual(["a", "$", "x", "$"]);
  });
});

describe("a formula with a | in a table of a preview", () => {
  const table = ["| Step | General |", "|---|---|", `| Stack as columns | ${BIG_BAR} |`, "| Norm | $|x|$ |"].join("\n");

  it("keeps the formula whole in the one-line preview", () => {
    expect(markdownPreviewText(table)).toContain("Stack as columns M=(f(e₁) | f(e₂))");
    expect(markdownPlainText(table)).toContain(String.raw`Stack as columns	M=\big(f(e_1)\ \big|\ f(e_2)\big)`);
    expect(markdownPlainText(table)).toContain("Norm	|x|");
  });

  it("keeps the formula whole in the Live Activity", () => {
    expect(liveActivityMarkdown(`| Norm | $|x|$ | costs $5 |`, 200)).toBe("Norm · |x| · costs $5");
  });
});

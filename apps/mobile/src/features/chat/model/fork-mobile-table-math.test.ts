// Fork (docs/fork/FEATURES.md, "#199 Pipes in code spans and math emphasis on mobile"):
// mobile parser keeps tables with `|` inside inline code spans intact and applies emphasis-in-math masking.
import type { Token, Tokens } from "marked";
import { describe, expect, it } from "vitest";
import { parseFinishedChatMarkdown, parseStreamingChatMarkdown } from "./chat-markdown-parser";

const OWL_POWER_SERIES_TABLE = [
  String.raw`### ⚡ Quick Pattern Table for $x^{\varphi(n)}$`,
  `${String.raw`| Power $\varphi(n)$ | Limit `}\`< 1\` | Isolate \`|x|\` | $R$ |`,
  "|---|---|---|---|",
  String.raw`| $x^n$ | $L|x| < 1$ | $|x| < \frac{1}{L}$ | $\frac{1}{L}$ |`,
  String.raw`| $x^{2n}$ | $L|x|^2 < 1$ | $|x| < \frac{1}{\sqrt{L}}$ | $\frac{1}{\sqrt{L}}$ |`,
].join("\n");

function collect(tokens: readonly Token[], type: string): Token[] {
  const found: Token[] = [];
  for (const token of tokens) {
    if (token.type === type) found.push(token);
    if ("tokens" in token && Array.isArray(token.tokens)) found.push(...collect(token.tokens, type));
  }
  return found;
}

describe.each([
  ["finished", parseFinishedChatMarkdown],
  ["streaming", parseStreamingChatMarkdown],
])("mobile table code-span pipes and math emphasis (%s, #199)", (_mode, parse) => {
  it("parses Owl's table with `|x|` in the header as a 4-column table", () => {
    const tokens = parse(OWL_POWER_SERIES_TABLE);
    const table = tokens.find((token): token is Tokens.Table => token.type === "table");
    expect(table).toBeDefined();
    expect(table?.header).toHaveLength(4);
    expect(table?.rows).toHaveLength(2);
    const headerCodes = collect(table?.header[2]?.tokens ?? [], "codespan");
    expect(headerCodes.map((token) => ("text" in token ? token.text : ""))).toEqual(["|x|"]);
  });

  it("keeps formulas with *, _, or ~ intact inside emphasis on mobile", () => {
    const emTokens = parse("*Note: $a_*$ here*");
    expect(collect(emTokens, "em")).toHaveLength(1);
    expect(collect(emTokens, "inlineMath").map((token) => ("text" in token ? token.text : ""))).toEqual(["a_*"]);

    const strongTokens = parse("**Let $x^{**}$ be** done");
    expect(collect(strongTokens, "strong")).toHaveLength(1);
    expect(collect(strongTokens, "inlineMath").map((token) => ("text" in token ? token.text : ""))).toEqual(["x^{**}"]);

    const delTokens = parse("~~old $a~~b$ new~~");
    expect(collect(delTokens, "del")).toHaveLength(1);
    expect(collect(delTokens, "inlineMath").map((token) => ("text" in token ? token.text : ""))).toEqual(["a~~b"]);
  });
});

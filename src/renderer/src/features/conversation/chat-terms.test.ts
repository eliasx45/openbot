import { chatTermDefinitions, chatTermFenceId, chatTermId, withoutChatTermMarkup } from "@openbot/contracts/chat-terms";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import { termPopoverPlacement } from "@openbot/ui/features/conversation/TermChip";
import { describe, expect, it } from "vitest";

const ANTIDIAGONAL_DEFINITION = String.raw`An **antidiagonal matrix** is a square matrix where every entry is $0$ except for the entries on the diagonal running from the **bottom-left to the top-right** (the opposite of a normal diagonal matrix).

- **Formal rule:** An $n \times n$ matrix $M = (m_{i,j})$ is antidiagonal if $m_{i,j} = 0$ whenever $i + j \neq n + 1$.
- **Quick $3 \times 3$ example:**

$$\begin{pmatrix} 0 & 0 & \color{cyan}{5} \\ 0 & \color{cyan}{2} & 0 \\ \color{cyan}{7} & 0 & 0 \end{pmatrix}$$`;

const ANTIDIAGONAL_REPLY = `An [antidiagonal matrix](term:antidiagonal-matrix) flips a vector's coordinates.

\`\`\`term antidiagonal-matrix
${ANTIDIAGONAL_DEFINITION}
\`\`\``;

describe("term chip syntax", () => {
  it("reads term link targets and fence ids, case-insensitively", () => {
    expect(chatTermId("term:antidiagonal-matrix")).toBe("antidiagonal-matrix");
    expect(chatTermId("term:Antidiagonal-Matrix")).toBe("antidiagonal-matrix");
    expect(chatTermId("term:matrice-%C3%A9")).toBe("matrice-é");
    expect(chatTermId("https://example.com")).toBeNull();
    expect(chatTermId("term:")).toBeNull();
    expect(chatTermFenceId("term antidiagonal-matrix")).toBe("antidiagonal-matrix");
    expect(chatTermFenceId("TERM X")).toBe("x");
    expect(chatTermFenceId("term")).toBe("");
    expect(chatTermFenceId("terminal")).toBeNull();
    expect(chatTermFenceId("ts")).toBeNull();
  });

  it("keeps a definition's LaTeX, & and \\\\ as written", () => {
    expect(chatTermDefinitions(ANTIDIAGONAL_REPLY).get("antidiagonal-matrix")).toBe(ANTIDIAGONAL_DEFINITION);
  });

  it("counts an open block only for a finished message, and the first block of an id", () => {
    const open = "A [b](term:b)\n\n```term b\nfirst";
    expect(chatTermDefinitions(open).has("b")).toBe(false);
    expect(chatTermDefinitions(open, { open: true }).get("b")).toBe("first");
    const twice = "```term b\none\n```\n\n```term B\ntwo\n```";
    expect(chatTermDefinitions(twice).get("b")).toBe("one");
  });

  it("ignores term blocks shown as examples inside another code block", () => {
    const example = "````markdown\n```term x\nnot a definition\n```\n````";
    expect(chatTermDefinitions(example).size).toBe(0);
    expect(withoutChatTermMarkup(example)).toBe(example);
  });

  it("copies the message as reading text: the term word, no definition block", () => {
    expect(withoutChatTermMarkup(ANTIDIAGONAL_REPLY)).toBe("An antidiagonal matrix flips a vector's coordinates.");
    expect(withoutChatTermMarkup("A [x](term:x) and [y](https://y.example).\n\n```term x\nX\n```\n\nEnd.")).toBe(
      "A x and [y](https://y.example).\n\nEnd.",
    );
    expect(withoutChatTermMarkup("Plain text about terms.")).toBe("Plain text about terms.");
  });

  it("leaves the definition out of previews", () => {
    expect(markdownPreviewText(ANTIDIAGONAL_REPLY)).toBe("An antidiagonal matrix flips a vector's coordinates.");
  });
});

describe("term popover placement", () => {
  const viewport = { width: 800, height: 600 };
  const popover = { width: 360, height: 240 };
  const chip = (left: number, top: number) => ({ left, right: left + 80, top, bottom: top + 20 });

  it("opens below a chip near the top, above a chip near the bottom", () => {
    const top = termPopoverPlacement(chip(100, 10), chip(100, 10), popover, viewport);
    expect(top).toMatchObject({ placement: "bottom", top: 36 });
    const bottom = termPopoverPlacement(chip(100, 570), chip(100, 570), popover, viewport);
    expect(bottom.placement).toBe("top");
    expect(bottom.top + Math.min(popover.height, bottom.maxHeight)).toBeLessThanOrEqual(570 - 6);
  });

  it("stays inside the viewport near the left and right edges", () => {
    const left = termPopoverPlacement(chip(0, 200), chip(0, 200), popover, viewport);
    expect(left.left).toBe(8);
    const right = termPopoverPlacement(chip(760, 200), chip(760, 200), popover, viewport);
    expect(right.left + popover.width).toBeLessThanOrEqual(800 - 8);
  });

  it("gives a tall definition the room of its side, to scroll", () => {
    const tall = termPopoverPlacement(chip(100, 300), chip(100, 300), { width: 360, height: 2000 }, viewport);
    expect(tall.maxHeight).toBeLessThanOrEqual(440);
    expect(tall.top).toBeGreaterThanOrEqual(8);
    expect(tall.top + tall.maxHeight).toBeLessThanOrEqual(600 - 8 + 0.5);
  });
});

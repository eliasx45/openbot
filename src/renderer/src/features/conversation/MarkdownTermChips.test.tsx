import type { AgentMessage } from "@openbot/ui/data";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const DEFINITION = String.raw`An **antidiagonal matrix** is a square matrix where every entry is $0$ except for the entries on the diagonal running from the **bottom-left to the top-right** (the opposite of a normal diagonal matrix).

- **Formal rule:** An $n \times n$ matrix $M = (m_{i,j})$ is antidiagonal if $m_{i,j} = 0$ whenever $i + j \neq n + 1$.
- **Quick $3 \times 3$ example:**

$$\begin{pmatrix} 0 & 0 & \color{cyan}{5} \\ 0 & \color{cyan}{2} & 0 \\ \color{cyan}{7} & 0 & 0 \end{pmatrix}$$`;

const REPLY = `An [antidiagonal matrix](term:antidiagonal-matrix) flips a vector's coordinates.

\`\`\`term antidiagonal-matrix
${DEFINITION}
\`\`\``;

function message(body: string, streaming = false): AgentMessage {
  return { id: "term-reply", author: "agent", body, time: "11:21", attachments: [], streaming };
}

function renderReply(body: string, onOpenLink = vi.fn()) {
  return render(() => (
    <MessageBody
      message={message(body)}
      agents={[]}
      onSelectAgent={vi.fn()}
      onOpenLink={onOpenLink}
      onPreview={vi.fn()}
      onAttachmentAction={vi.fn()}
      onOpenSharedFile={vi.fn()}
      onOpenWorkspaceFile={vi.fn()}
    />
  ));
}

/** The term chips: the buttons that open a popover, in reading order. */
function chips(container: HTMLElement): HTMLElement[] {
  return within(container)
    .queryAllByRole("button")
    .filter((button) => button.hasAttribute("aria-expanded"));
}

function chip(container: HTMLElement, index = 0): HTMLElement {
  const found = chips(container)[index];
  if (!found) throw new Error(`no chip ${index}`);
  return found;
}

/** The popover that a chip shows now. */
function popoverOf(term: HTMLElement): HTMLElement | null {
  const id = term.getAttribute("aria-controls");
  return id ? document.getElementById(id) : null;
}

function hover(element: HTMLElement) {
  fireEvent.pointerEnter(element, { pointerType: "mouse" });
}

function leave(element: HTMLElement) {
  fireEvent.pointerLeave(element, { pointerType: "mouse" });
}

function typesetTex(element: Element): string[] {
  return Array.from(element.querySelectorAll("annotation"), (annotation) => annotation.textContent ?? "");
}

beforeAll(async () => {
  const { container } = render(() => (
    <MarkdownMessageText body="$x$" agents={[]} onSelectAgent={vi.fn()} onOpenLink={vi.fn()} />
  ));
  await waitFor(() => expect(typesetTex(container)).toEqual(["x"]));
  cleanup();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("term chips", () => {
  it("shows the antidiagonal term as a chip and hides its definition block", () => {
    const { container } = renderReply(REPLY);
    expect(chips(container).map((element) => element.textContent)).toEqual(["antidiagonal matrix"]);
    expect(container.textContent).toBe("An antidiagonal matrix flips a vector's coordinates.");
    expect(container.querySelector("pre")).toBeNull();
    expect(screen.getByRole("button", { name: "antidiagonal matrix" }).tabIndex).toBe(0);
  });

  it("renders the definition with the message renderer: bold, list, inline math, coloured pmatrix", async () => {
    vi.useFakeTimers();
    const { container } = renderReply(REPLY);
    hover(chip(container));
    flush();
    expect(screen.queryByRole("tooltip")).toBeNull();
    vi.advanceTimersByTime(250);
    flush();
    const popover = popoverOf(chip(container));
    if (!popover) throw new Error("no popover");
    vi.useRealTimers();
    expect(chip(container).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("tooltip")).toBe(popover);
    // Portaled out of the message, so no overflow of the chat clips it.
    expect(within(container).queryByRole("tooltip")).toBeNull();
    expect(Array.from(popover.querySelectorAll("strong"), (strong) => strong.textContent)).toEqual(
      expect.arrayContaining(["antidiagonal matrix", "bottom-left to the top-right", "Formal rule:"]),
    );
    expect(popover.querySelectorAll("li")).toHaveLength(2);
    await waitFor(() =>
      expect(typesetTex(popover)).toEqual(
        expect.arrayContaining([
          "0",
          String.raw`n \times n`,
          "M = (m_{i,j})",
          "m_{i,j} = 0",
          String.raw`i + j \neq n + 1`,
          String.raw`\begin{pmatrix} 0 & 0 & \color{cyan}{5} \\ 0 & \color{cyan}{2} & 0 \\ \color{cyan}{7} & 0 & 0 \end{pmatrix}`,
        ]),
      ),
    );
    expect(popover.querySelector('math[display="block"]')).not.toBeNull();
    expect(popover.querySelectorAll('mstyle[mathcolor="cyan"]')).toHaveLength(3);
    expect(popover.textContent).not.toContain("$");
    expect(popover.textContent).not.toContain("**");
  });

  it("keeps the popover open across the gap, closes after the pointer leaves both", () => {
    vi.useFakeTimers();
    const { container } = renderReply(REPLY);
    const term = chip(container);
    hover(term);
    vi.advanceTimersByTime(250);
    flush();
    const popover = popoverOf(term);
    if (!popover) throw new Error("no popover");
    leave(term);
    vi.advanceTimersByTime(120);
    hover(popover);
    vi.advanceTimersByTime(1000);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("true");
    leave(popover);
    vi.advanceTimersByTime(250);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("false");
  });

  it("pins on click, stays after the pointer leaves, closes on Escape and on a click outside", () => {
    vi.useFakeTimers();
    const { container } = renderReply(REPLY);
    const term = chip(container);
    fireEvent.click(term);
    flush();
    expect(term.dataset.termState).toBe("pinned");
    leave(term);
    vi.advanceTimersByTime(1000);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(term);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("true");
    const popover = popoverOf(term);
    if (!popover) throw new Error("no popover");
    fireEvent.pointerDown(popover);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(document.body);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(term);
    flush();
    fireEvent.click(term);
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("false");
  });

  it("toggles with Enter and Space from the keyboard", () => {
    const { container } = renderReply(REPLY);
    const term = chip(container);
    term.focus();
    fireEvent.keyDown(term, { key: "Enter" });
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(term, { key: " " });
    flush();
    expect(term.getAttribute("aria-expanded")).toBe("false");
  });

  it("hands over from chip A to chip B at once; the same term twice is two chips", () => {
    vi.useFakeTimers();
    const body = `[Alpha](term:a) [Beta](term:b) and [alpha again](term:A).\n\n\`\`\`term a\nFirst letter.\n\`\`\`\n\n\`\`\`term b\nSecond letter.\n\`\`\``;
    const { container } = renderReply(body);
    expect(chips(container).map((element) => element.textContent)).toEqual(["Alpha", "Beta", "alpha again"]);
    const [alpha, beta, again] = chips(container);
    if (!alpha || !beta || !again) throw new Error("missing chips");
    hover(alpha);
    vi.advanceTimersByTime(250);
    flush();
    expect(alpha.getAttribute("aria-expanded")).toBe("true");
    leave(alpha);
    hover(beta);
    flush();
    expect(alpha.getAttribute("aria-expanded")).toBe("false");
    expect(beta.getAttribute("aria-expanded")).toBe("true");
    expect(popoverOf(beta)?.textContent).toBe("Second letter.");
    leave(beta);
    hover(again);
    flush();
    expect(again.getAttribute("aria-expanded")).toBe("true");
    expect(popoverOf(again)?.textContent).toBe("First letter.");
  });

  it("works inside tables, lists and quotes", () => {
    const body = [
      "| Name | Kind |",
      "|---|---|",
      "| [T](term:t) | cell |",
      "",
      "- item with [T](term:t)",
      "",
      "> quoted [T](term:t)",
      "",
      "```term t",
      "Tee.",
      "```",
    ].join("\n");
    const { container } = renderReply(body);
    expect(chips(container)).toHaveLength(3);
    const cell = screen.getAllByRole("cell").find((candidate) => candidate.textContent === "T");
    if (!cell) throw new Error("no cell with the term");
    expect(chips(cell)).toHaveLength(1);
    expect(chips(screen.getByRole("listitem"))).toHaveLength(1);
    const quote = container.querySelector("blockquote");
    if (!quote) throw new Error("no quote");
    expect(chips(quote)).toHaveLength(1);
  });

  it("shows a term without a definition as plain text", () => {
    const { container } = renderReply("A [missing term](term:nowhere) here.");
    expect(container.textContent).toBe("A missing term here.");
    expect(chips(container)).toHaveLength(0);
    expect(within(container).queryAllByRole("button")).toHaveLength(0);
  });

  it("keeps links, file links, inline code, fenced code and math as before", async () => {
    const onOpenLink = vi.fn();
    const body = [
      "See [docs](https://openbot.run/docs), [notes](file:///Users/me/OpenBot/Shared/notes.md) and `code` with $x^2$ and [T](term:t).",
      "",
      "$$y = mx + b$$",
      "",
      "```ts",
      "const term = 1;",
      "```",
      "",
      "```term t",
      "Tee.",
      "```",
    ].join("\n");
    const { container } = renderReply(body, onOpenLink);
    expect(screen.getByRole("link", { name: /docs/u }).getAttribute("href")).toBe("https://openbot.run/docs");
    expect(screen.getByRole("button", { name: /notes\.md/u })).toBeTruthy();
    expect(container.querySelector("p code")?.textContent).toBe("code");
    expect(container.querySelector("pre")?.textContent).toContain("const term = 1;");
    expect(chips(container)).toHaveLength(1);
    await waitFor(() => expect(typesetTex(container)).toEqual(["x^2", "y = mx + b"]));
    expect(container.textContent).not.toContain("Tee.");
  });

  it("works in a Markdown text outside a reply", () => {
    const { container } = render(() => (
      <MarkdownMessageText body={REPLY} agents={[]} onSelectAgent={vi.fn()} onOpenLink={vi.fn()} />
    ));
    expect(chips(container)).toHaveLength(1);
    expect(container.querySelector("pre")).toBeNull();
  });
});

describe("a streaming term reply", () => {
  beforeEach(() => {
    // Reduced motion shows each streamed body at once, so every cut renders as it arrives.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never shows raw term markup at any cut, and the chip works once its definition closes", () => {
    const [current, setCurrent] = createSignal(message("", true));
    const { container } = render(() => (
      <MessageBody
        message={current()}
        agents={[]}
        onSelectAgent={vi.fn()}
        onOpenLink={vi.fn()}
        onPreview={vi.fn()}
        onAttachmentAction={vi.fn()}
      />
    ));
    const definitionStart = REPLY.indexOf("```term");
    const closedAt = REPLY.length;
    for (let end = 1; end <= REPLY.length; end += 1) {
      setCurrent(message(REPLY.slice(0, end), true));
      flush();
      const text = container.textContent ?? "";
      for (const markup of ["[", "](", "term:", "`", "antidiagonal-matrix", "\\begin", "$", "**"]) {
        if (text.includes(markup)) throw new Error(`cut ${end}: "${markup}" shows in ${JSON.stringify(text)}`);
      }
      expect(container.querySelector("pre"), `cut ${end}`).toBeNull();
      if (end > definitionStart) {
        expect(text, `cut ${end}`).toBe("An antidiagonal matrix flips a vector's coordinates.");
      }
      expect(chips(container).length, `cut ${end}`).toBe(end === closedAt ? 1 : 0);
    }
    setCurrent(message(REPLY, false));
    flush();
    expect(chips(container)).toHaveLength(1);
  });

  it("shows a fresh render of every cut without raw markup or a crash", () => {
    for (let end = 1; end <= REPLY.length; end += 1) {
      const { container, unmount } = render(() => (
        <MarkdownMessageText
          body={REPLY.slice(0, end)}
          streaming
          agents={[]}
          onSelectAgent={vi.fn()}
          onOpenLink={vi.fn()}
        />
      ));
      const text = container.textContent ?? "";
      for (const markup of ["[", "](", "term:", "`"]) {
        if (text.includes(markup)) throw new Error(`cut ${end}: "${markup}" shows in ${JSON.stringify(text)}`);
      }
      unmount();
    }
  });
});

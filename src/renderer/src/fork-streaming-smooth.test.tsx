import type { AgentMessage } from "@openbot/ui/data";
import { smoothHeightStep } from "@openbot/ui/features/conversation/createSmoothHeightResize";
import { type DataTableBlock, reuseUnchangedBlocks } from "@openbot/ui/features/conversation/DataTable";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

function streamingReply(first: string) {
  const [body, setBody] = createSignal(first);
  const [streaming, setStreaming] = createSignal(true);
  const message: AgentMessage = { id: "reply", author: "agent", body: first, time: "10:00", kind: "text" };
  Object.defineProperties(message, {
    body: { enumerable: true, get: body },
    streaming: { enumerable: true, get: streaming },
  });
  const view = render(() => (
    <MessageBody
      message={message}
      agents={[]}
      onSelectAgent={vi.fn()}
      onOpenLink={vi.fn()}
      onPreview={vi.fn()}
      onAttachmentAction={vi.fn()}
    />
  ));
  const grow = (next: string, ms = 2_000) => {
    setBody(next);
    flush();
    vi.advanceTimersByTime(ms);
    flush();
  };
  return { view, grow, setStreaming };
}

function elements(view: ReturnType<typeof render>, selector: string): Element[] {
  return [...view.container.querySelectorAll(selector)];
}

describe("a streaming reply keeps what it already shows", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the growing paragraph and earlier list items as the same elements", () => {
    vi.useFakeTimers();
    const { view, grow } = streamingReply("The build passed on every platform and ");
    grow("The build passed on every platform and the tests are green.\n\n- first item\n- second ");
    const paragraph = elements(view, "p")[0];
    const [first] = elements(view, "li");
    expect(paragraph?.textContent).toContain("tests are green");
    grow(
      "The build passed on every platform and the tests are green.\n\n- first item\n- second item\n- third item and more ",
    );
    expect(elements(view, "p")[0]).toBe(paragraph);
    expect(elements(view, "li")[0]).toBe(first);
    expect(elements(view, "li")).toHaveLength(3);
    expect(view.container.textContent).toContain("third item and more");
  });

  it("keeps a code block inside a list item mounted while its lines arrive", () => {
    vi.useFakeTimers();
    const opening = "1. Run this:\n\n   ```bash\n   echo one\n";
    const { view, grow } = streamingReply(opening);
    grow(`${opening}   echo two\n`);
    const block = elements(view, ".message-code-block")[0];
    expect(block).toBeDefined();
    grow(`${opening}   echo two\n   echo three\n   echo four\n`);
    expect(elements(view, ".message-code-block")[0]).toBe(block);
    expect(block?.textContent).toContain("echo four");
  });

  it("keeps a fading word mounted from one reveal step to the next", () => {
    vi.useFakeTimers();
    const words = Array.from({ length: 80 }, (_, index) => `word${index}`).join(" ");
    const { view, grow } = streamingReply("Start ");
    grow(`Start ${words} `, 60);
    const fading = elements(view, ".t-stream-w")[0];
    expect(fading).toBeDefined();
    vi.advanceTimersByTime(60);
    flush();
    expect(fading?.isConnected).toBe(true);
    expect(elements(view, ".t-stream-w")[0]).toBe(fading);
  });
});

describe("table rows", () => {
  it("reuse the rows that did not change when a streaming table grows", () => {
    const table = (rows: string[][]): DataTableBlock => ({
      type: "table",
      headers: ["Day", "Who"],
      alignments: ["left", "left"],
      rows,
    });
    const before = [table([["Monday", "Ada"]])];
    const [after] = reuseUnchangedBlocks(before, [
      table([
        ["Monday", "Ada"],
        ["Tuesday", "L"],
      ]),
    ]);
    expect(after?.type === "table" && after.rows[0]).toBe(before[0]?.rows[0]);
    expect(after?.type === "table" && after.headers).toBe(before[0]?.headers);
  });
});

describe("smooth height", () => {
  const step = (previous: number | undefined, next: number, animatedFrom?: number) =>
    smoothHeightStep({ previous, next, animatedFrom, snapBelow: 64, snapAbove: 600 });

  it("snaps a streamed line and a jump taller than the snap limit", () => {
    expect(step(undefined, 200)).toBe("none");
    expect(step(200, 200.2)).toBe("none");
    expect(step(200, 222)).toBe("snap");
    expect(step(200, 1_000)).toBe("snap");
  });

  it("animates a block-sized change, and keeps animating while a change is under way", () => {
    expect(step(200, 380)).toBe("animate");
    expect(step(380, 400, 300)).toBe("animate");
  });
});

import type { AgentMessage } from "@openbot/ui/data";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { MessageBlockBoundary } from "@openbot/ui/features/conversation/MessageBlockBoundary";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

describe("a part of a message that fails", () => {
  it("shows a small notice with its text, keeps the other parts, and can retry", async () => {
    const [broken, setBroken] = createSignal(true);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Part() {
      if (broken()) throw new TypeError("bad block");
      return <p>drawn again</p>;
    }
    render(() => (
      <div>
        <MessageBlockBoundary raw={"```mermaid\nflowchart TD\n  A --> B\n```"}>
          <Part />
        </MessageBlockBoundary>
        <p>the next part</p>
      </div>
    ));
    expect(screen.getByText("This part could not be shown")).toBeTruthy();
    expect(screen.getByText(/flowchart TD/u)).toBeTruthy();
    expect(screen.getByText("the next part")).toBeTruthy();
    expect(error.mock.calls.some(([line]) => String(line).startsWith("[openbot:render-failure] message-block"))).toBe(
      true,
    );
    setBroken(false);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("drawn again")).toBeTruthy();
  });
});

describe("very large content", () => {
  it("does not try to draw a Mermaid source over 50,000 characters", { timeout: 60_000 }, async () => {
    const nodes = Array.from({ length: 3_000 }, (_, index) => `  N${index}["step ${index}"] --> N${index + 1}`);
    const body = ["```mermaid", "flowchart TD", ...nodes, "```"].join("\n");
    render(() => <MarkdownMessageText body={body} agents={[]} onSelectAgent={vi.fn()} onOpenLink={vi.fn()} />);
    expect(await screen.findByText("The diagram is too large to draw.")).toBeTruthy();
  });

  it("shows the first 2,000 lines of a huge code block and says so", { timeout: 60_000 }, () => {
    const code = Array.from({ length: 6_000 }, (_, index) => `line ${index}`).join("\n");
    const message: AgentMessage = {
      id: "huge-code",
      author: "agent",
      body: `\`\`\`text\n${code}\n\`\`\``,
      time: "10:00",
      attachments: [],
    };
    render(() => (
      <MessageBody
        message={message}
        agents={[]}
        onSelectAgent={vi.fn()}
        onOpenLink={vi.fn()}
        onPreview={vi.fn()}
        onAttachmentAction={vi.fn()}
        showFull
      />
    ));
    expect(screen.getByText("line 1999")).toBeTruthy();
    expect(screen.queryByText("line 2000")).toBeNull();
    expect(screen.queryByText("line 5999")).toBeNull();
    expect(screen.getByText("Only the first 2000 lines are shown. Copy the code to get all of it.")).toBeTruthy();
  });

  it("folds a huge streamed reply when it ends", { timeout: 60_000 }, async () => {
    const [streaming, setStreaming] = createSignal(true);
    const body = `${"A long paragraph of the reply. ".repeat(8_000)}\n\nThe end of the reply.`;
    const message = (): AgentMessage => ({
      id: "huge-reply",
      author: "agent",
      body,
      time: "10:00",
      attachments: [],
      streaming: streaming(),
    });
    render(() => (
      <MessageBody
        message={message()}
        agents={[]}
        onSelectAgent={vi.fn()}
        onOpenLink={vi.fn()}
        onPreview={vi.fn()}
        onAttachmentAction={vi.fn()}
      />
    ));
    setStreaming(false);
    expect(await screen.findByRole("button", { name: "Show full message" })).toBeTruthy();
    expect(screen.queryByText("The end of the reply.")).toBeNull();
  });
});

describe("a diagram that hung the window", () => {
  it("is not drawn again after the window comes back", async () => {
    const source = "stateDiagram-v2\n  [*] --> A\n  state A {\n    [*] --> A\n  }";
    const first = await import("@openbot/ui/features/conversation/mermaid-diagram");
    expect(first.isMermaidSourceHung(source)).toBe(false);
    localStorage.setItem("openbot.mermaidDrawing.v1", first.mermaidSourceKey(source));
    vi.resetModules();
    const restarted = await import("@openbot/ui/features/conversation/mermaid-diagram");
    expect(localStorage.getItem("openbot.mermaidDrawing.v1")).toBeNull();
    expect(restarted.isMermaidSourceHung(source)).toBe(true);
    expect(await restarted.mermaidDiagram(source, "dark")).toEqual({ status: "timeout" });
    restarted.forgetMermaidDiagram(source, "dark");
    expect(restarted.isMermaidSourceHung(source)).toBe(false);
  });
});

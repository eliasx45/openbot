// Fork #174 (docs/fork/FEATURES.md): a diagram that took too long keeps Preview, Code and Expand, and says so
// with Retry inside its preview. Before, the card fell back to its code and lost those controls.
import type { MermaidRenderRequest, MermaidRenderResult } from "@openbot/contracts/chat-preview";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import {
  forgetMermaidDiagram,
  mermaidDiagram,
  setMermaidRenderHost,
} from "@openbot/ui/features/conversation/mermaid-diagram";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCE = 'flowchart LR\n  A["Raw 1080p REF vs Clone"] --> B["Blind Flash Critic\\n4.0 / 7"]';

describe("a diagram that takes too long to draw", () => {
  afterEach(() => {
    forgetMermaidDiagram(SOURCE, "dark");
    setMermaidRenderHost(undefined);
  });

  it("keeps Preview, Code and Expand, and shows the notice with Retry in the preview", async () => {
    document.documentElement.setAttribute("data-openbot-color-scheme", "dark");
    const host = vi.fn(
      (_request: MermaidRenderRequest): Promise<MermaidRenderResult> => Promise.resolve({ status: "timeout" }),
    );
    setMermaidRenderHost(host);
    expect(await mermaidDiagram(SOURCE, "dark")).toEqual({ status: "timeout" });
    expect(host).toHaveBeenCalledTimes(2);

    render(() => (
      <MarkdownMessageText
        body={["```mermaid", SOURCE, "```"].join("\n")}
        agents={[]}
        onSelectAgent={vi.fn()}
        onOpenLink={vi.fn()}
      />
    ));
    expect(screen.getByRole("tab", { name: "Preview" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
    expect(screen.getByText("The diagram takes too long to draw.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Drawing diagram…")).toBeTruthy();
    expect(screen.queryByText("The diagram takes too long to draw.")).toBeNull();
  });
});

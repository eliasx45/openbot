import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { LiveWorkDock, type LiveWorkItem } from "@openbot/ui/features/conversation/LiveWork";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const question: LiveWorkItem = { kind: "waiting", key: "prompt", agentId: undefined, label: "Which branch?" };

const subagent: ConversationSubagent = {
  id: "sub-1",
  title: "Check the build",
  agentType: "Explore",
  prompt: null,
  status: "running",
  startedAt: new Date(Date.now() - 12_000).toISOString(),
  endedAt: null,
  steps: [],
  error: null,
};

function bar(items: readonly LiveWorkItem[]) {
  render(() => (
    <LiveWorkDock items={items} agentName={(id) => id ?? "Chief"} onOpenSubagent={vi.fn()} onReveal={vi.fn()} />
  ));
  return screen.getByRole("button", { expanded: false });
}

describe("the live work bar", () => {
  it("does not say that nothing works when only a question waits", () => {
    const button = bar([question]);
    expect(button.textContent).toContain("1 waits for you");
    expect(button.textContent).not.toContain("0 working");
  });

  it("still counts the work when a subagent runs", () => {
    const button = bar([
      question,
      { kind: "subagent", key: "card:sub-1", cardId: "card", agentId: undefined, subagent },
    ]);
    expect(button.textContent).toContain("1 working");
    expect(button.textContent).toContain("1 waits for you");
  });

  // Fork #141: running subagents show as pills above the composer; a pill opens that subagent.
  it("shows each running subagent as a pill that opens its thread", async () => {
    const onOpenSubagent = vi.fn();
    render(() => (
      <LiveWorkDock
        items={[{ kind: "subagent", key: "card:sub-1", cardId: "card", agentId: undefined, subagent }]}
        agentName={(id) => id ?? "Chief"}
        onOpenSubagent={onOpenSubagent}
        onReveal={vi.fn()}
      />
    ));
    // Fork #143: the pill shows once the line is measured, one frame after it mounts.
    const pill = await screen.findByRole("button", { name: /Check the build/u });
    expect(pill.classList.contains("live-work-pill")).toBe(true);
    expect(pill.textContent).toContain("·");
    fireEvent.click(pill);
    expect(onOpenSubagent).toHaveBeenCalledWith("sub-1");
  });

  // Fork #143: the pills fill one line; the ones that do not fit go behind a "+N" pill that opens the tree.
  it("shows as many pills as fit on the line and a +N pill for the rest", async () => {
    const widths: Record<string, number> = {
      "live-work-bar": 100,
      "live-work-more-pill": 40,
      "live-work-subagent-pill": 120,
    };
    const rect = HTMLElement.prototype.getBoundingClientRect;
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const width = Object.entries(widths).find(([name]) => this.classList.contains(name))?.[1] ?? 0;
      return DOMRect.fromRect({ x: 0, y: 0, width, height: 24 });
    };
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("live-work-pills") ? 400 : 0;
      },
    });
    try {
      const items: LiveWorkItem[] = Array.from({ length: 5 }, (_, index) => ({
        kind: "subagent",
        key: `card:sub-${index}`,
        cardId: "card",
        agentId: undefined,
        subagent: { ...subagent, id: `sub-${index}`, title: `Task ${index}` },
      }));
      render(() => (
        <LiveWorkDock items={items} agentName={(id) => id ?? "Chief"} onOpenSubagent={vi.fn()} onReveal={vi.fn()} />
      ));
      // 300 px after the summary pill: 2 pills (240) and the +N pill (40) fit, 3 pills do not.
      const more = await screen.findByRole("button", { name: "More subagents: 3" });
      expect(more.textContent).toBe("+3");
      // The pills that do not fit are out of the line and hidden from assistive technology.
      await waitFor(() => expect(screen.getAllByRole("button", { name: /^Task \d/u })).toHaveLength(2));
      expect(screen.queryByRole("list")).toBeNull();
      fireEvent.click(more);
      expect((await screen.findAllByRole("list")).length).toBeGreaterThan(0);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
    }
  });
});

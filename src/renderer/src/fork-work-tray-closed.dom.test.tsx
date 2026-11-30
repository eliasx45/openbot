import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { focusLiveWork, LiveWorkDock, type LiveWorkItem } from "@openbot/ui/features/conversation/LiveWork";
import { render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md #171): one live-work dock serves every chat. Once Elias opened its tree, it
// stayed open in every other chat and for every later run, so it looked open by default (30 Nov 2026).

const subagent = (id: string): ConversationSubagent => ({
  id,
  title: `Eval ${id}`,
  agentType: "self",
  prompt: null,
  status: "running",
  startedAt: new Date(Date.now() - 30_000).toISOString(),
  endedAt: null,
  steps: [],
  error: null,
});

const work = (id: string): LiveWorkItem[] => [
  { kind: "subagent", key: id, agentId: "agent-x", cardId: `card-${id}`, subagent: subagent(id) },
];

function setup() {
  const [chat, setChat] = createSignal("a");
  const [items, setItems] = createSignal<LiveWorkItem[]>(work("1"));
  render(() => (
    <LiveWorkDock
      items={items()}
      chatKey={chat()}
      agentName={() => "Vegapunk"}
      onOpenSubagent={() => undefined}
      onReveal={() => undefined}
    />
  ));
  const bar = () => screen.getByRole("button", { name: /working/u });
  return { setChat, setItems, bar };
}

describe("the working tray (fork #171)", () => {
  it("starts closed and opens on a click", () => {
    const { bar } = setup();
    expect(bar().getAttribute("aria-expanded")).toBe("false");
    bar().click();
    flush();
    expect(bar().getAttribute("aria-expanded")).toBe("true");
  });

  it("closes again in the next chat", () => {
    const { setChat, bar } = setup();
    bar().click();
    flush();
    setChat("b");
    flush();
    expect(bar().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes again for the next run after the work ended", () => {
    const { setItems, bar } = setup();
    bar().click();
    flush();
    setItems([]);
    flush();
    setItems(work("2"));
    flush();
    expect(bar().getAttribute("aria-expanded")).toBe("false");
  });

  it("ignores an old name click when a dock mounts later", () => {
    focusLiveWork("agent-x");
    const at = Date.now;
    Date.now = () => at() + 5_000;
    try {
      const { bar } = setup();
      flush();
      expect(bar().getAttribute("aria-expanded")).toBe("false");
    } finally {
      Date.now = at;
    }
  });
});

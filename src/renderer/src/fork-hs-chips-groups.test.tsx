import type { ConversationSubagent, QueueDelivery, QueueSnapshot } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import { LiveLine } from "@openbot/ui/features/conversation/Subagents";
import { render, screen } from "@solidjs/testing-library";
import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { groupAgentMessageMarkers, markOpenAgentMessages } from "./features/conversation/agent-message-timeline";
import { createQueueStore } from "./features/conversation/stores/queue-store";
import { createSubagentDock } from "./features/conversation/subagent-dock";
import { presentQueueDeliveries } from "./queue-reconciliation";

function makeDelivery(id: string, overrides: Partial<QueueDelivery> = {}): QueueDelivery {
  return {
    id,
    messageId: `msg-${id}`,
    recipientAgentId: "chief",
    sender: { kind: "user" },
    text: `Queued ${id}`,
    attachments: [],
    replyToMessageId: null,
    status: "queued",
    position: 1,
    turnId: null,
    error: null,
    createdAt: "2026-11-30T10:00:00.000Z",
    ...overrides,
  };
}

function makeTeammateMessage(id: string, createdAt: string, expanded?: boolean): AgentMessage {
  return {
    id,
    author: "agent",
    body: `Hello from ${id}`,
    time: "10:00",
    createdAt,
    actionMarker: {
      kind: "agent-message",
      messageId: id,
      direction: "incoming",
      sourceAgentId: "nova",
      targetDeliveries: [],
      expectsReply: false,
      replyToMessageId: null,
      status: "completed",
      timestamp: createdAt,
      ...(expanded !== undefined ? { expanded } : {}),
    },
  };
}

describe("hyper-smooth queue & steer hand-off (Case 5)", () => {
  it("drops a queued or steering chip when renderedMessageIds contains its messageId", () => {
    const queued = makeDelivery("d1", { messageId: "m-d1", status: "queued" });
    const steering = makeDelivery("d2", { messageId: "m-d2", status: "starting", turnId: "turn-1" });
    const snapshot: QueueSnapshot = {
      agentId: "chief",
      deliveries: [queued, steering],
      hold: null,
    };

    expect(
      presentQueueDeliveries({
        snapshot,
        activeTurnId: "turn-1",
        renderedMessageIds: new Set(["m-d1"]),
      }).map((item) => item.id),
    ).toEqual(["d2"]);

    expect(
      presentQueueDeliveries({
        snapshot,
        activeTurnId: "turn-1",
        renderedMessageIds: new Set(["m-d1", "m-d2"]),
      }),
    ).toEqual([]);
  });

  it("keeps panelDeliveries referentially stable when streaming tokens replace messages with identical IDs", () => {
    const [messages, setMessages] = createSignal<AgentMessage[]>([
      { id: "m-1", author: "agent", body: "Hello", time: "10:00", streaming: true },
    ]);
    const queue: QueueSnapshot = {
      agentId: "chief",
      deliveries: [makeDelivery("d1")],
      hold: null,
    };
    const props = {
      get messages() {
        return messages();
      },
      queue,
      activeTurnId: "turn-1",
      agent: { id: "chief" },
      agents: [],
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal ConversationProps slice read by createQueueStore.
    } as unknown as Parameters<typeof createQueueStore>[0]["props"];

    const { store, dispose } = createRoot((dispose) => ({
      store: createQueueStore({
        props,
        hiddenAwaitingReplyIds: () => new Set(),
        startingDeliveryIds: () => new Set(),
      }),
      dispose,
    }));

    try {
      const first = store.panelDeliveries();
      expect(first.map((d) => d.id)).toEqual(["d1"]);

      // Simulate streaming token update: new messages array, same message IDs.
      setMessages([{ id: "m-1", author: "agent", body: "Hello world!", time: "10:00", streaming: true }]);
      flush();

      expect(store.panelDeliveries()).toBe(first);
    } finally {
      dispose();
    }
  });
});

describe("hyper-smooth subagents & teammate groups (Case 6)", () => {
  it("locks LiveLine to 1 line with consistent line-height and falls back on whitespace step text", () => {
    const [subagent, setSubagent] = createSignal<ConversationSubagent>({
      id: "sub-1",
      title: "Agent Threads Upgrade Lead",
      agentType: "Explore",
      prompt: null,
      status: "running",
      startedAt: "2026-11-30T10:00:00.000Z",
      endedAt: null,
      steps: [{ id: "s1", kind: "command", text: "   " }],
      error: null,
    });

    const { container } = render(() => <LiveLine subagent={subagent()} />);
    const liveText = container.querySelector<HTMLElement>(".subagents-live-text");
    expect(liveText).not.toBeNull();
    // Whitespace step falls back to status label so row height never collapses to 0.
    expect(liveText?.textContent).toContain("Working");
    expect(liveText?.style.getPropertyValue("-webkit-line-clamp")).toBe("1");
    expect(liveText?.style.lineHeight).toBe("var(--openbot-leading-sm)");

    // Transitioning to completed keeps the exact same line-clamp and line-height.
    setSubagent((prev) => ({
      ...prev,
      status: "completed",
      endedAt: "2026-11-30T10:05:00.000Z",
      steps: [{ id: "s2", kind: "text", text: "Finished upgrading threads" }],
    }));
    flush();

    expect(screen.getByText("Finished upgrading threads")).toBeTruthy();
    expect(liveText?.style.getPropertyValue("-webkit-line-clamp")).toBe("1");
    expect(liveText?.style.lineHeight).toBe("var(--openbot-leading-sm)");
  });

  it("preserves first message id when a single teammate message becomes a group, and avoids cloning unchanged markers", () => {
    const first = makeTeammateMessage("msg-1", "2026-11-30T10:00:00.000Z", false);
    const second = makeTeammateMessage("msg-2", "2026-11-30T10:01:00.000Z", false);

    const single = groupAgentMessageMarkers([first]);
    expect(single).toHaveLength(1);
    expect(single[0]?.id).toBe("msg-1");
    expect(single[0]?.actionMarker?.kind).toBe("agent-message");

    const grouped = groupAgentMessageMarkers([first, second]);
    expect(grouped).toHaveLength(1);
    // Stable virtualizer key: preserves the first message's id in-place.
    expect(grouped[0]?.id).toBe("msg-1");
    expect(grouped[0]?.actionMarker?.kind).toBe("agent-message-group");

    // markOpenAgentMessages returns the exact same message object when expanded state is unchanged.
    const unchanged = markOpenAgentMessages([first], new Set(), new Map());
    expect(unchanged[0]).toBe(first);

    const opened = markOpenAgentMessages([first], new Set(["msg-1"]), new Map());
    expect(opened[0]).not.toBe(first);
    expect(opened[0]?.actionMarker?.kind === "agent-message" && opened[0].actionMarker.expanded).toBe(true);
  });

  it("memoizes createSubagentDock items() across reads when live work is unchanged", () => {
    createRoot((dispose) => {
      const subagent: ConversationSubagent = {
        id: "sub-1",
        title: "Build",
        agentType: "Explore",
        prompt: null,
        status: "running",
        startedAt: "2026-11-30T10:00:00.000Z",
        endedAt: null,
        steps: [],
        error: null,
      };
      const rows: AgentMessage[] = [
        { id: "card-1", author: "agent", kind: "subagents", body: "", time: "10:00", subagents: [subagent] },
      ];
      const dock = createSubagentDock({
        rows: () => rows,
        drawnRows: () => [],
        scrollElement: () => undefined,
        hidden: () => false,
        waiting: () => [],
      });

      const first = dock.items();
      const second = dock.items();
      expect(first).toHaveLength(1);
      expect(second).toBe(first);
      dispose();
    });
  });
});

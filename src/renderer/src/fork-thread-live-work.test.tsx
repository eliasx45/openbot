import type { AgentTask, ConversationMessage, ConversationSubagent } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { LiveWorkDock } from "@openbot/ui/features/conversation/LiveWork";
import { AgentThreadView } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { toAgentMessages } from "./app-message-projection";
import { createSubagentDock } from "./features/conversation/subagent-dock";

// Fork (docs/fork/FEATURES.md, thread-bugs B1): Vegapunk (Gemini) started 5 background subagents from a
// side thread (29 Nov, turn 6d19613a…, one `subagents` row in that thread). The thread view had no live
// work dock, and the main chat's dock lists only the main chat's rows, so the 5 showed nowhere.

const subagent = (id: string, title: string): ConversationSubagent => ({
  id,
  title,
  agentType: "self",
  prompt: null,
  status: "running",
  startedAt: new Date(Date.now() - 30_000).toISOString(),
  endedAt: null,
  steps: [],
  error: null,
});

const threadRows: ConversationMessage[] = [
  {
    id: "turn-1",
    turnId: "turn-1",
    author: "user",
    text: "use 5 subagents",
    createdAt: "2026-11-29T11:45:46.592Z",
    status: "completed",
  },
  {
    id: "turn-1:subagents",
    turnId: "turn-1",
    author: "assistant",
    text: "- YouTube Stream Analyst\n- Factory Repo Analyst",
    createdAt: "2026-11-29T11:47:20.840Z",
    status: "streaming",
    itemType: "subagents",
    subagents: [subagent("call-1", "YouTube Stream Analyst"), subagent("call-2", "Factory Repo Analyst")],
  },
];

const mainRows: ConversationMessage[] = [
  {
    id: "main-turn:subagents",
    turnId: "main-turn",
    author: "assistant",
    text: "- Wind-Tunnel Builder",
    createdAt: "2026-11-29T10:30:26.648Z",
    status: "streaming",
    itemType: "subagents",
    subagents: [subagent("call-9", "Wind-Tunnel Builder")],
  },
];

/** The test stubs only the parts of a type that the view reads. */
function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: Partial<T>): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

const agent = stub<AgentProfile>({
  id: "agent-vegapunk",
  name: "Vegapunk",
  title: "",
  description: "",
  provider: "antigravity",
  model: "gemini",
});

const task = stub<AgentTask>({
  id: "thread-1",
  agentId: agent.id,
  title: "goal",
  origin: "user",
  activeTurnId: "turn-1",
  queuedMessages: [],
});

function dockItems(rows: readonly ConversationMessage[]) {
  const messages = toAgentMessages(rows, agent.id);
  return createSubagentDock({
    rows: () => messages,
    drawnRows: () => [],
    scrollElement: () => undefined,
    hidden: () => false,
  }).items();
}

describe("a side thread's live work", () => {
  it("lists the thread's own running subagents, and the main chat's dock does not", () => {
    const thread = dockItems(threadRows);
    expect(thread.map((item) => (item.kind === "subagent" ? item.subagent.title : item.kind))).toEqual([
      "YouTube Stream Analyst",
      "Factory Repo Analyst",
    ]);
    const main = dockItems(mainRows);
    expect(main.map((item) => (item.kind === "subagent" ? item.subagent.title : item.kind))).toEqual([
      "Wind-Tunnel Builder",
    ]);
  });

  it("shows the pills right above the thread's composer, and a pill opens its subagent", () => {
    const onOpenSubagent = vi.fn();
    const items = dockItems(threadRows);
    const { container } = render(() => (
      <AgentThreadView
        task={task}
        limit={1}
        agent={agent}
        agents={[agent]}
        messages={toAgentMessages(threadRows, agent.id)}
        draft=""
        onDraftChange={() => undefined}
        onSend={async () => true}
        onStop={() => undefined}
        onOpenLink={() => undefined}
        onPreview={() => undefined}
        onAttachmentAction={() => undefined}
        onRespondApproval={async () => true}
        liveWork={
          <LiveWorkDock
            items={items}
            agentName={() => agent.name}
            onOpenSubagent={onOpenSubagent}
            onReveal={() => undefined}
          />
        }
      />
    ));
    const pill = screen.getByRole("button", { name: /YouTube Stream Analyst/u });
    const dock = pill.closest(".live-work-dock");
    const composer = container.querySelector(".composer-wrap");
    expect(dock).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(dock?.nextElementSibling).toBe(composer);
    expect(screen.getByRole("button", { name: /2 working/u })).toBeTruthy();
    pill.click();
    expect(onOpenSubagent).toHaveBeenCalledWith("call-1");
  });
});

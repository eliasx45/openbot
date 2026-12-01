// Fork (docs/fork/FEATURES.md #TBD, "A message steers in once a silent turn answers"): a turn that a
// teammate's message started shows "Thinking it through…" while the model is silent. 1 Dec 2026: Kizaru's turn
// for Kallaway's request showed a bare avatar for 48 s, because the incoming message (author "agent", same
// turn id) counted as the agent's own output and the plain activity line hid its label.
import type { AgentMessage } from "@openbot/ui/data";
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { ConversationProps } from "./features/conversation/conversation-types";
import { createActivityStore } from "./features/conversation/stores/activity-store";

const TURN = "turn-1";

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: unknown): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

function outputShown(rows: AgentMessage[]): boolean {
  return createRoot((dispose) => {
    const store = createActivityStore({
      props: stub<ConversationProps>({ agent: { id: "kizaru", name: "Kizaru" }, activeTurnId: TURN, messages: rows }),
      activeDeliveries: () => [],
      shownMessages: () => rows,
      agentActivityLabels: new Map(),
      turnRuntimes: new Map(),
    });
    const shown = store.activeTurnOutputShown();
    dispose();
    return shown;
  });
}

const row = (id: string, fields: Partial<AgentMessage>): AgentMessage =>
  stub<AgentMessage>({ id, author: "agent", body: "", time: "", kind: "text", turnId: TURN, ...fields });

describe("the activity line of a turn a teammate started", () => {
  it("does not count the teammate's incoming message as the agent's output", () => {
    expect(outputShown([row("kallaway", { senderAgentId: "kallaway", body: "Build the Neon arm." })])).toBe(false);
  });

  it("still counts the agent's own reply", () => {
    const rows = [row("kallaway", { senderAgentId: "kallaway" }), row("answer", { body: "On it." })];
    expect(outputShown(rows)).toBe(true);
  });
});

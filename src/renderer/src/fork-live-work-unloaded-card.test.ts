// @vitest-environment node
import type { ConversationMessage, ConversationSubagent } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import { describe, expect, it } from "vitest";
import { toAgentMessages } from "./app-message-projection";
import { snapshotRows } from "./features/conversation/conversation-merge";
import { createSubagentDock, liveWorkCards, withLiveWorkCards } from "./features/conversation/subagent-dock";

// Fork (docs/fork/FEATURES.md, thread-bugs B3): Vegapunk's main chat, 29 Nov 2026. Turn 09d6d3eb… ran from
// 10:28 UTC with 160 rows; its one subagents card (`…:subagents`, 10:30) listed 3–7 running Gemini
// subagents the whole time (every stored update 13:00–14:00 had ≥ 3 running), yet the "N working" pills
// went for minutes and came back (Elias, 14:56 CET). The dock read only the rows the chat had loaded. A
// window around an older message (a quote, a search hit, a reply jump) keeps only its rows when a
// snapshot comes, and a latest page holds only the end of a long turn, so the card was not loaded.

const TURN = "09d6d3eb-fb96-43bd-a2ca-d2546ef9a646";
const START = Date.parse("2026-11-29T10:28:29.000Z");
const at = (minute: number) => new Date(START + minute * 60_000).toISOString();

const subagent = (id: string, title: string, status: ConversationSubagent["status"]): ConversationSubagent => ({
  id,
  title,
  agentType: "self",
  prompt: null,
  status,
  startedAt: at(2),
  endedAt: status === "running" ? null : at(200),
  steps: [],
  error: null,
});

function thread(cardStatus: ConversationSubagent["status"]): ConversationMessage[] {
  const rows: ConversationMessage[] = [
    { id: TURN, turnId: TURN, author: "user", text: "build the moves", createdAt: at(0), status: "completed" },
    {
      id: `${TURN}:subagents`,
      turnId: TURN,
      author: "assistant",
      text: "- Wind-Tunnel + Move #1 Builder\n- Move #4 Analyze",
      createdAt: at(2),
      status: "streaming",
      itemType: "subagents",
      subagents: [
        subagent("call-1", "Wind-Tunnel + Move #1 Builder", "running"),
        subagent("call-2", "Move #4 Analyze", cardStatus),
      ],
    },
  ];
  for (let n = 1; n <= 60; n += 1)
    rows.push({
      id: `${TURN}:steer-${n}`,
      turnId: TURN,
      author: "user",
      text: `Steer ${n}`,
      createdAt: at(2 + n * 3),
      status: "completed",
      steered: true,
    });
  return rows;
}

function pills(rows: readonly AgentMessage[], cards?: readonly AgentMessage[]): string[] {
  return createSubagentDock({
    rows: () => withLiveWorkCards(rows, cards),
    drawnRows: () => [],
    scrollElement: () => undefined,
    hidden: () => false,
  })
    .items()
    .flatMap((item) => (item.kind === "subagent" ? [item.subagent.title] : []));
}

describe("the live-work pills of a long turn", () => {
  it("lost the running subagents when the chat had a window that does not hold their card", () => {
    const all = thread("running");
    // A window around an older steer: a snapshot keeps only the rows the window holds.
    let loaded = toAgentMessages(all.slice(30, 40), "agent");
    loaded = snapshotRows(loaded, toAgentMessages(all, "agent"), all, {
      mode: "around",
      capped: true,
      whole: false,
      activeTurnId: TURN,
    });
    expect(loaded.some((row) => row.id === `${TURN}:subagents`)).toBe(false);
    expect(pills(loaded)).toEqual([]);
  });

  it("keeps them from the newest snapshot's live cards, and drops one that ended", () => {
    const window = toAgentMessages(thread("running").slice(30, 40), "agent");
    expect(pills(window, liveWorkCards(thread("running"), "agent"))).toEqual([
      "Wind-Tunnel + Move #1 Builder",
      "Move #4 Analyze",
    ]);
    expect(pills(window, liveWorkCards(thread("completed"), "agent"))).toEqual(["Wind-Tunnel + Move #1 Builder"]);
  });

  it("uses the loaded card when the chat has it, and lists a card once", () => {
    const all = thread("running");
    const loaded = toAgentMessages(all.slice(0, 10), "agent");
    expect(pills(loaded, liveWorkCards(all, "agent"))).toEqual(["Wind-Tunnel + Move #1 Builder", "Move #4 Analyze"]);
  });

  it("has no live cards when nothing is being written", () => {
    const done = thread("completed").map((message) =>
      message.id === `${TURN}:subagents` ? { ...message, status: "completed" as const } : message,
    );
    expect(liveWorkCards(done, "agent")).toEqual([]);
  });
});

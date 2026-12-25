import type { ConversationMessage } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { toAgentMessages } from "./app-message-projection";
import { naturalThreadRows } from "./features/conversation/narration-rows";
import { createTurnStreamHold } from "./features/conversation/turn-stream-hold";

// Fork (docs/fork/FEATURES.md, thread-bugs B2): Vegapunk's (Gemini) side thread, 29 Nov 2026, turn
// 6d19613a…. ACP cannot tell a reply from a progress note while it streams, so each reply streams as
// `final_answer` and becomes `commentary` at the agent's next step (`acp-client.ts` `#completeMessage`,
// or the 10 s quiet watch of #111). The side thread always used the classic rows, where commentary is
// folded into the steps row: the reply "Yes — all 5 subagents are actively running right now…"
// (`…:assistant:12`) streamed 11:51:48–58 UTC as a message and vanished at 11:51:58.700 when it became
// commentary (Elias's screenshot 12:52:02 CET, 3 s later). Event order below is that of his database.

const TURN = "6d19613a-d202-403f-8ba3-5599e46499dd";
const AGENT = "agent-vegapunk";
const REPLY = `${TURN}:assistant:12`;
const REPLY_TEXT = "Yes — all 5 subagents are actively running right now (engine code, stream transcript, factory…";

const user = (id: string, at: string, text: string, steered = false): ConversationMessage => ({
  id,
  turnId: TURN,
  author: "user",
  text,
  createdAt: at,
  status: "completed",
  ...(steered ? { steered: true, delivery: { id, status: "running", position: null, steered: true } } : {}),
});

const assistant = (
  suffix: string,
  at: string,
  text: string,
  itemType: string,
  status: "streaming" | "completed",
): ConversationMessage => ({
  id: `${TURN}:${suffix}`,
  turnId: TURN,
  author: "assistant",
  text,
  createdAt: at,
  status,
  itemType,
});

const base: ConversationMessage[] = [
  user(TURN, "2026-11-29T11:45:46.592Z", "@[goal] … use 5 subagents."),
  assistant("thought", "2026-11-29T11:46:24.317Z", "Evaluating sources…", "commentary", "completed"),
  assistant("assistant", "2026-11-29T11:46:50.723Z", "Got it — I'll deeply analyze…", "commentary", "completed"),
  assistant("thought:1", "2026-11-29T11:47:36.517Z", "Subagents deployed in parallel.", "commentary", "completed"),
  assistant(
    "assistant:2",
    "2026-11-29T11:47:37.580Z",
    "Waiting for all 5 subagents to report back.",
    "commentary",
    "completed",
  ),
  user("591d7a60", "2026-11-29T11:51:10.248Z", "also include … are ur subagents working rn?", true),
  assistant("thought:9", "2026-11-29T11:51:21.725Z", "External repository structures…", "commentary", "completed"),
  assistant(
    "assistant:10",
    "2026-11-29T11:51:25.661Z",
    "Checking your 5 running subagents…",
    "commentary",
    "completed",
  ),
  assistant("thought:11", "2026-11-29T11:51:36.618Z", "Subagents initialized…", "commentary", "completed"),
  assistant("thought:16", "2026-11-29T11:51:45.555Z", "Persona data designates…", "commentary", "completed"),
];

/** The stored rows after each event of the database, 11:51:48.789 → 11:51:58.700 UTC. */
const steps: ConversationMessage[][] = [
  [...base, assistant("assistant:12", "2026-11-29T11:51:48.788Z", "", "final_answer", "streaming")],
  [...base, assistant("assistant:12", "2026-11-29T11:51:48.788Z", REPLY_TEXT, "final_answer", "streaming")],
  [...base, assistant("assistant:12", "2026-11-29T11:51:48.788Z", REPLY_TEXT, "commentary", "completed")],
];

/** What `AgentThreadView` draws as a message row (its `shownInThread`, minus the steps rows). */
const drawnTexts = (rows: readonly AgentMessage[]) =>
  rows.filter((row) => row.kind !== "thinking" && row.body.trim().length > 0).map((row) => row.id);

function replay(view: (rows: AgentMessage[]) => AgentMessage[]): string[][] {
  return steps.map((step) => drawnTexts(view(toAgentMessages(step, AGENT))));
}

function vanished(frames: string[][]): string[] {
  const gone: string[] = [];
  for (let index = 1; index < frames.length; index += 1)
    for (const id of frames[index - 1] ?? []) if (!frames[index]?.includes(id)) gone.push(id);
  return gone;
}

describe("a Gemini reply in a side thread", () => {
  it("vanished with the classic rows the thread used: it showed while streaming, then folded into the steps", () => {
    const frames = replay((rows) => rows);
    expect(frames[1]).toContain(REPLY);
    expect(vanished(frames)).toEqual([REPLY]);
  });

  it("never leaves once shown with the natural rows, and stays where it was written", () => {
    const frames = createRoot((dispose) => {
      const held = createTurnStreamHold(() => TURN);
      const result = replay((rows) => naturalThreadRows(rows, "antigravity", held, false));
      dispose();
      return result;
    });
    expect(vanished(frames)).toEqual([]);
    expect(frames[1]).not.toContain(REPLY);
    const last = frames.at(-1) ?? [];
    expect(last).toContain(REPLY);
    expect(last).toContain(`${TURN}:assistant:2`);
    expect(last.indexOf(REPLY)).toBeGreaterThan(last.indexOf("591d7a60"));
  });

  it("shows a reply of a turn that ended with it as the answer, once written", () => {
    const ended = [
      ...base,
      assistant("assistant:12", "2026-11-29T11:51:48.788Z", REPLY_TEXT, "final_answer", "completed"),
    ];
    const rows = createRoot((dispose) => {
      const held = createTurnStreamHold(() => null);
      const result = naturalThreadRows(toAgentMessages(ended, AGENT), "antigravity", held, false);
      dispose();
      return result;
    });
    expect(drawnTexts(rows)).toContain(REPLY);
  });
});

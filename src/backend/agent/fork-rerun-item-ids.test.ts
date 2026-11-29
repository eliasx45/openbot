import { isNarrationItemId } from "@openbot/contracts/conversation-narration";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { earlierRunNoteIds, rerunItemId, storedStreamingRow, TurnRerunItems } from "./fork-rerun-item-ids";

// Fork (docs/fork/FEATURES.md, vanish-2 V1, V2). Shapes of Elias's database (read-only copy, 29 Nov 2026).

const TURN = "cc3ae39e-91e4-42c7-a138-b03ce9919207";
const note = (id: string, text: string, createdAt: string, status: ConversationMessage["status"] = "completed") =>
  ({
    id,
    turnId: TURN,
    author: "assistant",
    text,
    createdAt,
    status,
    itemType: "commentary",
  }) satisfies ConversationMessage;

// Bot Bot (Claude), 20 Nov 23:15 UTC: the first run wrote three notes; the app restarted on 21 Nov and
// the turn ran again from 13:24 with the same id. Its notes `:narration:0…2` replaced the first run's.
const firstRun: ConversationMessage[] = [
  note(`${TURN}:narration:0`, "Checking the still again.", "2026-11-20T23:14:10.000Z"),
  note(
    `${TURN}:narration:1`,
    "The still confirms all 4 tags are gone, with the A/B badges and reels kept.",
    "2026-11-20T23:15:42.541Z",
  ),
  note(`${TURN}:narration:2`, "Rerunning the check under zsh.", "2026-11-20T23:16:37.000Z"),
  note(`${TURN}:reasoning`, "Thinking about the tags.", "2026-11-20T23:14:00.000Z"),
  { ...note(`${TURN}:assistant`, "", "2026-11-20T23:14:00.000Z", "interrupted"), itemType: "agentMessage" },
];
const RERUN_START = Date.parse("2026-11-21T13:24:14.556Z");

describe("a turn that runs again under the same id", () => {
  it("gives the new run's notes new ids, so the first run's notes stay", () => {
    const items = new TurnRerunItems(() => firstRun);
    const ids = [0, 1, 2, 3].map((n) => items.itemId("bot-bot", TURN, RERUN_START, `${TURN}:narration:${n}`));
    expect(ids).toEqual([
      `${TURN}:narration:1000`,
      `${TURN}:narration:1001`,
      `${TURN}:narration:1002`,
      `${TURN}:narration:3`,
    ]);
    expect(new Set([...ids, ...firstRun.map((message) => message.id)]).size).toBe(ids.length + firstRun.length);
    for (const id of ids) expect(isNarrationItemId(id, "claude")).toBe(true);
    // The same provider id keeps its new id for the rest of the run (deltas, then item/completed).
    expect(items.itemId("bot-bot", TURN, RERUN_START, `${TURN}:narration:1`)).toBe(`${TURN}:narration:1001`);
  });

  it("keeps the turn's answer and reasoning ids, and changes nothing in a first run", () => {
    const items = new TurnRerunItems(() => firstRun);
    expect(items.itemId("bot-bot", TURN, RERUN_START, `${TURN}:assistant`)).toBe(`${TURN}:assistant`);
    expect(items.itemId("bot-bot", TURN, RERUN_START, `${TURN}:reasoning`)).toBe(`${TURN}:reasoning`);
    const fresh = new TurnRerunItems(() => []);
    expect(fresh.itemId("bot-bot", TURN, RERUN_START, `${TURN}:narration:0`)).toBe(`${TURN}:narration:0`);
    // Notes written in this run (after it started) are this run's own, not an earlier run's.
    const sameRun = [note(`${TURN}:narration:0`, "Now.", "2026-11-21T13:24:20.000Z")];
    expect(earlierRunNoteIds(sameRun, TURN, RERUN_START).size).toBe(0);
  });

  it("numbers Antigravity replies and thoughts of a second run apart from the first", () => {
    const turn = "9a6e959a-944c-43d9-92d5-1e6a99e3ece5";
    const stored = [
      { ...note(`${turn}:assistant:2`, "First run reply.", "2026-11-25T13:40:00.000Z"), turnId: turn },
      { ...note(`${turn}:thought`, "First run thought.", "2026-11-25T13:39:00.000Z"), turnId: turn },
    ];
    const items = new TurnRerunItems(() => stored);
    const start = Date.parse("2026-11-25T14:00:00.000Z");
    expect(items.itemId("vegapunk", turn, start, `${turn}:assistant:2`)).toBe(`${turn}:assistant:1002`);
    expect(items.itemId("vegapunk", turn, start, `${turn}:thought`)).toBe(`${turn}:thought:1000`);
    expect(rerunItemId(`${turn}:assistant:2`, new Set([`${turn}:assistant:1002`]))).toBe(`${turn}:assistant:2002`);
  });
});

describe("a reply that streams on after a pause", () => {
  // Vegapunk (Gemini), 23 Nov 11:01:48–11:03:08 UTC, row `b38554fb…:assistant:263`: 423 characters were
  // stored while it streamed; after a pause of 80 s the live snapshot no longer held the row, a new empty
  // row took the id, and the store kept only the 128 characters after the pause until the reply ended.
  const ID = "b38554fb-c46e-4ebf-b1de-bef48e3d5bb0:assistant:263";
  const written = "\n\n### 1. Saved Both Pill-Pluck Variations + Rarity Rule\n- Saved into the pill-pluck folder…";

  it("goes on from the stored text", () => {
    const stored = [
      {
        id: ID,
        turnId: "b38554fb-c46e-4ebf-b1de-bef48e3d5bb0",
        author: "assistant",
        text: written,
        createdAt: "2026-11-23T11:01:47.392Z",
        status: "streaming",
        itemType: "final_answer",
      } satisfies ConversationMessage,
    ];
    const row = storedStreamingRow(stored, ID);
    expect(row?.text).toBe(written);
    if (!row) return;
    row.text += "\n\nFinishing the gallery rebuild.";
    expect(row.text.startsWith(written)).toBe(true);
    expect(stored[0]?.text).toBe(written);
  });

  it("starts a new row for an item the store does not hold or has finished", () => {
    expect(storedStreamingRow([], ID)).toBeUndefined();
    expect(storedStreamingRow([note(ID, "Done.", "2026-11-23T11:01:47.392Z")], ID)).toBeUndefined();
  });
});

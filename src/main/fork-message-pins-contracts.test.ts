// @vitest-environment node
// Fork (docs/fork/FEATURES.md, "Pin any message"): the pin contracts take every message id the chat shows,
// including an agent's reply inside a turn (`<turn>:assistant:<n>`), on IPC and on the team API.
import {
  isMessagePinner,
  isPinnedMessagesSnapshot,
  MESSAGE_PINS_LIST_LIMIT,
  type PinnedMessage,
} from "@openbot/contracts/ipc";
import {
  decodeMessagePinsResponse,
  MESSAGE_PINS_CODECS,
  MESSAGE_PINS_ROUTES,
  messagePinsEvent,
} from "@openbot/contracts/team-protocol/message-pins-v1";
import { describe, expect, it } from "vitest";

const NARRATION_ID = "09d6d3eb-fb96-43bd-a2ca-d2546ef9a646:assistant:154";

function pin(overrides: Partial<PinnedMessage> = {}): PinnedMessage {
  return {
    messageId: NARRATION_ID,
    taskId: null,
    threadTitle: null,
    pinnedAt: "2026-11-29T13:24:33.763Z",
    pinnedBy: { kind: "person", sender: null },
    author: "agent",
    sender: null,
    senderAgentId: null,
    createdAt: "2026-11-29T12:00:00.000Z",
    text: "Where to read them, and the honest migration status.",
    ...overrides,
  };
}

describe("message pin contracts", () => {
  it("accept a snapshot with a narration reply, a side-thread pin and an agent's pin", () => {
    const snapshot = {
      agentId: "agent-c3ec4654",
      pins: [
        pin(),
        pin({ messageId: "side-1", taskId: "task-1", threadTitle: "Research" }),
        pin({ messageId: "user-1", author: "user", pinnedBy: { kind: "agent", agentId: "agent-c3ec4654" } }),
      ],
    };
    expect(isPinnedMessagesSnapshot(snapshot)).toBe(true);
    expect(decodeMessagePinsResponse(snapshot)).toBe(snapshot);
  });

  it("reject malformed pins and lists over the limit", () => {
    expect(isPinnedMessagesSnapshot({ agentId: "a", pins: [pin({ messageId: "" })] })).toBe(false);
    expect(isPinnedMessagesSnapshot({ agentId: "a", pins: [{ ...pin(), author: "system" }] })).toBe(false);
    expect(isPinnedMessagesSnapshot({ agentId: "a", pins: [pin({ text: "x".repeat(1_001) })] })).toBe(false);
    expect(
      isPinnedMessagesSnapshot({
        agentId: "a",
        pins: Array.from({ length: MESSAGE_PINS_LIST_LIMIT + 1 }, () => pin()),
      }),
    ).toBe(false);
    expect(() => decodeMessagePinsResponse({ agentId: "a" })).toThrow("Invalid pinned messages.");
  });

  it("know a person and an agent as pinners, and nothing else", () => {
    expect(isMessagePinner({ kind: "person", sender: null })).toBe(true);
    expect(isMessagePinner({ kind: "person", sender: { id: "m1", name: "Elias" } })).toBe(true);
    expect(isMessagePinner({ kind: "agent", agentId: "agent-1" })).toBe(true);
    expect(isMessagePinner({ kind: "agent" })).toBe(false);
    expect(isMessagePinner({ kind: "robot" })).toBe(false);
  });

  it("carry a narration pin over the team API in the main chat and in a side thread", () => {
    const set = MESSAGE_PINS_CODECS.get(MESSAGE_PINS_ROUTES.set);
    expect(set).toBeDefined();
    for (const taskId of [null, "task-1"]) {
      const input = { agentId: "agent-1", taskId, messageId: NARRATION_ID, pinned: true };
      expect(set?.request(input)).toEqual(input);
    }
    const snapshot = { agentId: "agent-1", pins: [pin()] };
    expect(set?.response(200, snapshot)).toEqual(snapshot);
  });

  it("read the pins-changed event", () => {
    expect(messagePinsEvent({ type: "message-pins-changed", agentId: "agent-1" })).toEqual({
      type: "message-pins-changed",
      agentId: "agent-1",
    });
    expect(messagePinsEvent({ type: "other" })).toBeNull();
    expect(() => messagePinsEvent({ type: "message-pins-changed", agentId: 4 })).toThrow();
  });
});

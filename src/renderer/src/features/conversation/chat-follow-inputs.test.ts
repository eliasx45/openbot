import { describe, expect, it } from "vitest";
import { type FollowInputs, onlyLastMessageChanged } from "./chat-follow-inputs";

// Fork (perf F3): a streamed delta costs one frame of follow-up, a real change (a new turn, another chat,
// a question) the full follow of the latest.
const base: FollowInputs = {
  agentId: "agent-1",
  serverId: "local",
  activeTurnId: "turn-1",
  queueSignature: "",
  lastMessageBody: "Hello",
  lastMessageStatus: "streaming",
  deliverySignature: undefined,
  loaded: true,
  prompt: undefined,
  unreadCount: 0,
};

describe("the follow-the-latest inputs", () => {
  it("count a delta of the last message as a delta", () => {
    expect(onlyLastMessageChanged(base, { ...base, lastMessageBody: "Hello, world" })).toBe(true);
    expect(onlyLastMessageChanged(base, { ...base, lastMessageStatus: "completed" })).toBe(true);
    expect(onlyLastMessageChanged(base, { ...base, deliverySignature: "d1:read:0" })).toBe(true);
  });

  it("count a new turn, a question, a read or another chat as a real change", () => {
    expect(onlyLastMessageChanged(base, { ...base, activeTurnId: null })).toBe(false);
    expect(onlyLastMessageChanged(base, { ...base, prompt: { questions: [] } })).toBe(false);
    expect(onlyLastMessageChanged(base, { ...base, unreadCount: 2 })).toBe(false);
    expect(onlyLastMessageChanged(base, { ...base, agentId: "agent-2" })).toBe(false);
    expect(onlyLastMessageChanged(base, { ...base, loaded: false })).toBe(false);
    expect(onlyLastMessageChanged(base, { ...base, queueSignature: "q1:queued" })).toBe(false);
  });
});

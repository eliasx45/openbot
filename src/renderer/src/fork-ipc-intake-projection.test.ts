// Fork (perf F5): a chat event projects only the messages that changed, and the text cleaner skips its passes
// when a reply holds no citation.
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectedAgentMessage, projectionKey, toAgentMessage, toAgentMessages } from "./app-message-projection";
import { createStoredMessage, markStoredFrom, storedFrom, updateStored } from "./app-stored-values";

function message(id: string, text: string, extra: Partial<ConversationMessage> = {}): ConversationMessage {
  return { id, author: "assistant", text, createdAt: "2026-11-29T10:00:00.000Z", status: "completed", ...extra };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("projected rows", () => {
  it("keeps the row of the same message object, and makes a new one for a changed message", () => {
    const one = message("1", "hello");
    const row = projectedAgentMessage(one, "agent-1");
    expect(projectedAgentMessage(one, "agent-1")).toBe(row);
    expect(row).toEqual(toAgentMessage(one, "agent-1"));
    expect(projectedAgentMessage(message("1", "hello"), "agent-1")).not.toBe(row);
    expect(projectedAgentMessage(one, "agent-2")).not.toBe(row);
  });

  it("makes the row again on a new day, so its time label follows the day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const one = message("1", "hello");
    const key = projectionKey();
    const row = projectedAgentMessage(one, "agent-1", key);
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
    const next = projectedAgentMessage(one, "agent-1", projectionKey());
    expect(next).not.toBe(row);
    expect(next.time).toBe(toAgentMessage(one, "agent-1").time);
  });

  it("gives other callers of toAgentMessages a copy they may change", () => {
    const one = message("1", "hello");
    const [first] = toAgentMessages([one], "agent-1");
    if (first) first.body = "changed";
    expect(toAgentMessages([one], "agent-1")[0]?.body).toBe("hello");
  });

  it("knows which row a stored message was set from, and any other write ends that", () => {
    const row = projectedAgentMessage(message("1", "a"), "agent-1");
    const stored = createStoredMessage({ ...row, animate: false }, row);
    expect(storedFrom(stored, row)).toBe(true);
    updateStored(stored, { ...row, body: "streamed" });
    expect(storedFrom(stored, row)).toBe(false);
    markStoredFrom(stored, row);
    expect(storedFrom(stored, row)).toBe(true);
  });
});

describe("cleanAgentMessageText", () => {
  it("returns a reply without citations as it is and still removes citations", () => {
    const plain = "A reply with `code` and a [link](https://example.com).";
    expect(cleanAgentMessageText(plain)).toBe(plain);
    expect(cleanAgentMessageText("Done\u{e200}cite\u{e202}turn0\u{e201} now")).toBe("Done now");
    expect(cleanAgentMessageText("Streaming \u{e200}cit")).toBe("Streaming ");
    expect(cleanAgentMessageText('See :codex-file-citation{path="/tmp/a.txt"}')).toBe("See [a.txt](</tmp/a.txt>)");
  });
});

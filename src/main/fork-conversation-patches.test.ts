// Fork (perf F5, "Chat events send only what changed"): the main process sends a window the whole chat
// once and then only what changed; the page makes the same snapshot again, or asks for it whole.
import {
  advanceConversationStream,
  applyConversationPatch,
  type ConversationMessage,
  type ConversationSnapshot,
  type ConversationStreamState,
  conversationStreamKey,
  isAgentEvent,
  isConversationPatch,
  isScopedConversationPatchPayload,
  type ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { decodeScopedAgentEvent } from "../preload/agent-event-decoding";
import { ConversationPatchForwarder } from "./conversation-patch-forwarder";

function message(id: string, text: string, extra: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id,
    author: "assistant",
    text,
    createdAt: `2026-11-29T10:00:${id.padStart(2, "0")}.000Z`,
    status: "completed",
    ...extra,
  };
}

function snapshot(
  messages: ConversationMessage[],
  revision = 1,
  activeTurnId: string | null = null,
): ConversationSnapshot {
  return { agentId: "agent-1", threadId: "thread-1", activeTurnId, revision, messages };
}

/** What a page holds after a payload, the way agent-event-hub.ts keeps it. */
function receive(
  state: ConversationStreamState | undefined,
  payload: ScopedAgentWireEvent,
): ConversationStreamState | null {
  if (isScopedConversationPatchPayload(payload)) return applyConversationPatch(state, payload.patch);
  if (payload.event.type !== "conversation") throw new Error("not a chat");
  return advanceConversationStream(state, payload.event.snapshot, payload.conversationVersion ?? -1).state;
}

describe("chat patches between the main process and a window", () => {
  it("sends the whole chat first, then only the changed and new messages with the full order", () => {
    const forwarder = new ConversationPatchForwarder();
    const first = forwarder.publish("local", snapshot([message("1", "a"), message("2", "b")]), false);
    const whole = first.payloadFor(7);
    expect(isScopedConversationPatchPayload(whole)).toBe(false);
    first.sent(7);
    let held = receive(undefined, whole);

    const next = forwarder.publish(
      "local",
      snapshot([message("1", "a"), message("2", "b2"), message("3", "c")], 2, "turn-1"),
      false,
    );
    const payload = next.payloadFor(7);
    if (!isScopedConversationPatchPayload(payload)) throw new Error("expected a patch");
    expect(payload.patch.messages.map((item) => item.id)).toEqual(["2", "3"]);
    expect(payload.patch.order).toEqual(["1", "2", "3"]);
    expect(payload.patch).toMatchObject({ baseVersion: 1, version: 2, revision: 2, activeTurnId: "turn-1" });
    next.sent(7);
    held = receive(held ?? undefined, payload);
    expect(held?.snapshot).toEqual(snapshot([message("1", "a"), message("2", "b2"), message("3", "c")], 2, "turn-1"));
  });

  it("keeps the object of an unchanged message on both sides, so the page can skip it", () => {
    const forwarder = new ConversationPatchForwarder();
    const one = message("1", "a");
    forwarder.publish("local", snapshot([one]), false).sent(1);
    // A remote server sends fresh objects each time: equal data keeps the held object.
    const step = forwarder.publish("local", snapshot([message("1", "a"), message("2", "b")], 2), false);
    const payload = step.payloadFor(1);
    if (!isScopedConversationPatchPayload(payload)) throw new Error("expected a patch");
    expect(payload.patch.messages.map((item) => item.id)).toEqual(["2"]);

    const page = advanceConversationStream(undefined, snapshot([message("1", "a")]), 1).state;
    const before = page.byId.get("1");
    const after = applyConversationPatch(page, payload.patch);
    expect(after?.byId.get("1")).toBe(before);
  });

  it("handles a removed message and a new order", () => {
    const forwarder = new ConversationPatchForwarder();
    const start = forwarder.publish(
      "local",
      snapshot([message("1", "a"), message("2", "b"), message("3", "c")]),
      false,
    );
    start.sent(1);
    let held = receive(undefined, start.payloadFor(1));
    const step = forwarder.publish("local", snapshot([message("3", "c"), message("1", "a")], 2), false);
    const payload = step.payloadFor(1);
    if (!isScopedConversationPatchPayload(payload)) throw new Error("expected a patch");
    expect(payload.patch.messages).toEqual([]);
    held = receive(held ?? undefined, payload);
    expect(held?.snapshot.messages.map((item) => item.id)).toEqual(["3", "1"]);
  });

  it("sends the whole chat to a window that did not get the last event", () => {
    const forwarder = new ConversationPatchForwarder();
    forwarder.publish("local", snapshot([message("1", "a")]), false).sent(1);
    // The send to window 1 failed (it was loading): it is not marked as sent.
    forwarder.publish("local", snapshot([message("1", "a2")], 2), false);
    const third = forwarder.publish("local", snapshot([message("1", "a3")], 3), false);
    const payload = third.payloadFor(1);
    expect(isScopedConversationPatchPayload(payload)).toBe(false);
    expect(payload).toMatchObject({ conversationVersion: 3 });
  });

  it("keeps windows apart: each gets what builds on what it holds", () => {
    const forwarder = new ConversationPatchForwarder();
    forwarder.publish("local", snapshot([message("1", "a")]), false).sent(1);
    const step = forwarder.publish("local", snapshot([message("1", "a"), message("2", "b")], 2), false);
    expect(isScopedConversationPatchPayload(step.payloadFor(1))).toBe(true);
    expect(isScopedConversationPatchPayload(step.payloadFor(2))).toBe(false);
  });

  it("a page that misses a patch drops it; a resync sends the latest whole chat it builds on again", () => {
    const forwarder = new ConversationPatchForwarder();
    const first = forwarder.publish("local", snapshot([message("1", "a")]), false);
    first.sent(1);
    let held = receive(undefined, first.payloadFor(1));
    const lost = forwarder.publish("local", snapshot([message("1", "a"), message("2", "b")], 2), false);
    lost.sent(1); // sent, but the page never applied it
    const step = forwarder.publish(
      "local",
      snapshot([message("1", "a"), message("2", "b"), message("3", "c")], 3),
      false,
    );
    const payload = step.payloadFor(1);
    step.sent(1);
    expect(receive(held ?? undefined, payload)).toBeNull();

    const whole = forwarder.resync(1, "local", "agent-1", "thread-1");
    if (!whole) throw new Error("expected the whole chat");
    expect(whole.conversationVersion).toBe(3);
    forwarder.markSent(1, "local", "agent-1", "thread-1", 3);
    held = receive(held ?? undefined, whole);
    const after = forwarder.publish("local", snapshot([message("1", "a"), message("3", "c")], 4), false);
    const patch = after.payloadFor(1);
    expect(isScopedConversationPatchPayload(patch)).toBe(true);
    held = receive(held ?? undefined, patch);
    expect(held?.snapshot.messages.map((item) => item.id)).toEqual(["1", "3"]);
  });

  it("forgets a reloaded window and the oldest chats past its limit", () => {
    const forwarder = new ConversationPatchForwarder();
    forwarder.publish("local", snapshot([message("1", "a")]), false).sent(1);
    forwarder.forgetWindow(1);
    expect(
      isScopedConversationPatchPayload(
        forwarder.publish("local", snapshot([message("1", "b")], 2), false).payloadFor(1),
      ),
    ).toBe(false);

    const limited = new ConversationPatchForwarder();
    limited.publish("local", snapshot([message("1", "a")]), false, { limit: 2 }).sent(1);
    limited.publish("local", { ...snapshot([message("1", "a")]), agentId: "agent-2" }, false, { limit: 2 }).sent(1);
    limited.publish("local", { ...snapshot([message("1", "a")]), agentId: "agent-3" }, false, { limit: 2 }).sent(1);
    expect(limited.size).toBe(2);
    expect(limited.resync(1, "local", "agent-1", "thread-1")).toBeNull();
    const again = limited.publish("local", snapshot([message("1", "b")], 2), false, { limit: 2 });
    expect(isScopedConversationPatchPayload(again.payloadFor(1))).toBe(false);
  });

  it("patches a task thread's chat as its own stream, and the page makes a task event of it", () => {
    const forwarder = new ConversationPatchForwarder();
    const task = { taskId: "task-1" };
    const first = forwarder.publish("local", snapshot([message("1", "a")]), false, task);
    expect(first.payloadFor(1)).toMatchObject({ event: { type: "agent-task-conversation", taskId: "task-1" } });
    first.sent(1);
    // The agent's own chat with the same thread id is another stream.
    expect(
      isScopedConversationPatchPayload(forwarder.publish("local", snapshot([message("1", "a")]), false).payloadFor(1)),
    ).toBe(false);
    const second = forwarder.publish("local", snapshot([message("1", "a"), message("2", "b")], 2), false, task);
    const payload = second.payloadFor(1);
    if (!isScopedConversationPatchPayload(payload)) throw new Error("expected a patch");
    expect(payload.patch.taskId).toBe("task-1");
    expect(decodeScopedAgentEvent(structuredClone(payload))).toEqual(payload);
    expect(forwarder.resync(1, "local", "agent-1", "thread-1", "task-1")).toMatchObject({
      event: { type: "agent-task-conversation", taskId: "task-1" },
      conversationVersion: 2,
    });
  });

  it("sends a chat that names a message twice whole", () => {
    const forwarder = new ConversationPatchForwarder();
    forwarder.publish("local", snapshot([message("1", "a")]), false).sent(1);
    const step = forwarder.publish("local", snapshot([message("1", "a"), message("1", "b")], 2), false);
    expect(isScopedConversationPatchPayload(step.payloadFor(1))).toBe(false);
  });

  it("keeps each server's chats apart", () => {
    expect(conversationStreamKey("local", "a", "t")).not.toBe(conversationStreamKey("remote", "a", "t"));
    const forwarder = new ConversationPatchForwarder();
    forwarder.publish("local", snapshot([message("1", "a")]), false).sent(1);
    const remote = forwarder.publish("server-2", snapshot([message("1", "a")], 2), true);
    const payload = remote.payloadFor(1);
    expect(isScopedConversationPatchPayload(payload)).toBe(false);
    expect(payload).toMatchObject({ serverId: "server-2", bufferedLive: true });
  });

  it("makes the same snapshot after a long random run of changes, with sends that fail", () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const forwarder = new ConversationPatchForwarder();
    let messages: ConversationMessage[] = [];
    let held: ConversationStreamState | undefined;
    let next = 1;
    let patches = 0;
    for (let round = 1; round <= 400; round += 1) {
      const roll = random();
      if (roll < 0.4 || messages.length === 0) messages = [...messages, message(String(next++), `m${round}`)];
      else if (roll < 0.75) {
        const index = Math.floor(random() * messages.length);
        messages = messages.map((item, at) =>
          at === index ? { ...item, text: `${item.text}+`, status: random() < 0.5 ? "streaming" : "completed" } : item,
        );
      } else if (roll < 0.9) messages = messages.filter((_, at) => at !== Math.floor(random() * messages.length));
      else messages = [...messages].reverse();
      // Each event holds fresh copies, as a remote server's do.
      const published = snapshot(structuredClone(messages), round);
      const step = forwarder.publish("local", published, false);
      const payload = step.payloadFor(1);
      if (random() < 0.08) continue; // the send failed: nothing is marked
      // The IPC copies the payload.
      const copy = decodeScopedAgentEvent(structuredClone(payload));
      step.sent(1);
      if (isScopedConversationPatchPayload(copy)) patches += 1;
      const after = receive(held, copy);
      if (!after) throw new Error(`round ${round}: a patch did not apply`);
      held = after;
      expect(held.snapshot).toEqual(published);
    }
    expect(patches).toBeGreaterThan(250);
  });
});

describe("the chat patch contract", () => {
  it("checks a patch, and the decoder keeps the version of a whole chat", () => {
    const patch = {
      agentId: "agent-1",
      threadId: null,
      activeTurnId: null,
      revision: 3,
      version: 2,
      baseVersion: 1,
      messages: [message("1", "a")],
      order: ["1"],
    };
    expect(isConversationPatch(patch)).toBe(true);
    expect(isConversationPatch({ ...patch, version: 1 })).toBe(false);
    expect(isConversationPatch({ ...patch, order: [""] })).toBe(false);
    expect(isConversationPatch({ ...patch, messages: [{ id: "1" }] })).toBe(false);
    expect(() => decodeScopedAgentEvent({ serverId: "local", patch: { ...patch, revision: -1 } })).toThrow(/^Invalid /);
    const whole = {
      serverId: "local",
      event: { type: "conversation", snapshot: snapshot([message("1", "a")]) },
      conversationVersion: 4,
    };
    expect(decodeScopedAgentEvent(whole)).toEqual(whole);
    expect(() => decodeScopedAgentEvent({ ...whole, conversationVersion: -1 })).toThrow(/^Invalid /);
  });

  it("leaves the agent event union as it was: a patch is not an agent event", () => {
    // Remote servers, the phone and the web client decode agent events with isAgentEvent; the patch
    // shape only travels from this computer's main process to its own windows.
    expect(isAgentEvent({ type: "conversation-patch" })).toBe(false);
    expect(isAgentEvent({ type: "conversation", snapshot: snapshot([message("1", "a")]) })).toBe(true);
  });
});

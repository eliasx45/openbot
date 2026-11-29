// Fork (perf F5, "Chat events send only what changed"): one bridge listener for the page, chat patches made
// whole again, and a missed patch asks the main process for the whole chat.
import {
  advanceConversationStream,
  type ConversationMessage,
  type ConversationResyncInput,
  type ConversationSnapshot,
  type ConversationStreamState,
  type ScopedAgentEvent,
  type ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import { onScopedAgentEvent, type ScopedAgentEventSource } from "./agent-event-hub";

function message(id: string, text: string): ConversationMessage {
  return { id, author: "assistant", text, createdAt: "2026-11-29T10:00:00.000Z", status: "completed" };
}

function snapshot(messages: ConversationMessage[], revision: number): ConversationSnapshot {
  return { agentId: "agent-1", threadId: "thread-1", activeTurnId: null, revision, messages };
}

/**
 * The main process's side for one window (src/main/conversation-patch-forwarder.ts, which the renderer
 * may not import): the whole chat until the window holds the last version, then patches.
 */
class FakeMain {
  #state: ConversationStreamState | undefined;
  #held = 0;

  publish(value: ConversationSnapshot): { payload: ScopedAgentWireEvent; sent: () => void } {
    const previous = this.#state;
    const step = advanceConversationStream(previous, value);
    this.#state = step.state;
    const payload: ScopedAgentWireEvent =
      previous && this.#held === previous.version
        ? {
            serverId: "local",
            patch: {
              agentId: value.agentId,
              threadId: value.threadId,
              activeTurnId: value.activeTurnId,
              revision: value.revision,
              version: step.state.version,
              baseVersion: previous.version,
              messages: step.changed,
              order: step.order,
            },
          }
        : this.whole();
    return { payload, sent: () => (this.#held = step.state.version) };
  }

  whole(): ScopedAgentEvent {
    const state = this.#state;
    if (!state) throw new Error("nothing published");
    return {
      serverId: "local",
      event: { type: "conversation", snapshot: state.snapshot },
      conversationVersion: state.version,
    };
  }

  resync(): ScopedAgentEvent {
    const whole = this.whole();
    this.#held = whole.conversationVersion ?? 0;
    return whole;
  }
}

function fakeBridge() {
  const listeners = new Set<(scoped: ScopedAgentWireEvent) => void>();
  const resyncs: ConversationResyncInput[] = [];
  let subscriptions = 0;
  const source: ScopedAgentEventSource = {
    onScopedEvent: (listener) => {
      subscriptions += 1;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resyncConversation: async (input) => {
      resyncs.push(input);
    },
  };
  return {
    source,
    resyncs,
    subscriptions: () => subscriptions,
    listening: () => listeners.size,
    send: (scoped: ScopedAgentWireEvent) => {
      // The IPC and the context bridge copy what they carry.
      const copy = structuredClone(scoped);
      for (const listener of [...listeners]) listener(copy);
    },
  };
}

function conversations(events: ScopedAgentEvent[]): ConversationSnapshot[] {
  return events.flatMap((scoped) => (scoped.event.type === "conversation" ? [scoped.event.snapshot] : []));
}

describe("agent event hub", () => {
  it("listens to the bridge once for any number of listeners and stops with the last", () => {
    const bridge = fakeBridge();
    const seen: string[] = [];
    const stops = Array.from({ length: 20 }, (_, index) =>
      onScopedAgentEvent(bridge.source, (scoped) => seen.push(`${index}:${scoped.event.type}`)),
    );
    expect(bridge.subscriptions()).toBe(1);
    bridge.send({ serverId: "local", event: { type: "crm-changed" } });
    expect(seen).toHaveLength(20);
    for (const stop of stops) stop();
    expect(bridge.listening()).toBe(0);
  });

  it("gives every listener the event when one listener throws", async () => {
    const bridge = fakeBridge();
    const errors: unknown[] = [];
    const microtask = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((run) => {
      try {
        run();
      } catch (error) {
        errors.push(error);
      }
    });
    const seen: number[] = [];
    onScopedAgentEvent(bridge.source, () => {
      throw new Error("listener failed");
    });
    onScopedAgentEvent(bridge.source, () => seen.push(1));
    bridge.send({ serverId: "local", event: { type: "crm-changed" } });
    expect(seen).toEqual([1]);
    expect(errors).toHaveLength(1);
    microtask.mockRestore();
  });

  it("makes whole chats from patches, and unchanged messages keep their objects", () => {
    const bridge = fakeBridge();
    const main = new FakeMain();
    const events: ScopedAgentEvent[] = [];
    onScopedAgentEvent(bridge.source, (scoped) => events.push(scoped));
    const publish = (value: ConversationSnapshot) => {
      const step = main.publish(value);
      bridge.send(step.payload);
      step.sent();
    };
    publish(snapshot([message("1", "a"), message("2", "b")], 1));
    publish(snapshot([message("1", "a"), message("2", "b"), message("3", "c")], 2));
    publish(snapshot([message("1", "a"), message("3", "c2")], 3));
    const [first, second, third] = conversations(events);
    expect(second).toEqual(snapshot([message("1", "a"), message("2", "b"), message("3", "c")], 2));
    expect(third).toEqual(snapshot([message("1", "a"), message("3", "c2")], 3));
    expect(second?.messages[0]).toBe(first?.messages[0]);
    expect(third?.messages[0]).toBe(first?.messages[0]);
    expect(third?.messages[1]).not.toBe(second?.messages[2]);
    // A listener that changes its event's list does not change what the hub holds.
    third?.messages.splice(0);
    publish(snapshot([message("1", "a"), message("3", "c2"), message("4", "d")], 4));
    expect(conversations(events)[3]?.messages.map((item) => item.id)).toEqual(["1", "3", "4"]);
  });

  it("drops a patch it cannot apply, asks once for the whole chat, and goes on from it", async () => {
    const bridge = fakeBridge();
    const main = new FakeMain();
    const events: ScopedAgentEvent[] = [];
    onScopedAgentEvent(bridge.source, (scoped) => events.push(scoped));
    const first = main.publish(snapshot([message("1", "a")], 1));
    bridge.send(first.payload);
    first.sent();
    // This patch goes missing on the way.
    main.publish(snapshot([message("1", "a"), message("2", "b")], 2)).sent();
    for (const revision of [3, 4]) {
      const step = main.publish(snapshot([message("1", "a"), message("2", `b${revision}`)], revision));
      bridge.send(step.payload);
      step.sent();
    }
    expect(conversations(events)).toHaveLength(1);
    expect(bridge.resyncs).toEqual([{ serverId: "local", agentId: "agent-1", threadId: "thread-1" }]);
    await Promise.resolve();

    bridge.send(main.resync());
    const after = main.publish(snapshot([message("1", "a"), message("2", "b5")], 5));
    bridge.send(after.payload);
    after.sent();
    const shown = conversations(events);
    expect(shown.map((item) => item.revision)).toEqual([1, 4, 5]);
    expect(shown.at(-1)).toEqual(snapshot([message("1", "a"), message("2", "b5")], 5));
  });

  it("passes a whole chat without a version through, and no patch builds on it", () => {
    const bridge = fakeBridge();
    const events: ScopedAgentEvent[] = [];
    onScopedAgentEvent(bridge.source, (scoped) => events.push(scoped));
    // A web client or preview source sends plain agent events.
    bridge.send({ serverId: "local", event: { type: "conversation", snapshot: snapshot([message("1", "a")], 1) } });
    bridge.send({
      serverId: "local",
      patch: {
        agentId: "agent-1",
        threadId: "thread-1",
        activeTurnId: null,
        revision: 2,
        version: 1,
        baseVersion: 0,
        messages: [],
        order: ["1"],
      },
    });
    expect(conversations(events)).toHaveLength(1);
    expect(bridge.resyncs).toHaveLength(1);
  });
});

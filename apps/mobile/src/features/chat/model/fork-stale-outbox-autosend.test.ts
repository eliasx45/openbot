// Fork (docs/fork/FEATURES.md, "#198 Stale phone outbox messages do not auto-send"): an unsent phone
// message that sat offline or failed before reaching the host (firstAttemptAt === null) must not silently
// auto-send hours or days later on reopen or reconnect and appear as the latest message in the chat.
import { describe, expect, it, vi } from "vitest";
import type { OutboxMessage, PersistedOutbox } from "./outbox";
import { type OutboxStorage, OutboxStore } from "./outbox-store";

vi.mock("@/features/workspace/model/connection-waits", () => import("../../workspace/model/connection-waits"));

const SERVER = "srv-mac";
const TARGET = { kind: "agent", serverId: SERVER, agentId: "owl" } as const;

const DEC_6 = Date.parse("2026-12-06T08:39:00.000Z");
const DEC_9 = Date.parse("2026-12-09T05:07:47.000Z");

function savedMessage(overrides: Partial<OutboxMessage> = {}): OutboxMessage {
  return {
    clientMessageId: "cm-dec6",
    target: TARGET,
    text: "Here r the others that one will be in exam",
    replyToMessageId: null,
    files: [],
    createdAt: new Date(DEC_6).toISOString(),
    firstAttemptAt: null,
    repeatSafe: false,
    state: "waiting",
    messageId: null,
    error: null,
    returned: false,
    stopped: false,
    ...overrides,
  };
}

function memoryStorage(initial: OutboxMessage[]): OutboxStorage {
  let saved: PersistedOutbox = { version: 1, messages: initial };
  return {
    load: async () => ({ messages: saved.messages, dropped: false }),
    save: async (next) => {
      saved = next;
    },
    keepUnreadable: async () => undefined,
    writeFiles: async () => [],
    readFile: async () => "",
    fileUri: () => "",
    removeFiles: async () => undefined,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

describe("stale phone outbox auto-send guard (#198)", () => {
  it("does not auto-send a 3-day-old persisted waiting message on app reopen", async () => {
    const clock = DEC_9;
    const deliver = vi.fn(async () => ({ messageId: "delivered-1" }));
    const store = new OutboxStore({
      storage: memoryStorage([savedMessage({ state: "waiting", firstAttemptAt: null })]),
      deliver,
      describeError: () => "err",
      now: () => clock,
      randomId: () => "id-1",
    });

    store.setOnline(new Set([SERVER]));
    await store.load();
    await flushMicrotasks();

    expect(deliver).not.toHaveBeenCalled();
    const [msg] = store.snapshot().messages;
    expect(msg?.state).toBe("failed");
    expect(msg?.stopped).toBe(true);
  });

  it("does not auto-send a 3-day-old persisted failed message on reconnect", async () => {
    const deliver = vi.fn(async () => ({ messageId: "delivered-2" }));
    const store = new OutboxStore({
      storage: memoryStorage([savedMessage({ state: "failed", firstAttemptAt: null, error: "offline" })]),
      deliver,
      describeError: () => "err",
      now: () => DEC_9,
      randomId: () => "id-2",
    });

    await store.load();
    store.setOnline(new Set([SERVER]));
    await flushMicrotasks();

    expect(deliver).not.toHaveBeenCalled();
    expect(store.snapshot().messages[0]?.state).toBe("failed");
  });

  it("does not auto-send an in-memory waiting message that sat offline for hours", async () => {
    let clock = DEC_6;
    const deliver = vi.fn(async () => ({ messageId: "delivered-3" }));
    const store = new OutboxStore({
      storage: memoryStorage([]),
      deliver,
      describeError: () => "err",
      now: () => clock,
      randomId: () => "cm-offline",
    });

    await store.load();
    store.add(TARGET, { text: "Here r the others", replyToMessageId: null, files: [] });
    await flushMicrotasks();
    expect(deliver).not.toHaveBeenCalled();

    clock = DEC_9;
    store.setOnline(new Set([SERVER]));
    await flushMicrotasks();

    expect(deliver).not.toHaveBeenCalled();
    const [msg] = store.snapshot().messages;
    expect(msg?.state).toBe("failed");
    expect(msg?.stopped).toBe(true);
  });

  it("still auto-sends a fresh offline message on reconnect", async () => {
    const clock = DEC_9;
    const deliver = vi.fn(async () => ({ messageId: "delivered-fresh" }));
    const store = new OutboxStore({
      storage: memoryStorage([
        savedMessage({ createdAt: new Date(DEC_9 - 2 * 60_000).toISOString(), state: "waiting" }),
      ]),
      deliver,
      describeError: () => "err",
      now: () => clock,
      randomId: () => "id-fresh",
    });

    await store.load();
    store.setOnline(new Set([SERVER]));
    await flushMicrotasks();

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(store.snapshot().messages[0]?.state).toBe("sent");
  });

  it("still allows explicit manual retry on a stale message", async () => {
    const deliver = vi.fn(async () => ({ messageId: "delivered-manual" }));
    const store = new OutboxStore({
      storage: memoryStorage([savedMessage({ state: "waiting", firstAttemptAt: null })]),
      deliver,
      describeError: () => "err",
      now: () => DEC_9,
      randomId: () => "id-manual",
    });

    store.setOnline(new Set([SERVER]));
    await store.load();
    await flushMicrotasks();
    expect(deliver).not.toHaveBeenCalled();

    store.retry("cm-dec6");
    await flushMicrotasks();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(store.snapshot().messages[0]?.state).toBe("sent");
  });
});

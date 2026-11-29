import type { ConversationMessage, ConversationSnapshot } from "@openbot/contracts/ipc";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeltaBuffer } from "./agent/delta-buffer";
import type { StreamingMessageWrite } from "./openbot-database";

const DELTA_MS = 25;

function streamedReply() {
  const message: ConversationMessage = {
    id: "reply",
    author: "agent",
    text: "",
    status: "streaming",
    createdAt: "2026-11-29T10:00:00.000Z",
  };
  const snapshot: ConversationSnapshot = {
    agentId: "agent",
    threadId: "thread",
    activeTurnId: "turn",
    revision: 1,
    messages: [message],
  };
  const saves: number[] = [];
  const emitted: number[] = [];
  const persist = (input: StreamingMessageWrite) => {
    const saved = input.snapshot.messages.find((candidate) => candidate.id === input.messageId);
    saves.push(saved?.text.length ?? 0);
    return saves.length + 1;
  };
  const buffer = new DeltaBuffer({
    conversation: { ensureSnapshot: () => snapshot },
    database: {
      persistStreamingMessage: persist,
      persistStreamingMessages: (inputs) => inputs.map((input) => ({ revision: persist(input) })),
    },
    hooks: { emit: () => emitted.push(Date.now()) },
  });
  const send = (text: string) => {
    message.text += text;
    buffer.buffer({
      agentId: "agent",
      externalThreadId: "external",
      publicThreadId: "thread",
      turnId: "turn",
      messageId: "reply",
      text,
      createdAt: message.createdAt,
    });
    vi.advanceTimersByTime(DELTA_MS);
  };
  return { buffer, message, saves, emitted, send };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("saves a 3 MB streamed reply a few dozen times, not once per 8 KB", () => {
  const { buffer, message, saves, send } = streamedReply();
  const delta = "x".repeat(2_621);
  for (let index = 0; index < 1_200; index += 1) send(delta);
  buffer.flushTurn("turn");
  const savedBytes = saves.reduce((total, size) => total + size, 0);
  expect(saves.at(-1)).toBe(message.text.length);
  expect(saves.length).toBeLessThan(120);
  expect(savedBytes).toBeLessThan(message.text.length * 20);
});

it("still shows a short reply within about 100 ms of each delta", () => {
  const { buffer, message, saves, emitted, send } = streamedReply();
  const started = Date.now();
  for (let index = 0; index < 40; index += 1) send("word ");
  vi.advanceTimersByTime(100);
  buffer.flushTurn("turn");
  expect(saves.at(-1)).toBe(message.text.length);
  const gaps = emitted.map((at, index) => at - (emitted[index - 1] ?? started));
  expect(Math.max(...gaps)).toBeLessThanOrEqual(150);
});

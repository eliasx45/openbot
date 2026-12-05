import type { AgentEvent, ConversationSnapshot } from "@openbot/contracts/ipc";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import type { OpenBotDatabase, StreamingMessageWrite } from "../openbot-database";
import { perfCount } from "../perf-probe-hooks";
import type { ConversationRuntime } from "./conversation-runtime";

const logger = createOpenBotLogger("delta-buffer");

const STORAGE_FAILURE_CODES = new Set([5, 6, 10, 13, 14]);
const SAVE_INTERVAL_MS = 100;
const SAVE_INTERVAL_PER_MESSAGE_MS = 10;
const LONGEST_SAVE_INTERVAL_MS = 500;
const FLUSH_BYTES = 8 * 1024;
const FLUSH_GROWTH_SHARE = 0.1;
const LARGE_MESSAGE_BYTES = 64 * 1024;
const LONGEST_LARGE_MESSAGE_INTERVAL_MS = 2_000;
const STREAMED_SIZES_LIMIT = 512;

function saveInterval(messagesInLastSave: number, largestMessageBytes: number): number {
  const load = Math.min(
    LONGEST_SAVE_INTERVAL_MS,
    Math.max(SAVE_INTERVAL_MS, messagesInLastSave * SAVE_INTERVAL_PER_MESSAGE_MS),
  );
  return Math.max(load, largeMessageInterval(largestMessageBytes));
}

function largeMessageInterval(messageBytes: number): number {
  if (messageBytes < LARGE_MESSAGE_BYTES) return 0;
  return Math.min(
    LONGEST_LARGE_MESSAGE_INTERVAL_MS,
    Math.round((SAVE_INTERVAL_MS * messageBytes) / LARGE_MESSAGE_BYTES),
  );
}

function flushesNow(pendingBytes: number, messageBytes: number): boolean {
  return pendingBytes >= Math.max(FLUSH_BYTES, messageBytes * FLUSH_GROWTH_SHARE);
}

function isStorageFailure(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ERR_SQLITE_ERROR") return false;
  return "errcode" in error && typeof error.errcode === "number" && STORAGE_FAILURE_CODES.has(error.errcode & 0xff);
}

export interface PendingDeltaInput {
  agentId: string;
  externalThreadId: string;
  publicThreadId: string;
  turnId: string;
  messageId: string;
  text: string;
  createdAt: string;
}

interface BufferedDelta extends PendingDeltaInput {
  bytes: number;
  retrying?: boolean;
}

export interface DeltaBufferHooks {
  emit(event: AgentEvent): void;
}

type DeltaConversation = Pick<ConversationRuntime, "ensureSnapshot">;
type DeltaDatabase = Pick<OpenBotDatabase, "persistStreamingMessage" | "persistStreamingMessages">;

export interface DeltaBufferOptions {
  conversation: DeltaConversation;
  database: DeltaDatabase;
  hooks: DeltaBufferHooks;
}

export class DeltaBuffer {
  readonly #conversation: DeltaConversation;
  readonly #database: DeltaDatabase;
  readonly #hooks: DeltaBufferHooks;
  readonly #pending = new Map<string, BufferedDelta>();
  readonly #streamedBytes = new Map<string, number>();
  #tick: NodeJS.Timeout | null = null;
  #saveFailing = false;
  #messagesInLastSave = 0;
  #lastSaveAt = 0;

  constructor(options: DeltaBufferOptions) {
    this.#conversation = options.conversation;
    this.#database = options.database;
    this.#hooks = options.hooks;
  }

  buffer(delta: PendingDeltaInput): void {
    perfCount("delta.buffered");
    const key = `${delta.externalThreadId}:${delta.turnId}:${delta.messageId}`;
    const bytes = Buffer.byteLength(delta.text, "utf8");
    const messageBytes = this.#grow(key, bytes);
    const existing = this.#pending.get(key);
    if (existing) {
      existing.text += delta.text;
      existing.bytes += bytes;
      if (!existing.retrying && flushesNow(existing.bytes, messageBytes)) this.#flush(key, true);
      return;
    }
    this.#pending.set(key, { ...delta, bytes });
    this.#schedule();
  }

  #grow(key: string, bytes: number): number {
    const total = (this.#streamedBytes.get(key) ?? 0) + bytes;
    this.#streamedBytes.delete(key);
    this.#streamedBytes.set(key, total);
    if (this.#streamedBytes.size > STREAMED_SIZES_LIMIT) {
      const oldest = this.#streamedBytes.keys().next();
      if (!oldest.done) this.#streamedBytes.delete(oldest.value);
    }
    return total;
  }

  #largestPendingMessage(): number {
    let largest = 0;
    for (const key of this.#pending.keys()) largest = Math.max(largest, this.#streamedBytes.get(key) ?? 0);
    return largest;
  }

  #schedule(): void {
    if (this.#tick) return;
    const recentLoad = Date.now() - this.#lastSaveAt <= LONGEST_SAVE_INTERVAL_MS ? this.#messagesInLastSave : 0;
    this.#tick = setTimeout(() => this.#flushWaiting(), saveInterval(recentLoad, this.#largestPendingMessage()));
  }

  flush(key: string): void {
    this.#flush(key, false);
  }

  #flush(key: string, keepOnFailure: boolean): void {
    const pending = this.#pending.get(key);
    if (!pending) return;
    this.#pending.delete(key);
    perfCount("delta.flush");
    perfCount("delta.flushBytes", pending.bytes);
    const snapshot = this.#conversation.ensureSnapshot(pending.agentId, pending.publicThreadId);
    let revision: number;
    try {
      revision = this.#database.persistStreamingMessage(streamingWrite(snapshot, pending));
    } catch (error) {
      if (!isStorageFailure(error)) throw error;
      this.#saveFailed(error);
      if (keepOnFailure) this.#keep(key, pending);
      return;
    }
    this.#saved();
    this.#send(snapshot, pending, revision);
  }

  #flushWaiting(): void {
    this.#tick = null;
    this.#messagesInLastSave = this.#pending.size;
    this.#lastSaveAt = Date.now();
    if (this.#pending.size === 0) return;
    const waiting = [...this.#pending].map(([key, pending]) => ({
      key,
      pending,
      snapshot: this.#conversation.ensureSnapshot(pending.agentId, pending.publicThreadId),
    }));
    this.#pending.clear();
    let results: ReturnType<OpenBotDatabase["persistStreamingMessages"]>;
    try {
      results = this.#database.persistStreamingMessages(
        waiting.map(({ snapshot, pending }) => streamingWrite(snapshot, pending)),
      );
    } catch (error) {
      if (!isStorageFailure(error)) throw error;
      this.#saveFailed(error);
      for (const { key, pending } of waiting) this.#keep(key, pending);
      return;
    }
    let unexpected: { error: unknown } | undefined;
    let failed = false;
    for (const [index, { key, pending, snapshot }] of waiting.entries()) {
      const result = results[index];
      if (!result) continue;
      if ("error" in result) {
        if (!isStorageFailure(result.error)) {
          unexpected ??= result;
          continue;
        }
        if (!failed) this.#saveFailed(result.error);
        failed = true;
        this.#keep(key, pending);
        continue;
      }
      this.#send(snapshot, pending, result.revision);
    }
    if (!failed) this.#saved();
    if (unexpected) throw unexpected.error;
  }

  #keep(key: string, pending: BufferedDelta): void {
    pending.retrying = true;
    this.#pending.set(key, pending);
    this.#schedule();
  }

  #saveFailed(error: unknown): void {
    if (!this.#saveFailing) logger.warn("Unable to save streamed text; a later save stores it", toLogValue(error));
    this.#saveFailing = true;
  }

  #saved(): void {
    if (this.#saveFailing) logger.info("Streamed text is saved again");
    this.#saveFailing = false;
  }

  #send(snapshot: ConversationSnapshot, pending: BufferedDelta, revision: number): void {
    snapshot.revision = revision;
    this.#hooks.emit({
      type: "conversation-delta",
      agentId: pending.agentId,
      threadId: pending.publicThreadId,
      turnId: pending.turnId,
      messageId: pending.messageId,
      delta: pending.text,
      createdAt: snapshot.messages.find((message) => message.id === pending.messageId)?.createdAt ?? pending.createdAt,
      revision,
    });
  }

  flushTurn(turnId: string): void {
    for (const [key, pending] of this.#pending) {
      if (pending.turnId === turnId) this.flush(key);
    }
    for (const key of this.#streamedBytes.keys()) {
      if (!this.#pending.has(key) && key.includes(`:${turnId}:`)) this.#streamedBytes.delete(key);
    }
  }

  dispose(): void {
    if (this.#tick) clearTimeout(this.#tick);
    this.#tick = null;
    this.#pending.clear();
    this.#streamedBytes.clear();
  }
}

function streamingWrite(snapshot: ConversationSnapshot, pending: BufferedDelta): StreamingMessageWrite {
  return {
    snapshot,
    messageId: pending.messageId,
    eventType: "response.delta-flushed",
    detail: {
      turnId: pending.turnId,
      messageId: pending.messageId,
      bytes: Buffer.byteLength(pending.text, "utf8"),
    },
  };
}

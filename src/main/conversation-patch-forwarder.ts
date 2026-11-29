// Fork (perf F5, docs/fork/FEATURES.md "Chat events send only what changed"): a window gets the whole chat
// once, then only the messages that changed. Before, every chat event sent the whole snapshot (up to the
// snapshot limit, often hundreds of KB) to every window, which copied and checked it once per listener.
import {
  type AgentEvent,
  advanceConversationStream,
  type ConversationSnapshot,
  type ConversationStreamState,
  conversationStreamKey,
  type ScopedAgentEvent,
  type ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";

/** Chats whose last state the main process keeps for patches and resyncs. The oldest goes first. */
export const CONVERSATION_STREAM_LIMIT = 128;

export interface ConversationStreamSend {
  readonly key: string;
  /** The payload for one window: a patch when it holds the previous version, else the whole chat. */
  payloadFor(windowId: number): ScopedAgentWireEvent;
  /** Records that the payload for this window went out. */
  sent(windowId: number): void;
}

interface PublishOptions {
  /** A task thread's chat (`agent-task-conversation`). */
  taskId?: string | undefined;
  limit?: number;
}

function wholeEvent(snapshot: ConversationSnapshot, taskId: string | undefined): AgentEvent {
  return taskId === undefined
    ? { type: "conversation", snapshot }
    : { type: "agent-task-conversation", taskId, snapshot };
}

export class ConversationPatchForwarder {
  readonly #streams = new Map<string, ConversationStreamState>();
  readonly #held = new Map<number, Map<string, number>>();

  /** Takes a whole chat event in; returns how to send it to each window. */
  publish(
    serverId: string,
    snapshot: ConversationSnapshot,
    bufferedLive: boolean,
    { taskId, limit = CONVERSATION_STREAM_LIMIT }: PublishOptions = {},
  ): ConversationStreamSend {
    const key = conversationStreamKey(serverId, snapshot.agentId, snapshot.threadId, taskId);
    const previous = this.#streams.get(key);
    const step = advanceConversationStream(previous, snapshot);
    this.#streams.delete(key);
    this.#streams.set(key, step.state);
    this.#trim(limit);
    const { version } = step.state;
    const whole: ScopedAgentEvent = {
      serverId,
      event: wholeEvent(step.state.snapshot, taskId),
      ...(bufferedLive ? { bufferedLive } : {}),
      conversationVersion: version,
    };
    const patch: ScopedAgentWireEvent | null =
      previous && step.patchable
        ? {
            serverId,
            patch: {
              ...(taskId === undefined ? {} : { taskId }),
              agentId: snapshot.agentId,
              threadId: snapshot.threadId,
              activeTurnId: snapshot.activeTurnId,
              revision: snapshot.revision,
              version,
              baseVersion: previous.version,
              messages: step.changed,
              order: step.order,
            },
            ...(bufferedLive ? { bufferedLive } : {}),
          }
        : null;
    return {
      key,
      payloadFor: (windowId) =>
        patch && previous && this.#held.get(windowId)?.get(key) === previous.version ? patch : whole,
      sent: (windowId) => this.#markHeld(windowId, key, version),
    };
  }

  /** Records that a window got the whole chat at `version` (after a resync). */
  markSent(
    windowId: number,
    serverId: string,
    agentId: string,
    threadId: string | null,
    version: number,
    taskId?: string,
  ): void {
    const key = conversationStreamKey(serverId, agentId, threadId, taskId);
    if (this.#streams.get(key)?.version === version) this.#markHeld(windowId, key, version);
  }

  #markHeld(windowId: number, key: string, version: number): void {
    let held = this.#held.get(windowId);
    if (!held) {
      held = new Map();
      this.#held.set(windowId, held);
    }
    held.set(key, version);
  }

  /** The whole chat again for a window that missed a patch, or null when the chat is not kept. */
  resync(
    windowId: number,
    serverId: string,
    agentId: string,
    threadId: string | null,
    taskId?: string,
  ): ScopedAgentEvent | null {
    const key = conversationStreamKey(serverId, agentId, threadId, taskId);
    this.#held.get(windowId)?.delete(key);
    const state = this.#streams.get(key);
    if (!state) return null;
    return { serverId, event: wholeEvent(state.snapshot, taskId), conversationVersion: state.version };
  }

  /** A window that reloads or closes holds nothing any more. */
  forgetWindow(windowId: number): void {
    this.#held.delete(windowId);
  }

  /** Forgets the chats of a server, as when it is removed. */
  forgetServer(serverId: string): void {
    const prefix = `${serverId}\n`;
    for (const key of this.#streams.keys()) if (key.startsWith(prefix)) this.#forget(key);
  }

  get size(): number {
    return this.#streams.size;
  }

  #trim(limit: number): void {
    while (this.#streams.size > limit) {
      const oldest = this.#streams.keys().next();
      if (oldest.done) return;
      this.#forget(oldest.value);
    }
  }

  #forget(key: string): void {
    this.#streams.delete(key);
    for (const held of this.#held.values()) held.delete(key);
  }
}

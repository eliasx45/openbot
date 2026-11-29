// Fork (perf F5, docs/fork/FEATURES.md "Chat events send only what changed"): every agent event reaches the
// page through one bridge listener, and the page hands it to its own listeners.
// - Before, each of the ~20 listeners subscribed to the preload bridge on its own, so the bridge checked
//   and copied each event (a whole chat snapshot, often hundreds of KB) once per listener.
// - The main process now sends a chat patch (only the changed messages) once a window holds the chat;
//   this hub keeps each chat's last state, makes the whole snapshot again, and listeners still get a
//   plain `conversation` event. Unchanged messages keep their objects from event to event.
// - A patch that does not build on the state the hub holds is dropped, and the hub asks the main
//   process for the whole chat again (`agent.resyncConversation`).
import {
  type AgentDesktopApi,
  advanceConversationStream,
  applyConversationPatch,
  type ConversationPatch,
  type ConversationStreamState,
  conversationStreamKey,
  isScopedConversationPatchPayload,
  type ScopedAgentEvent,
  type ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";
import { rendererPerfCount } from "./perf-count";

export type ScopedAgentEventSource = Pick<AgentDesktopApi, "onScopedEvent"> &
  Partial<Pick<AgentDesktopApi, "resyncConversation">>;

type Listener = (scoped: ScopedAgentEvent) => void;

/** Chats the hub keeps the last state of. The main process keeps as many. */
const STREAM_LIMIT = 128;
/** A whole chat without a version (a web client, a preview) gets this one; no patch builds on it. */
const UNVERSIONED = -1;

class AgentEventHub {
  readonly #source: ScopedAgentEventSource;
  readonly #listeners = new Set<Listener>();
  readonly #streams = new Map<string, ConversationStreamState>();
  readonly #resyncing = new Set<string>();
  #unsubscribe: (() => void) | null = null;

  constructor(source: ScopedAgentEventSource) {
    this.#source = source;
  }

  subscribe(listener: Listener): () => void {
    // A listener added twice is called twice, as two bridge subscriptions were.
    const entry: Listener = (scoped) => listener(scoped);
    this.#listeners.add(entry);
    this.#unsubscribe ??= this.#source.onScopedEvent((scoped) => this.receive(scoped));
    return () => {
      if (!this.#listeners.delete(entry) || this.#listeners.size > 0) return;
      const unsubscribe = this.#unsubscribe;
      this.#unsubscribe = null;
      this.#streams.clear();
      this.#resyncing.clear();
      unsubscribe?.();
    };
  }

  receive(scoped: ScopedAgentWireEvent): void {
    if (isScopedConversationPatchPayload(scoped)) {
      this.#receivePatch(scoped.serverId, scoped.patch, scoped.bufferedLive);
      return;
    }
    const { event } = scoped;
    if (event.type !== "conversation" && event.type !== "agent-task-conversation") {
      this.#dispatch(scoped);
      return;
    }
    const taskId = event.type === "agent-task-conversation" ? event.taskId : undefined;
    const { snapshot } = event;
    const key = conversationStreamKey(scoped.serverId, snapshot.agentId, snapshot.threadId, taskId);
    const step = advanceConversationStream(this.#streams.get(key), snapshot, scoped.conversationVersion ?? UNVERSIONED);
    this.#keep(key, step.state);
    this.#resyncing.delete(key);
    this.#dispatch(this.#conversationEvent(scoped.serverId, step.state, scoped.bufferedLive, taskId));
  }

  #receivePatch(serverId: string, patch: ConversationPatch, bufferedLive: boolean | undefined): void {
    const key = conversationStreamKey(serverId, patch.agentId, patch.threadId, patch.taskId);
    const next = applyConversationPatch(this.#streams.get(key), patch);
    if (!next) {
      rendererPerfCount("conversation.patchMissed");
      this.#streams.delete(key);
      this.#resync(key, serverId, patch);
      return;
    }
    rendererPerfCount("conversation.patchApplied");
    rendererPerfCount("conversation.patchMessages", patch.messages.length);
    this.#keep(key, next);
    this.#dispatch(this.#conversationEvent(serverId, next, bufferedLive, patch.taskId));
  }

  #conversationEvent(
    serverId: string,
    state: ConversationStreamState,
    bufferedLive: boolean | undefined,
    taskId: string | undefined,
  ): ScopedAgentEvent {
    // A copy of the list: a listener that changes it does not change what the hub holds.
    const snapshot = { ...state.snapshot, messages: [...state.snapshot.messages] };
    return {
      serverId,
      event:
        taskId === undefined
          ? { type: "conversation", snapshot }
          : { type: "agent-task-conversation", taskId, snapshot },
      ...(bufferedLive === undefined ? {} : { bufferedLive }),
    };
  }

  #keep(key: string, state: ConversationStreamState): void {
    this.#streams.delete(key);
    this.#streams.set(key, state);
    while (this.#streams.size > STREAM_LIMIT) {
      const oldest = this.#streams.keys().next();
      if (oldest.done) break;
      this.#streams.delete(oldest.value);
    }
  }

  #resync(key: string, serverId: string, patch: ConversationPatch): void {
    const resync = this.#source.resyncConversation;
    if (!resync || this.#resyncing.has(key)) return;
    this.#resyncing.add(key);
    const done = () => this.#resyncing.delete(key);
    void resync({
      serverId,
      agentId: patch.agentId,
      threadId: patch.threadId,
      ...(patch.taskId === undefined ? {} : { taskId: patch.taskId }),
    }).then(done, done);
  }

  #dispatch(scoped: ScopedAgentEvent): void {
    for (const listener of [...this.#listeners]) {
      if (!this.#listeners.has(listener)) continue;
      try {
        listener(scoped);
      } catch (error) {
        // One listener's failure does not keep the event from the others.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

const hubs = new WeakMap<ScopedAgentEventSource, AgentEventHub>();

function hubFor(source: ScopedAgentEventSource): AgentEventHub {
  let hub = hubs.get(source);
  if (!hub) {
    hub = new AgentEventHub(source);
    hubs.set(source, hub);
  }
  return hub;
}

/** Listens to the agent events of a desktop API (or a stand-in with the same shape). */
export function onScopedAgentEvent(source: ScopedAgentEventSource, listener: Listener): () => void {
  return hubFor(source).subscribe(listener);
}

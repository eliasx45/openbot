// Fork (perf F5, docs/fork/FEATURES.md "Chat events send only what changed"): the main process sends a
// window the messages of a chat that changed since the last chat event that window got, not the whole
// chat again. This is the main → renderer IPC only. The team protocol (remote servers, the phone, the
// web client) still sends whole snapshots and does not know this shape.

import type { ScopedAgentEvent } from "./ipc-agent-events";
import { isIdentifier } from "./ipc-bounded-values";
import { type ConversationMessage, isConversationMessage } from "./ipc-conversation-messages";
import type { ConversationSnapshot } from "./ipc-conversations";
import { isBoolean, isDynamicRecord, isNumber } from "./runtime-values";

/**
 * The change from `baseVersion` to `version` of one chat stream (server, agent, thread). `order` holds
 * every message id of the new snapshot in its order; `messages` holds only the messages that are new
 * or changed. A window that does not hold `baseVersion` asks for the whole chat again
 * (`agent.resyncConversation`) and drops the patch.
 */
export interface ConversationPatch {
  /** Set for a task thread's chat (`agent-task-conversation`); absent for an agent's own chat. */
  taskId?: string;
  agentId: string;
  threadId: string | null;
  activeTurnId: string | null;
  revision: number;
  version: number;
  baseVersion: number;
  messages: ConversationMessage[];
  order: string[];
}

export interface ScopedConversationPatch {
  serverId: string;
  patch: ConversationPatch;
  bufferedLive?: boolean;
}

/** What the main process sends on `agent:event`: an agent event, or a chat patch. */
export type ScopedAgentWireEvent = ScopedAgentEvent | ScopedConversationPatch;

export function isScopedConversationPatchPayload(value: ScopedAgentWireEvent): value is ScopedConversationPatch {
  return "patch" in value;
}

export interface ConversationResyncInput {
  serverId: string;
  agentId: string;
  threadId: string | null;
  taskId?: string;
}

/** The most message ids a patch names: the snapshot limit plus a long running turn. */
const PATCH_ORDER_LIMIT = 20_000;

function isVersion(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value) && value >= 0;
}

export function isConversationPatch(value: unknown): value is ConversationPatch {
  return (
    isDynamicRecord(value) &&
    (value.taskId === undefined || isIdentifier(value.taskId)) &&
    isIdentifier(value.agentId) &&
    (value.threadId === null || isIdentifier(value.threadId)) &&
    (value.activeTurnId === null || isIdentifier(value.activeTurnId)) &&
    isVersion(value.revision) &&
    isVersion(value.version) &&
    isVersion(value.baseVersion) &&
    value.version > value.baseVersion &&
    Array.isArray(value.order) &&
    value.order.length <= PATCH_ORDER_LIMIT &&
    value.order.every(isIdentifier) &&
    Array.isArray(value.messages) &&
    value.messages.length <= value.order.length &&
    value.messages.every(isConversationMessage)
  );
}

export function isScopedConversationPatch(value: unknown): value is ScopedConversationPatch {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.serverId) &&
    isConversationPatch(value.patch) &&
    (value.bufferedLive === undefined || isBoolean(value.bufferedLive))
  );
}

export function isConversationResyncInput(value: unknown): value is ConversationResyncInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.serverId) &&
    isIdentifier(value.agentId) &&
    (value.threadId === null || isIdentifier(value.threadId)) &&
    (value.taskId === undefined || isIdentifier(value.taskId))
  );
}

export function conversationStreamKey(
  serverId: string,
  agentId: string,
  threadId: string | null,
  taskId?: string,
): string {
  return `${serverId}\n${agentId}\n${threadId ?? ""}\n${taskId ?? ""}`;
}

const messageJson = new WeakMap<ConversationMessage, string>();

function jsonOf(message: ConversationMessage): string {
  let json = messageJson.get(message);
  if (json === undefined) {
    json = JSON.stringify(message);
    messageJson.set(message, json);
  }
  return json;
}

/** Whether two copies of a message hold the same data. Cheap fields first, the full text last. */
export function sameConversationMessage(left: ConversationMessage, right: ConversationMessage): boolean {
  if (left === right) return true;
  if (
    left.id !== right.id ||
    left.status !== right.status ||
    left.text.length !== right.text.length ||
    left.createdAt !== right.createdAt
  )
    return false;
  return jsonOf(left) === jsonOf(right);
}

export interface ConversationStreamState {
  readonly version: number;
  readonly snapshot: ConversationSnapshot;
  readonly byId: ReadonlyMap<string, ConversationMessage>;
}

export interface ConversationStreamStep {
  readonly state: ConversationStreamState;
  /** False when the snapshot names a message id twice; such a step goes out whole. */
  readonly patchable: boolean;
  /** New or changed messages since the previous state, in snapshot order. */
  readonly changed: ConversationMessage[];
  readonly order: string[];
}

/**
 * The next state of a chat stream. A message equal to the one the stream held keeps that object, so
 * the receiving side can tell unchanged messages by identity.
 */
export function advanceConversationStream(
  previous: ConversationStreamState | undefined,
  snapshot: ConversationSnapshot,
  version = (previous?.version ?? 0) + 1,
): ConversationStreamStep {
  const byId = new Map<string, ConversationMessage>();
  const changed: ConversationMessage[] = [];
  const order: string[] = [];
  let patchable = true;
  const messages = snapshot.messages.map((message) => {
    const held = previous?.byId.get(message.id);
    const kept = held && sameConversationMessage(held, message) ? held : message;
    if (kept !== held) changed.push(kept);
    if (byId.has(kept.id)) patchable = false;
    byId.set(kept.id, kept);
    order.push(kept.id);
    return kept;
  });
  return {
    state: { version, snapshot: { ...snapshot, messages }, byId },
    patchable,
    changed,
    order,
  };
}

/** The snapshot a patch makes from the state that holds its base, or null when it does not apply. */
export function applyConversationPatch(
  state: ConversationStreamState | undefined,
  patch: ConversationPatch,
): ConversationStreamState | null {
  if (!state || state.version !== patch.baseVersion) return null;
  if (state.snapshot.agentId !== patch.agentId || state.snapshot.threadId !== patch.threadId) return null;
  const changed = new Map(patch.messages.map((message) => [message.id, message]));
  const byId = new Map<string, ConversationMessage>();
  const messages: ConversationMessage[] = [];
  for (const id of patch.order) {
    const message = changed.get(id) ?? state.byId.get(id);
    if (!message) return null;
    byId.set(id, message);
    messages.push(message);
  }
  return {
    version: patch.version,
    byId,
    snapshot: {
      agentId: patch.agentId,
      threadId: patch.threadId,
      activeTurnId: patch.activeTurnId,
      revision: patch.revision,
      messages,
    },
  };
}

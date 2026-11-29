import {
  type AgentApproval,
  type AgentApprovalPermissions,
  type AgentEvent,
  type AgentSyncChangedEvent,
  isAgentEvent,
  isConversationPatch,
  type ScopedAgentEvent,
  type ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";
import { decodeRecord, nullableString, requiredString } from "@openbot/contracts/ipc-decoding";
import { isBoolean, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";

const APPROVAL_KINDS = ["command", "file-change", "permissions"] as const;

export function decodeScopedAgentEvent(value: unknown): ScopedAgentWireEvent {
  const scoped = decodeRecord(value, "agent event");
  const serverId = requiredString(scoped, "serverId");
  const { bufferedLive, conversationVersion } = scoped;
  if (bufferedLive !== undefined && !isBoolean(bufferedLive)) throw new Error("Invalid agent event.");
  const live = bufferedLive === undefined ? {} : { bufferedLive };
  // Fork (perf F5): a chat patch from the main process (ipc-conversation-patch.ts).
  if (scoped.patch !== undefined) {
    if (!isConversationPatch(scoped.patch)) throw new Error("Invalid chat patch.");
    return { serverId, patch: scoped.patch, ...live };
  }
  const event = agentEvent(scoped.event);
  if (conversationVersion === undefined) return { serverId, event, ...live };
  if (!isNumber(conversationVersion) || !Number.isSafeInteger(conversationVersion) || conversationVersion < 0)
    throw new Error("Invalid agent event.");
  const decoded: ScopedAgentEvent = { serverId, event, ...live, conversationVersion };
  return decoded;
}

export function decodeAgentSyncChangedEvent(value: unknown): AgentSyncChangedEvent {
  const change = decodeRecord(value, "sync change");
  return { serverId: requiredString(change, "serverId"), name: requiredString(change, "name") };
}

function agentEvent(value: unknown): AgentEvent {
  const event = decodeRecord(value, "agent event");
  if (event.type === "approval") return { type: "approval", approval: approval(event.approval) };
  if (!isAgentEvent(event)) throw new Error("Invalid agent event.");
  return event;
}

function approval(value: unknown): AgentApproval {
  const approval = decodeRecord(value, "agent approval");
  const { requestId, kind, permissions } = approval;
  if (!isString(requestId) && !isNumber(requestId)) throw new Error("Invalid requestId.");
  if (!isOneOf(APPROVAL_KINDS, kind)) throw new Error("Invalid kind.");
  return {
    requestId,
    agentId: requiredString(approval, "agentId"),
    threadId: requiredString(approval, "threadId"),
    turnId: requiredString(approval, "turnId"),
    kind,
    command: nullableString(approval, "command"),
    cwd: nullableString(approval, "cwd"),
    reason: nullableString(approval, "reason"),
    grantRoot: nullableString(approval, "grantRoot"),
    permissions: permissions === null ? null : approvalPermissions(permissions),
  };
}

function approvalPermissions(value: unknown): AgentApprovalPermissions {
  const permissions = decodeRecord(value, "approval permissions");
  const fileSystem = decodeRecord(permissions.fileSystem, "approval file system permissions");
  if (!isBoolean(permissions.network)) throw new Error("Invalid network.");
  return {
    fileSystem: { read: pathList(fileSystem.read), write: pathList(fileSystem.write) },
    network: permissions.network,
  };
}

function pathList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isString)) throw new Error("Invalid approval path list.");
  return value;
}

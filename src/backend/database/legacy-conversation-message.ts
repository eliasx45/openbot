import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { isConversationMessage, isConversationTurnTrace } from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { shortMessageId, withShortItemId } from "../short-message-id";

const logger = createOpenBotLogger("stored-messages");
const reported = new Set<string>();
const MESSAGE_STATUSES = ["streaming", "completed", "failed", "interrupted"] as const;
const NEEDED_FIELDS = { id: null, author: null, text: null, createdAt: null };

const LEGACY_MESSAGE_KEYS: Readonly<Record<string, string>> = {
  botId: "agentId",
  recipientBotId: "recipientAgentId",
  recipientBotIds: "recipientAgentIds",
  senderBotId: "senderAgentId",
};

export function currentConversationMessage(value: unknown): ConversationMessage | null {
  if (isDynamicRecord(value) && value.senderBotId === undefined && isConversationMessage(value)) return value;
  const current = withoutInvalidTrace(withRoutineNameInLimit(withoutEmptyReplyIds(toCurrentKeys(value))));
  return isConversationMessage(current) ? current : null;
}

export function readableConversationMessage(value: unknown, rowStatus?: unknown): ConversationMessage | null {
  const current = currentConversationMessage(isDynamicRecord(value) ? withShortItemId(value) : value);
  if (current) return current;
  const stored = withRoutineNameInLimit(withoutEmptyReplyIds(toCurrentKeys(value)));
  if (!isDynamicRecord(stored)) return null;
  const { replyToMessageId: replyId } = stored;
  const fields = {
    ...NEEDED_FIELDS,
    ...withShortItemId(stored),
    ...(isString(replyId) ? { replyToMessageId: shortMessageId(replyId) } : {}),
    status: [stored.status, rowStatus].find((status) => isOneOf(MESSAGE_STATUSES, status)) ?? "completed",
  };
  let message: ConversationMessage = { id: "-", author: "system", text: "", createdAt: "", status: "completed" };
  const failedFields: string[] = [];
  for (const [key, field] of Object.entries(fields)) {
    const next = { ...message, [key]: field };
    if (isConversationMessage(next)) message = next;
    else failedFields.push(key);
  }
  const hidden = failedFields.some((key) => key in NEEDED_FIELDS);
  reportFailedFields({ messageId: message.id, hidden, failedFields });
  return hidden ? null : message;
}

export function storedConversationMessage(value: unknown): ConversationMessage | null {
  if (!isDynamicRecord(value) || !isString(value.id)) return null;
  const message = readableConversationMessage(value);
  return message && { ...message, id: value.id };
}

function reportFailedFields(details: { messageId: string; hidden: boolean; failedFields: string[] }): void {
  const key = JSON.stringify(details);
  if (details.failedFields.length === 0 || reported.has(key) || reported.size >= 1_000) return;
  reported.add(key);
  logger.warn("A stored message has fields that OpenBot cannot read.", details);
}

function withoutInvalidTrace(value: JsonValue): JsonValue {
  if (!isDynamicRecord(value) || value.trace === undefined || isConversationTurnTrace(value.trace)) return value;
  const { trace: _dropped, ...message } = value;
  return message;
}

function withoutEmptyReplyIds(value: JsonValue): JsonValue {
  if (!isDynamicRecord(value)) return value;
  const { exchange } = value;
  return {
    ...value,
    ...(value.replyToMessageId === "" ? { replyToMessageId: null } : {}),
    ...(isDynamicRecord(exchange) && exchange.replyToMessageId === ""
      ? { exchange: { ...exchange, replyToMessageId: null } }
      : {}),
  };
}

function withRoutineNameInLimit(value: JsonValue): JsonValue {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.routine) || !isString(value.routine.name)) return value;
  return { ...value, routine: { ...value.routine, name: routineNameInLimit(value.routine.name) } };
}

export function routineNameInLimit(name: string): string {
  if (name.length <= INPUT_LIMITS.routineName) return name;
  const start = name.slice(0, INPUT_LIMITS.routineName);
  const last = start.charCodeAt(start.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? start.slice(0, -1) : start;
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function toCurrentKeys(value: unknown): JsonValue {
  if (Array.isArray(value)) return value.map(toCurrentKeys);
  if (isDynamicRecord(value)) {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      const current = LEGACY_MESSAGE_KEYS[key] ?? key;
      if (current !== key && value[current] !== undefined) continue;
      result[current] = key === "kind" && entry === "bot" ? "agent" : toCurrentKeys(entry);
    }
    return result;
  }
  return isString(value) || isNumber(value) || isBoolean(value) ? value : null;
}

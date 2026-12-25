import { parseJsonValue } from "../json-value";
import { isDynamicRecord, isString, isValueArray } from "../runtime-values";
import type { TeamProtocolV7BaseJsonObject, TeamProtocolV7BaseJsonValue } from "./v7-base";

const FIELD_LIMIT_UTF16 = 1_000_000;

export function withBoundedConversationField(
  projected: TeamProtocolV7BaseJsonValue,
  source: unknown,
  field: "uiBlock" | "subagents" | "memoryChanges" | "videoGeneration",
  encode: (input: unknown) => string | undefined,
): TeamProtocolV7BaseJsonValue {
  if (!isDynamicRecord(projected) || !isDynamicRecord(source)) return projected;

  const selected = new Map<string, TeamProtocolV7BaseJsonValue>();
  let remaining = FIELD_LIMIT_UTF16;
  let hasCandidate = false;
  function consider(entry: unknown): void {
    if (!isDynamicRecord(entry)) return;
    const value = entry[field];
    if (value === undefined) return;
    const encoded = encode(value);
    if (encoded === undefined) return;
    if (!isString(entry.id)) return;
    hasCandidate = true;
    if (selected.has(entry.id) || encoded.length > remaining) return;
    selected.set(entry.id, parseJsonValue(encoded));
    remaining -= encoded.length;
  }

  const { messages, references } = source;
  if (isValueArray(messages)) {
    for (let index = messages.length - 1; index >= 0; index--) consider(messages[index]);
  }
  if (isDynamicRecord(references)) {
    for (const reference of Object.values(references)) consider(reference);
  }
  if (!hasCandidate) return projected;

  function attach(message: TeamProtocolV7BaseJsonValue): TeamProtocolV7BaseJsonValue {
    if (!isDynamicRecord(message) || !isString(message.id)) return message;
    const value = selected.get(message.id);
    return value === undefined ? message : { ...message, [field]: value };
  }
  const output: TeamProtocolV7BaseJsonObject = { ...projected };
  if (Array.isArray(projected.messages)) output.messages = projected.messages.map(attach);
  if (isDynamicRecord(projected.references)) {
    const entries = Object.entries(projected.references);
    output.references = Object.fromEntries(entries.map(([key, reference]) => [key, attach(reference)]));
  }
  return output;
}

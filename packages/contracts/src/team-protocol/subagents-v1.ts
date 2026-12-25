import { clampConversationSubagents, isConversationSubagents } from "../ipc-conversation-subagents";
import { withBoundedConversationField } from "./conversation-field-budget";
import type { TeamProtocolV7BaseJsonValue } from "./v7-base";

export const TEAM_SUBAGENTS_CAPABILITY = "subagents-v1";

function encodeV1Subagents(input: unknown): string {
  if (!isConversationSubagents(input)) throw new Error("Invalid conversation subagents.");
  return JSON.stringify(clampConversationSubagents(input) ?? []);
}

export function withConversationSubagents(
  projected: TeamProtocolV7BaseJsonValue,
  source: unknown,
): TeamProtocolV7BaseJsonValue {
  return withBoundedConversationField(projected, source, "subagents", encodeV1Subagents);
}

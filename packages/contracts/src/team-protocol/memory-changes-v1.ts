import { isConversationMemoryChanges } from "../ipc-conversation-memory-changes";
import { withBoundedConversationField } from "./conversation-field-budget";
import type { TeamProtocolV7BaseJsonValue } from "./v7-base";

export const TEAM_MEMORY_CHANGES_CAPABILITY = "memory-changes-v1";

function encodeV1Changes(input: unknown): string {
  if (!isConversationMemoryChanges(input)) throw new Error("Invalid conversation memory changes.");
  return JSON.stringify(
    input.map((change) => ({
      memoryId: change.memoryId,
      action: change.action,
      text: change.text,
      ...(change.previousText === undefined ? {} : { previousText: change.previousText }),
    })),
  );
}

export function withConversationMemoryChanges(
  projected: TeamProtocolV7BaseJsonValue,
  source: unknown,
): TeamProtocolV7BaseJsonValue {
  return withBoundedConversationField(projected, source, "memoryChanges", encodeV1Changes);
}

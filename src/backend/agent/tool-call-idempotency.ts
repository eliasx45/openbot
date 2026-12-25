import { createHash } from "node:crypto";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";

export function toolCallIdempotencyKey({
  threadId,
  turnId,
  callId,
}: {
  threadId: string;
  turnId: string;
  callId: string;
}): string {
  const size = threadId.length + turnId.length + callId.length + 2;
  if (size <= INPUT_LIMITS.identifier) return [threadId, turnId, callId].join(":");
  const source = JSON.stringify([threadId, callId]);
  const fingerprint = createHash("sha256").update(source, "utf8").digest("hex");
  return [fingerprint, turnId, "tool-call"].join(":");
}

export function messageSendIdempotencyKey(
  params: { threadId: string; turnId: string; tool: string },
  senderAgentId: string,
  content: unknown,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([params.threadId, params.turnId, params.tool, senderAgentId, content]))
    .digest("hex");
  return `${digest}:${params.turnId}:message-send`;
}

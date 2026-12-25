import type { DatabaseSync } from "node:sqlite";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { SHORT_MESSAGE_ID, shortMessageId } from "../short-message-id";
import { databaseRows, requiredStringColumn } from "./database-rows";
import { cachedStatement } from "./statement-cache";

const LONG_IDS_SQL = ["projection_thread_messages", "projection_deleted_thread_messages"]
  .map((table) => `SELECT message_id FROM ${table} WHERE thread_id = $thread AND length(message_id) > $limit`)
  .join(" UNION ");

export function storedMessageIds(db: DatabaseSync, threadId: string, ids: readonly string[]): string[] {
  if (!ids.some((id) => SHORT_MESSAGE_ID.test(id))) return [...ids];
  const rows = cachedStatement(db, LONG_IDS_SQL).all({ thread: threadId, limit: INPUT_LIMITS.identifier });
  const longIds = databaseRows(rows).map((row) => requiredStringColumn(row, "message_id"));
  const stored = new Map(longIds.map((id) => [shortMessageId(id), id]));
  return ids.map((id) => stored.get(id) ?? id);
}

export function storedMessageId(db: DatabaseSync, threadId: string, id: string): string {
  return storedMessageIds(db, threadId, [id])[0] ?? id;
}

export function withStoredIds<T extends { id: string }>(db: DatabaseSync, threadId: string, messages: readonly T[]) {
  const ids = messages.map((message) => message.id);
  const stored = storedMessageIds(db, threadId, ids);
  return messages.map((message, index): T => {
    const id = stored[index] ?? message.id;
    return id === message.id ? message : { ...message, id };
  });
}

import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  openPushNotification,
  type PushNotificationContent,
  type PushNotificationKeys,
} from "@openbot/team-client/push-notification-seal";

const PUSH_INBOX_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

export interface PushInboxRecord extends Pick<PushNotificationContent, "serverId"> {
  receivedAt: number;
  id: string;
  sealed: string;
}

export interface PushNotificationPreview extends Pick<PushNotificationContent, "serverId" | "agentId" | "threadId"> {
  messageId: string;
  createdAt: string;
  text: string;
  truncated?: boolean;
}

function present(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function parsePushInboxRecord(raw: string): PushInboxRecord | null {
  try {
    const data = JSON.parse(raw);
    if (!isDynamicRecord(data) || data.version !== 1) return null;
    const { receivedAt, id, sealed, serverId } = data;
    if (typeof receivedAt !== "number" || !Number.isFinite(receivedAt)) return null;
    return present(id) && present(sealed) && present(serverId) ? { receivedAt, id, sealed, serverId } : null;
  } catch {
    return null;
  }
}

function replyPreview(record: PushInboxRecord, keys: PushNotificationKeys): PushNotificationPreview | null {
  const content = openPushNotification(record.sealed, record.serverId, keys);
  if (content?.kind !== "reply") return null;
  const { serverId, agentId, threadId, messageId, previewText: text, createdAt, previewTruncated } = content;
  if (!messageId || !text) return null;
  const time = createdAt ?? new Date(record.receivedAt).toISOString();
  const reply: PushNotificationPreview = { serverId, agentId, threadId, messageId, text, createdAt: time };
  if (previewTruncated) reply.truncated = true;
  return reply;
}

export function openPushInboxEntries(
  records: readonly PushInboxRecord[],
  keysForServer: (id: string) => PushNotificationKeys | null,
  now = Date.now(),
): PushNotificationPreview[] {
  const replies = new Map<string, PushNotificationPreview>();
  const recent = records.filter(({ receivedAt }) => receivedAt >= now - PUSH_INBOX_MAX_AGE_MS);
  recent.sort((left, right) => left.receivedAt - right.receivedAt);
  for (const entry of recent) {
    const keys = keysForServer(entry.serverId);
    const reply = keys && replyPreview(entry, keys);
    if (!reply) continue;
    const identity = JSON.stringify([reply.serverId, reply.agentId, reply.messageId]);
    if (!replies.has(identity)) replies.set(identity, reply);
  }
  return Array.from(replies.values());
}

import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { LIVE_ACTIVITY_SECRET_BYTES, openLiveActivity, sealLiveActivity } from "./live-activity-seal";

export interface PushNotificationKeys {
  seal: Uint8Array;
  tag: Uint8Array;
}

export type PushNotificationKind =
  | "reply"
  | "failed"
  | "input"
  | "approval"
  | "browser"
  | "sign-in"
  | "workflow"
  | "follow-up";

const notificationKinds = {
  reply: true,
  failed: true,
  input: true,
  approval: true,
  browser: true,
  "sign-in": true,
  workflow: true,
  "follow-up": true,
} satisfies Record<PushNotificationKind, boolean>;

function knownKind(kind: unknown): kind is PushNotificationKind {
  return typeof kind === "string" && Object.hasOwn(notificationKinds, kind);
}

type PreviewFields = Partial<Record<"messageId" | "createdAt" | "previewText", string>>;

export interface PushNotificationContent extends PreviewFields {
  serverId: string;
  agentId: string;
  threadId: string | null;
  kind: PushNotificationKind;
  title: string;
  body: string;
  previewTruncated?: boolean;
}

export function pushNotificationKeys(secret: Uint8Array): PushNotificationKeys {
  if (secret.length !== LIVE_ACTIVITY_SECRET_BYTES) throw new Error("The notification secret has a wrong size.");
  const derive = (label: string) => hmac(sha256, secret, utf8ToBytes(`openbot push notification ${label}`));
  return { seal: derive("seal"), tag: derive("tag") };
}

export function sealPushNotification(
  content: PushNotificationContent,
  keys: PushNotificationKeys,
  nonce: Uint8Array,
): string {
  return sealLiveActivity(JSON.stringify(content), keys, nonce);
}

function readNotification(value: unknown, serverId: string): PushNotificationContent | null {
  if (!isDynamicRecord(value) || value.serverId !== serverId) return null;
  const { agentId, title, body, kind, threadId = null } = value;
  if (!knownKind(kind) || (threadId !== null && typeof threadId !== "string")) return null;
  if (typeof agentId !== "string" || typeof title !== "string" || typeof body !== "string") return null;

  const result: PushNotificationContent = { serverId, agentId, threadId, kind, title, body };
  for (const field of ["messageId", "createdAt", "previewText"] as const) {
    const text = value[field];
    if (typeof text === "string" && text.length > 0) result[field] = text;
  }
  if (value.previewTruncated === true) result.previewTruncated = true;
  return result;
}

export function openPushNotification(
  sealed: string,
  expectedServerId: string,
  keys: PushNotificationKeys,
): PushNotificationContent | null {
  const json = openLiveActivity(sealed, keys);
  if (json === null) return null;
  try {
    return readNotification(JSON.parse(json), expectedServerId);
  } catch {
    return null;
  }
}

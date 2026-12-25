import { pushNotificationKeys } from "@openbot/team-client/push-notification-seal";
import { File } from "expo-file-system";
import { liveActivityHostKeys } from "@/features/live-activity/model/live-activity-keys";
import { appGroupDirectory } from "@/shared/lib/app-group";
import {
  openPushInboxEntries,
  type PushInboxRecord,
  type PushNotificationPreview,
  parsePushInboxRecord,
} from "./push-notification-inbox-model";

function inboxDirectory() {
  return appGroupDirectory("push-notification-inbox");
}

function consumeInbox(remove: (entry: PushInboxRecord | null) => boolean, discardUnreadable = false): void {
  const inbox = inboxDirectory();
  if (!inbox?.exists) return;
  for (const file of inbox.list()) {
    if (!(file instanceof File && file.name.endsWith(".json"))) continue;
    let discard = discardUnreadable;
    try {
      discard = remove(parsePushInboxRecord(file.textSync()));
    } catch {}
    if (discard) {
      try {
        file.delete();
      } catch {}
    }
  }
}

export function drainPushNotificationInbox(secret: Uint8Array): PushNotificationPreview[] {
  const pending: PushInboxRecord[] = [];
  consumeInbox((entry) => {
    if (entry) pending.push(entry);
    return true;
  }, true);
  return openPushInboxEntries(pending, (id) => {
    const host = liveActivityHostKeys(secret, id);
    return pushNotificationKeys(host.secret);
  });
}

export function clearPushNotificationInbox(): void {
  try {
    const inbox = inboxDirectory();
    if (inbox?.exists) inbox.delete();
  } catch {}
}

export function removePushNotificationInboxForServer(serverId: string): void {
  consumeInbox((entry) => entry?.serverId === serverId);
}

export function retainPushNotificationInboxServers(ids: readonly string[]): void {
  const active = new Set(ids);
  consumeInbox((entry) => entry === null || !active.has(entry.serverId));
}

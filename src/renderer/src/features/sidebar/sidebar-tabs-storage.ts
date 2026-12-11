import { SIDEBAR_UNREAD_TAB_ID, SIDEBAR_WORKING_TAB_ID } from "@openbot/ui/features/sidebar/sidebar-tabs";
import { z } from "zod";

export type SidebarTabsByServer = Record<string, string[]>;

const LEGACY_SIDEBAR_TABS_STORAGE_KEY = "openbot:sidebar-tabs:v1";
const SIDEBAR_TABS_STORAGE_KEY = "openbot:sidebar-tabs:v2";

type SidebarTabsStorage = Pick<Storage, "getItem" | "setItem">;

const tabsSchema = z.record(z.string(), z.array(z.string().trim().min(1).nullable().catch(null)).catch([]));

function parseSidebarTabs(raw: string | null): SidebarTabsByServer {
  try {
    const parsed = tabsSchema.safeParse(JSON.parse(raw ?? "{}"));
    if (!parsed.success) return {};
    return Object.fromEntries(
      Object.entries(parsed.data).flatMap(([serverId, values]) =>
        serverId.trim() ? [[serverId, [...new Set(values.flatMap((value) => (value ? [value] : [])))]]] : [],
      ),
    );
  } catch {
    return {};
  }
}

function addWorkingTab(tabIds: readonly string[]): string[] {
  if (tabIds.includes(SIDEBAR_WORKING_TAB_ID)) return [...tabIds];
  const unreadIndex = tabIds.indexOf(SIDEBAR_UNREAD_TAB_ID);
  if (unreadIndex < 0) return [SIDEBAR_WORKING_TAB_ID, ...tabIds];
  return [...tabIds.slice(0, unreadIndex + 1), SIDEBAR_WORKING_TAB_ID, ...tabIds.slice(unreadIndex + 1)];
}

export function readSidebarTabs(storage: SidebarTabsStorage = window.localStorage): SidebarTabsByServer {
  const current = storage.getItem(SIDEBAR_TABS_STORAGE_KEY);
  if (current !== null) return parseSidebarTabs(current);
  const legacy = storage.getItem(LEGACY_SIDEBAR_TABS_STORAGE_KEY);
  if (legacy === null) return {};
  const migrated = Object.fromEntries(
    Object.entries(parseSidebarTabs(legacy)).map(([serverId, tabIds]) => [serverId, addWorkingTab(tabIds)]),
  );
  writeSidebarTabs(migrated, storage);
  return migrated;
}

export function writeSidebarTabs(
  tabsByServer: SidebarTabsByServer,
  storage: SidebarTabsStorage = window.localStorage,
): void {
  try {
    storage.setItem(SIDEBAR_TABS_STORAGE_KEY, JSON.stringify(tabsByServer));
  } catch {}
}

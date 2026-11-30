// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync in the browser preview and Storybook,
// with sample calendars. Nothing leaves the page.
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import type { PlannerSyncSourceStatus, PlannerSyncStatus } from "@openbot/contracts/planner-sync";

const calendar = (id: string, title: string, color: string, account: string, writable = true, isDefault = false) => ({
  id,
  title,
  color,
  sourceColor: color,
  account,
  writable,
  enabled: true,
  ...(isDefault ? { isDefault: true } : {}),
});

export function samplePlannerSyncStatus(): PlannerSyncStatus {
  const base = { syncing: false, imported: 0, exported: 0, direction: "one-way" as const, enabled: false };
  return {
    sources: [
      {
        ...base,
        source: "apple-calendar",
        kind: "apple-calendar",
        label: "Apple Calendar",
        enabled: true,
        direction: "two-way",
        permission: "fullAccess",
        lastSyncAt: "2026-11-29T09:12:00.000Z",
        imported: 214,
        exported: 12,
        calendars: [
          calendar("home", "Home", "#1badf8", "iCloud", true, true),
          calendar("work", "Work", "#ff2968", "iCloud"),
          calendar("family", "Family", "#63da38", "iCloud"),
          calendar("exchange", "Calendar", "#cc73e1", "Exchange"),
          { ...calendar("holidays", "Holidays in Sweden", "#ff9500", "Other", false), enabled: false },
          calendar("birthdays", "Birthdays", "#a2845e", "Other", false),
        ],
      },
      {
        ...base,
        source: "apple-reminders",
        kind: "apple-reminders",
        label: "Apple Reminders",
        enabled: true,
        permission: "fullAccess",
        folders: true,
        lastSyncAt: "2026-11-29T09:12:00.000Z",
        imported: 37,
        calendars: [
          calendar("todo", "Reminders", "#1badf8", "iCloud", true, true),
          calendar("shop", "Shopping", "#ffcc00", "iCloud"),
          calendar("film", "Filmcraft", "#ff2968", "iCloud"),
        ],
      },
      {
        ...base,
        source: "google:work-account",
        kind: "google",
        label: "elias@studio.example",
        permission: "fullAccess",
        dueTasks: true,
        calendars: [
          calendar("primary", "elias@studio.example", "#0b8043", "elias@studio.example", true, true),
          calendar("team", "Team", "#8e24aa", "elias@studio.example", false),
        ],
      },
    ],
    google: { available: true },
  };
}

export function mockPlannerSync(
  initial: PlannerSyncStatus = samplePlannerSyncStatus(),
): OpenBotDesktopApi["plannerSync"] {
  let status = structuredClone(initial);
  const find = (source: string): PlannerSyncSourceStatus => {
    const found = status.sources.find((entry) => entry.source === source);
    if (!found) throw new Error("Unknown sync source.");
    return found;
  };
  return {
    status: async () => structuredClone(status),
    configure: async (input) => {
      const source = find(input.source);
      if (input.enabled !== undefined) source.enabled = input.enabled;
      if (input.direction !== undefined) source.direction = input.direction;
      if (input.folders !== undefined) source.folders = input.folders;
      if (input.dueTasks !== undefined) source.dueTasks = input.dueTasks;
      if (input.targetCalendarId !== undefined) {
        if (input.targetCalendarId === null) delete source.targetCalendarId;
        else source.targetCalendarId = input.targetCalendarId;
      }
      for (const entry of source.calendars) {
        const shown = input.calendars?.[entry.id];
        if (shown !== undefined) entry.enabled = shown;
        const color = input.colors?.[entry.id];
        if (color !== undefined) entry.color = color ?? entry.sourceColor;
      }
      if (!source.enabled) source.imported = 0;
      return structuredClone(status);
    },
    syncNow: async (input) => {
      const now = new Date().toISOString();
      const ran = status.sources.filter((entry) => entry.enabled && (!input.source || entry.source === input.source));
      for (const entry of ran) entry.lastSyncAt = now;
      return ran.map((entry) => ({ source: entry.source, ok: true, created: 0, updated: 0, removed: 0, exported: 0 }));
    },
    requestAccess: async (input) => {
      const source = find(input.kind);
      source.permission = "fullAccess";
      return "fullAccess";
    },
    connectGoogle: async () => ({ url: null, error: "The preview cannot connect a Google account." }),
    removeSource: async (input) => {
      status = { ...status, sources: status.sources.filter((entry) => entry.source !== input.source) };
      return structuredClone(status);
    },
  };
}

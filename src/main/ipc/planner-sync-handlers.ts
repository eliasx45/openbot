// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync. This computer only; every call is the
// user's (the access request may show the macOS prompt, so it comes only from the user's click).

import {
  isPlannerSyncColor,
  isPlannerSyncSource,
  PLANNER_SYNC_DIRECTIONS,
  type PlannerSyncAccessInput,
  type PlannerSyncConfigInput,
  type PlannerSyncNowInput,
} from "@openbot/contracts/planner-sync";
import { z } from "zod";
import type { PlannerSync } from "../../backend/planner/sync/planner-sync";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

const source = z.string().min(1).max(128).refine(isPlannerSyncSource);
const calendarId = z.string().min(1).max(512);
const configure = z.strictObject({
  source,
  enabled: z.boolean().optional(),
  direction: z.enum(PLANNER_SYNC_DIRECTIONS).optional(),
  calendars: z.record(calendarId, z.boolean()).optional(),
  colors: z.record(calendarId, z.string().refine(isPlannerSyncColor).nullable()).optional(),
  targetCalendarId: calendarId.nullable().optional(),
  folders: z.boolean().optional(),
  dueTasks: z.boolean().optional(),
});
const syncNow = z.strictObject({ source: source.optional() });
const access = z.strictObject({ kind: z.enum(["apple-calendar", "apple-reminders"]) });
const remove = z.strictObject({ source });

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new Error(`Invalid calendar sync ${label} request.`);
    return parsed.data;
  };
}

export function plannerSyncIpcHandlers(dependencies: {
  sync: () => PlannerSync | null;
  openExternal: (url: string) => Promise<void>;
}): Pick<IpcGroupHandlers, "plannerSync"> {
  const sync = () => {
    const current = dependencies.sync();
    if (!current) throw new Error("Calendar sync is not ready.");
    return current;
  };
  return {
    plannerSync: {
      status: handler(() => sync().status()),
      configure: payloadHandler(decoder<PlannerSyncConfigInput>(configure, "settings"), (input) =>
        sync().configure(input, { wait: false }),
      ),
      syncNow: payloadHandler(decoder<PlannerSyncNowInput>(syncNow, "run"), (input) => sync().syncNow(input.source)),
      requestAccess: payloadHandler(decoder<PlannerSyncAccessInput>(access, "access"), (input) =>
        sync().requestAccess(input),
      ),
      connectGoogle: handler(async () => {
        const result = await sync().connectGoogle();
        if (result.url) await dependencies.openExternal(result.url);
        return result;
      }),
      removeSource: payloadHandler(decoder(remove, "remove"), (input) => sync().removeSource(input.source)),
    },
  };
}

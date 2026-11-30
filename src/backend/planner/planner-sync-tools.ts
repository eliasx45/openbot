/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync", WP-SYNC): the agent tools of the calendar sync, deferred
 * (found with `tool_search`).
 * - `plan_sync_now`: runs Apple Calendar, Apple Reminders and Google (or one of them) now; free, it only does
 *   what the user's settings already say.
 * - `plan_sync_status`: the sources, their direction, calendars and last result; free.
 * - `plan_add_meet_link`: asks Google for a Meet room on an OpenBot event (an event change, so it waits for
 *   approval like `plan_update_event` unless the agent owns the event).
 * The sync settings themselves (on/off, direction, calendars, macOS access, Google accounts) are the user's:
 * turning a source on can show a macOS prompt, two-way writes to the user's real calendars, and turning one off
 * removes local copies. An agent asks the user to change them in Settings › Sync.
 */

import type { PlannerActor, PlannerLink } from "@openbot/contracts/planner";
import {
  GOOGLE_MEET_REQUEST_URL,
  isPlannerSyncSource,
  type PlannerSyncRunResult,
  type PlannerSyncStatus,
} from "@openbot/contracts/planner-sync";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerSync } from "./sync/planner-sync";

const source = z
  .string()
  .min(1)
  .max(128)
  .refine(
    isPlannerSyncSource,
    'Use "apple-calendar", "apple-reminders" or "google:<account id>" from plan_sync_status.',
  );
const syncNowSchema = z.strictObject({ source: source.optional().describe("default: all that are on") });
const statusSchema = z.strictObject({});
const meetSchema = z.strictObject({
  eventId: plannerId,
  reason: z.string().trim().min(1).max(1_000).optional().describe("why, for the approver"),
});

export const PLANNER_SYNC_TOOL_DEFINITIONS = [
  {
    name: "plan_sync_now",
    description: "Sync the planner with Apple Calendar, Reminders and Google Calendar now, per the user's settings.",
    shape: syncNowSchema.shape,
  },
  {
    name: "plan_sync_status",
    description: "Calendar sync sources: on or off, direction, calendars, last sync, errors.",
    shape: statusSchema.shape,
  },
  {
    name: "plan_add_meet_link",
    description:
      "Add a Google Meet room to an OpenBot event (made at the next two-way Google sync). Waits for approval unless you own the event.",
    shape: meetSchema.shape,
  },
] as const;

export const PLANNER_SYNC_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_SYNC_TOOL_DEFINITIONS.map((tool) => tool.name),
);

export interface PlannerSyncToolContext {
  planner: PlannerStore | null;
  sync: PlannerSync | null;
  agentId: string;
  threadId: string | null;
  turnId: string;
  redact: (text: string) => string;
}

class SyncToolInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new SyncToolInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

interface SyncNowReply {
  results: PlannerSyncRunResult[];
  note?: string;
}

interface SyncStatusReply {
  sources: {
    source: string;
    label: string;
    enabled: boolean;
    direction: string;
    permission: string;
    calendars: { id: string; title: string; shown: boolean }[];
    lastSyncAt: string | null;
    lastError: string | null;
    imported: number;
    exported: number;
  }[];
  google: PlannerSyncStatus["google"];
  note: string;
}

type MeetReply =
  | { status: "done"; note: string; changeId?: string }
  | { status: "pending"; proposalId: string; next: string };

type SyncToolReply = SyncNowReply | SyncStatusReply | MeetReply;

async function runTool(tool: string, args: unknown, context: PlannerSyncToolContext): Promise<SyncToolReply> {
  const sync = context.sync;
  switch (tool) {
    case "plan_sync_now": {
      if (!sync) throw new SyncToolInputError("Calendar sync is not available.");
      const input = parse(syncNowSchema, args);
      const results = await sync.syncNow(input.source);
      if (results.length === 0)
        return { results, note: "No sync source is on. The user turns them on in Settings › Sync." };
      return { results };
    }
    case "plan_sync_status": {
      if (!sync) throw new SyncToolInputError("Calendar sync is not available.");
      parse(statusSchema, args);
      const status = await sync.status();
      return {
        sources: status.sources.map((entry) => ({
          source: entry.source,
          label: entry.label,
          enabled: entry.enabled,
          direction: entry.direction,
          permission: entry.permission,
          calendars: entry.calendars.map((calendar) => ({
            id: calendar.id,
            title: calendar.title,
            shown: calendar.enabled,
          })),
          lastSyncAt: entry.lastSyncAt ?? null,
          lastError: entry.lastError ?? null,
          imported: entry.imported,
          exported: entry.exported,
        })),
        google: status.google,
        note: "The user changes these in Settings › Sync.",
      };
    }
    case "plan_add_meet_link": {
      const planner = context.planner;
      if (!planner) throw new SyncToolInputError("The planner is unavailable.");
      const input = parse(meetSchema, args);
      const event = planner.event(input.eventId);
      if (!event) throw new SyncToolInputError(`No event ${input.eventId}.`);
      if (event.external?.readOnly)
        throw new SyncToolInputError("This event belongs to its calendar; add a Meet room there.");
      if (event.links.some((link) => link.kind === "url" && /meet\.google\.com\//u.test(link.url)))
        return { status: "done", note: "The event has a Meet link already." };
      const links: PlannerLink[] = [
        ...event.links,
        { kind: "url", url: GOOGLE_MEET_REQUEST_URL, title: "Google Meet" },
      ];
      const actor: PlannerActor = {
        kind: "agent",
        agentId: context.agentId,
        ...(context.threadId ? { threadId: context.threadId } : {}),
        turnId: context.turnId,
      };
      const result = planner.apply(
        { kind: "update", entity: "event", id: event.id, patch: { links } },
        actor,
        input.reason ? { reason: input.reason } : {},
      );
      if (result.status === "pending")
        return {
          status: "pending",
          proposalId: result.proposal.id,
          next: "The user approves or rejects it in the planner. Do not propose it again.",
        };
      return {
        status: "done",
        changeId: result.change.id,
        note: "The Meet room is made at the next sync of a two-way Google account (call plan_sync_now).",
      };
    }
    default:
      throw new SyncToolInputError(`Unknown sync tool ${tool}.`);
  }
}

export const handlePlannerSyncTool = Effect.fn("PlannerSyncTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerSyncToolContext,
) {
  if (!PLANNER_SYNC_TOOL_NAMES.has(tool)) return null;
  return yield* Effect.tryPromise({
    try: () => runTool(tool, args, context),
    catch: (cause) => cause,
  }).pipe(
    Effect.map((reply) => openBotToolResult(reply)),
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof SyncToolInputError || cause instanceof Error
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});

// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the Calendar page's agent tools. `plan_calendar` reads what the grid
// shows; `plan_reschedule` is a drag or resize on the grid (a move keeps the length). Writes go through
// `PlannerStore.apply`, so the approval policy and ⌘Z cover them like any other planner change.
import {
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerEvent,
  type PlannerOp,
  type PlannerTask,
  plannerEventOccurrences,
  plannerOccurrenceOp,
} from "@openbot/contracts/planner";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerToolContext } from "./planner-tools";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/u, "Use YYYY-MM-DDTHH:MM, local time.");
const CALENDAR_DAYS_MAX = 62;
const CALENDAR_ITEMS_MAX = 500;
const DEFAULT_TASK_MIN = 60;

const calendarSchema = z
  .strictObject({
    from: date,
    to: date,
    includeDone: z.boolean().optional().describe("default true"),
  })
  .refine((input) => input.from <= input.to, "to is before from.")
  .refine((input) => daysBetween(input.from, input.to) < CALENDAR_DAYS_MAX, `At most ${CALENDAR_DAYS_MAX} days.`);

const rescheduleSchema = z
  .strictObject({
    id: plannerId.describe("event or task id"),
    start: z.union([dateTime, date]).optional().describe("a time keeps the length; a date alone makes it all-day"),
    end: dateTime.optional().describe("new end (resize)"),
    durationMin: z.number().int().min(5).max(10_080).optional(),
    period: z.enum(["week", "month"]).optional().describe("tasks: the whole week or month of start"),
    occurrence: date.optional().describe("a repeating event: the date of the occurrence to change"),
    scope: z.enum(["one", "all"]).optional().describe('with occurrence: "one" (default) or the whole series'),
    remove: z.boolean().optional().describe("with occurrence: leave that occurrence out (or trash the series: all)"),
    reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
  })
  .refine(
    (input) =>
      input.start !== undefined || input.end !== undefined || input.durationMin !== undefined || input.remove === true,
    {
      message: "Say the new start, end or length.",
    },
  )
  .refine((input) => input.remove === undefined || input.occurrence !== undefined, "remove needs an occurrence.")
  .refine((input) => input.period === undefined || input.start !== undefined, "A period needs a start date.");

export const PLANNER_CALENDAR_TOOL_DEFINITIONS = [
  {
    name: "plan_calendar",
    description:
      "The planner calendar from..to (dates, inclusive, up to 62 days): events (each occurrence of a repeating one), timed tasks with their length, all-day, week and month tasks.",
    shape: calendarSchema.shape,
  },
  {
    name: "plan_reschedule",
    description:
      "Move or resize a planner event or task as a calendar drag does: a new start keeps the length, end or durationMin resizes. For a repeating event give occurrence (and scope). An Inbox task becomes a to-do. Changing an item you do not own waits for approval.",
    shape: rescheduleSchema.shape,
  },
] as const;

export const PLANNER_CALENDAR_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_CALENDAR_TOOL_DEFINITIONS.map((tool) => tool.name),
);

interface CalendarToolItem {
  kind: "event" | "task";
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  period?: "week" | "month";
  durationMin?: number;
  done?: boolean;
  location?: string;
  readOnly?: boolean;
  /** A repeating event's occurrence date (the `occurrence` for plan_reschedule). */
  occurrence?: string;
}

type CalendarToolReply =
  | { from: string; to: string; items: CalendarToolItem[]; truncated: boolean }
  | { status: "pending"; proposalId: string; reason: string; next: string }
  | { status: "done"; changeId: string; groupId: string; summary: string; item: CalendarToolItem | null };

class CalendarToolInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new CalendarToolInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

function wallMs(at: string): number {
  return Date.parse(`${at.length === 10 ? `${at}T00:00` : at}:00.000Z`);
}

function wallAt(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

function addMinutes(at: string, minutes: number): string {
  return wallAt(wallMs(at) + minutes * 60_000);
}

function minutesBetween(start: string, end: string): number {
  return Math.round((wallMs(end) - wallMs(start)) / 60_000);
}

function daysBetween(from: string, to: string): number {
  return Math.round((wallMs(to) - wallMs(from)) / 86_400_000);
}

function addDays(day: string, days: number): string {
  return wallAt(wallMs(day) + days * 86_400_000).slice(0, 10);
}

function eventItem(event: PlannerEvent): CalendarToolItem {
  return {
    kind: "event",
    id: event.id,
    title: event.title,
    start: event.allDay ? event.start.slice(0, 10) : event.start,
    end: event.allDay ? event.end.slice(0, 10) : event.end,
    allDay: event.allDay,
    ...(event.location ? { location: event.location } : {}),
    ...(event.external?.readOnly ? { readOnly: true } : {}),
  };
}

function taskItem(task: PlannerTask): CalendarToolItem | null {
  const due = task.due;
  if (!due?.date || due.period === "someday" || task.status === "cancelled") return null;
  const base = {
    kind: "task" as const,
    id: task.id,
    title: task.title,
    done: task.status === "done",
    ...(task.external?.readOnly ? { readOnly: true } : {}),
  };
  if (due.period === "week" || due.period === "month")
    return { ...base, start: due.date, allDay: true, period: due.period };
  if (!due.time) return { ...base, start: due.date, allDay: true };
  const start = `${due.date}T${due.time}`;
  const durationMin = task.durationMin ?? DEFAULT_TASK_MIN;
  return { ...base, start, end: addMinutes(start, durationMin), allDay: false, durationMin };
}

function weekStart(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

function inRange(item: CalendarToolItem, from: string, to: string): boolean {
  const first = item.start.slice(0, 10);
  if (item.period === "week") return weekStart(first) <= to && addDays(weekStart(first), 6) >= from;
  if (item.period === "month") return `${first.slice(0, 7)}-01` <= to && `${first.slice(0, 7)}-31` >= from;
  const last = (item.end ?? item.start).slice(0, 10);
  return first <= to && last >= from;
}

/** The op a drag makes: a new start keeps the length; an end or a length resizes. */
export function rescheduleOp(
  item: PlannerEvent | PlannerTask,
  input: {
    start?: string | undefined;
    end?: string | undefined;
    durationMin?: number | undefined;
    period?: "week" | "month" | undefined;
  },
): PlannerOp {
  if ("allDay" in item) {
    if (input.start !== undefined && input.start.length === 10) {
      const span = Math.max(0, daysBetween(item.start.slice(0, 10), item.end.slice(0, 10)));
      return {
        kind: "update",
        entity: "event",
        id: item.id,
        patch: { start: `${input.start}T00:00`, end: `${addDays(input.start, span)}T23:59`, allDay: true },
      };
    }
    const wasAllDay = item.allDay;
    const length = wasAllDay ? DEFAULT_TASK_MIN : Math.max(5, minutesBetween(item.start, item.end));
    const start = input.start ?? item.start;
    const end =
      input.end ??
      (input.durationMin !== undefined
        ? addMinutes(start, input.durationMin)
        : input.start !== undefined
          ? addMinutes(start, length)
          : item.end);
    if (wallMs(end) <= wallMs(start)) throw new CalendarToolInputError("The event would end before it starts.");
    return { kind: "update", entity: "event", id: item.id, patch: { start, end, allDay: false } };
  }
  if (item.external?.readOnly) throw new CalendarToolInputError("This task is synced and read-only here.");
  const currentStart = item.due?.date && item.due.time ? `${item.due.date}T${item.due.time}` : undefined;
  const start = input.start ?? currentStart;
  if (start === undefined) throw new CalendarToolInputError("This task has no time yet; give a start.");
  let due: NonNullable<PlannerTask["due"]>;
  let durationMin: number | undefined;
  if (input.period) due = { date: start.slice(0, 10), period: input.period };
  else if (start.length === 10) due = { date: start };
  else {
    due = { date: start.slice(0, 10), time: start.slice(11, 16) };
    if (input.durationMin !== undefined) durationMin = input.durationMin;
    else if (input.end !== undefined) durationMin = minutesBetween(start, input.end);
    if (durationMin !== undefined && durationMin < 5)
      throw new CalendarToolInputError("The task would end before it starts.");
  }
  const patch = { due, ...(durationMin === undefined ? {} : { durationMin }) };
  if (item.status !== "inbox") return { kind: "update", entity: "task", id: item.id, patch };
  const move: PlannerOp = { kind: "move", ids: [item.id], to: { due, status: "todo" } };
  return durationMin === undefined
    ? move
    : { kind: "batch", ops: [move, { kind: "update", entity: "task", id: item.id, patch: { durationMin } }] };
}

function runTool(
  tool: string,
  args: unknown,
  context: PlannerToolContext & { planner: PlannerStore },
): CalendarToolReply {
  const { planner, agentId } = context;
  if (tool === "plan_calendar") {
    const input = parse(calendarSchema, args);
    const range = planner.calendarRange({ from: input.from, to: input.to });
    const items = [
      ...range.events.flatMap((event) =>
        event.repeat
          ? plannerEventOccurrences(event, input.from, input.to, CALENDAR_ITEMS_MAX).map((occurrence) => ({
              ...eventItem({ ...event, start: occurrence.start, end: occurrence.end }),
              occurrence: occurrence.date,
            }))
          : [eventItem(event)],
      ),
      ...range.tasks
        .flatMap((task) => taskItem(task) ?? [])
        .filter((item) => input.includeDone !== false || !item.done),
    ]
      .filter((item) => inRange(item, input.from, input.to))
      .sort((left, right) => left.start.localeCompare(right.start) || left.title.localeCompare(right.title));
    return {
      from: input.from,
      to: input.to,
      items: items.slice(0, CALENDAR_ITEMS_MAX),
      truncated: range.truncated || items.length > CALENDAR_ITEMS_MAX,
    };
  }
  const { id, reason, occurrence, scope, remove, ...input } = parse(rescheduleSchema, args);
  const item = planner.event(id) ?? planner.task(id);
  if (!item) throw new CalendarToolInputError(`No planner event or task ${id}.`);
  if (input.period && "allDay" in item) throw new CalendarToolInputError("Only a task can take a whole week or month.");
  let op: PlannerOp;
  if (occurrence !== undefined) {
    if (!("allDay" in item) || !item.repeat) throw new CalendarToolInputError("occurrence is for a repeating event.");
    const [found] = plannerEventOccurrences(item, occurrence, occurrence, 50).filter(
      (entry) => entry.date === occurrence,
    );
    if (!found) throw new CalendarToolInputError(`The event has no occurrence on ${occurrence}.`);
    if (remove) op = plannerOccurrenceOp(item, occurrence, "delete", scope ?? "one");
    else {
      const moved = rescheduleOp({ ...item, start: found.start, end: found.end, repeat: undefined }, input);
      if (moved.kind !== "update" || moved.entity !== "event") throw new CalendarToolInputError("Cannot move that.");
      const patch = moved.patch;
      op = plannerOccurrenceOp(
        item,
        occurrence,
        { start: patch.start ?? found.start, end: patch.end ?? found.end, allDay: patch.allDay ?? item.allDay },
        scope ?? "one",
      );
    }
  } else op = rescheduleOp(item, input);
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const result: PlannerApplyResult = planner.apply(op, actor, reason ? { reason } : {});
  if (result.status === "pending")
    return {
      status: "pending",
      proposalId: result.proposal.id,
      reason: result.proposal.reason,
      next: "The user approves or rejects it in the planner. Do not propose it again.",
    };
  const saved = planner.event(id) ?? planner.task(id);
  return {
    status: "done",
    changeId: result.change.id,
    groupId: result.change.groupId,
    summary: result.change.summary,
    item: saved ? ("allDay" in saved ? eventItem(saved) : taskItem(saved)) : null,
  };
}

export const handlePlannerCalendarTool = Effect.fn("PlannerCalendarTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_CALENDAR_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof CalendarToolInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});

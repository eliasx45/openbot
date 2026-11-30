/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): planner events and tasks as calendar items, and a calendar move as
 * the one planner op that makes it. Every write goes through `planner.apply`, so a drag is undoable.
 */
import {
  type PlannerEvent,
  type PlannerEventPatch,
  type PlannerOccurrence,
  type PlannerOp,
  type PlannerTask,
  type PlannerTaskPatch,
  plannerEventOccurrences,
} from "@openbot/contracts/planner";
import { addCalendarDays } from "@openbot/team-client/routine-calendar-dates";
import {
  addWallMinutes,
  CALENDAR_DEFAULT_TASK_MIN,
  type CalendarItem,
  type CalendarTiming,
  minuteOfDay,
  wallMinutesBetween,
} from "./calendar-model";

/** The funnel's calendar key of an event: its synced calendar, or OpenBot's own. */
export const OPENBOT_CALENDAR = "openbot";

export function plannerEventCalendar(event: Pick<PlannerEvent, "calendarId" | "external">): string {
  if (event.external) return event.calendarId ?? event.external.source;
  return OPENBOT_CALENDAR;
}

/** An event as a card; `occurrence` makes it one occurrence of a repeating event (its own key). */
export function plannerEventItem(event: PlannerEvent, occurrence?: PlannerOccurrence): CalendarItem {
  const base = {
    key: occurrence ? `event:${event.id}@${occurrence.date}` : `event:${event.id}`,
    kind: "event" as const,
    id: event.id,
    title: event.title,
    calendar: plannerEventCalendar(event),
    ...(event.location ? { meta: event.location } : {}),
    ...(event.external?.readOnly ? { readOnly: true } : {}),
    ...(event.external ? { synced: true } : {}),
    ...(occurrence ? { occurrence: occurrence.date } : {}),
  };
  const start = occurrence?.start ?? event.start;
  const end = occurrence?.end ?? event.end;
  if (!event.allDay) return { ...base, start, end, allDay: false };
  const first = start.slice(0, 10);
  let last = end.slice(0, 10);
  // A synced all-day event may end at the next midnight (exclusive end).
  if (last > first && minuteOfDay(end) === 0) last = addCalendarDays(last, -1);
  return { ...base, start: first, end: last < first ? first : last, allDay: true };
}

/** A dated task as a card: timed with its duration, all-day, or in a week or month strip. Undated: none. */
export function plannerTaskItem(task: PlannerTask): CalendarItem | null {
  const date = task.due?.date;
  if (!date || task.due?.period === "someday" || task.status === "cancelled") return null;
  const base = {
    key: `task:${task.id}`,
    kind: "task" as const,
    id: task.id,
    title: task.title,
    checkable: true,
    done: task.status === "done",
    tags: task.tags,
    priority: task.priority,
    ...(task.durationMin === undefined ? {} : { durationMin: task.durationMin }),
    ...(task.status === "inbox" ? { inbox: true } : {}),
    ...(task.external?.readOnly ? { readOnly: true } : {}),
  };
  const period = task.due?.period;
  if (period === "week" || period === "month") return { ...base, start: date, end: date, allDay: true, period };
  if (task.due?.time) {
    const start = `${date}T${task.due.time}`;
    return { ...base, start, end: addWallMinutes(start, task.durationMin ?? CALENDAR_DEFAULT_TASK_MIN), allDay: false };
  }
  return { ...base, start: date, end: date, allDay: true };
}

/** An undated task from the Inbox, ready to be dragged onto the grid. */
export function plannerInboxItem(task: PlannerTask, today: string): CalendarItem {
  return {
    key: `task:${task.id}`,
    kind: "task",
    id: task.id,
    title: task.title,
    start: today,
    end: today,
    allDay: true,
    checkable: true,
    done: task.status === "done",
    tags: task.tags,
    priority: task.priority,
    inbox: true,
    ...(task.durationMin === undefined ? {} : { durationMin: task.durationMin }),
  };
}

/**
 * Keeps an item object while its record is unchanged (same `updatedAt`), so a reload after a drag re-renders
 * only the cards that changed.
 */
export function createPlannerItemCache() {
  const events = new Map<string, { updatedAt: string; item: CalendarItem }>();
  const tasks = new Map<string, { updatedAt: string; item: CalendarItem | null }>();
  return {
    /** `range`: the shown days, for a repeating event's occurrences. */
    items(
      nextEvents: readonly PlannerEvent[],
      nextTasks: readonly PlannerTask[],
      range?: { from: string; to: string },
    ): CalendarItem[] {
      const items: CalendarItem[] = [];
      const seenEvents = new Set<string>();
      for (const event of nextEvents) {
        if (event.repeat && range) {
          for (const occurrence of plannerEventOccurrences(event, range.from, range.to)) {
            const key = `${event.id}@${occurrence.date}`;
            seenEvents.add(key);
            const cached = events.get(key);
            const item =
              cached && cached.updatedAt === event.updatedAt ? cached.item : plannerEventItem(event, occurrence);
            events.set(key, { updatedAt: event.updatedAt, item });
            items.push(item);
          }
          continue;
        }
        seenEvents.add(event.id);
        const cached = events.get(event.id);
        const item = cached && cached.updatedAt === event.updatedAt ? cached.item : plannerEventItem(event);
        events.set(event.id, { updatedAt: event.updatedAt, item });
        items.push(item);
      }
      const seenTasks = new Set<string>();
      for (const task of nextTasks) {
        seenTasks.add(task.id);
        const cached = tasks.get(task.id);
        const item = cached && cached.updatedAt === task.updatedAt ? cached.item : plannerTaskItem(task);
        tasks.set(task.id, { updatedAt: task.updatedAt, item });
        if (item) items.push(item);
      }
      for (const id of events.keys()) if (!seenEvents.has(id)) events.delete(id);
      for (const id of tasks.keys()) if (!seenTasks.has(id)) tasks.delete(id);
      return items;
    },
  };
}

/** The planner op for moving or resizing a card. Null when nothing changes or the item is not a planner item. */
export function plannerTimingOp(item: CalendarItem, timing: CalendarTiming): PlannerOp | null {
  if (item.readOnly) return null;
  if (item.kind === "event") {
    const patch: PlannerEventPatch = timing.allDay
      ? { start: `${timing.start.slice(0, 10)}T00:00`, end: `${timing.end.slice(0, 10)}T23:59`, allDay: true }
      : { start: timing.start, end: timing.end, allDay: false };
    return { kind: "update", entity: "event", id: item.id, patch };
  }
  if (item.kind !== "task") return null;
  const date = timing.start.slice(0, 10);
  const due = timing.period
    ? { date, period: timing.period }
    : timing.allDay
      ? { date }
      : { date, time: timing.start.slice(11, 16) };
  const length = timing.allDay ? undefined : wallMinutesBetween(timing.start, timing.end);
  const durationChanged = length !== undefined && length !== (item.durationMin ?? CALENDAR_DEFAULT_TASK_MIN);
  if (item.inbox) {
    const move: PlannerOp = { kind: "move", ids: [item.id], to: { due, status: "todo" } };
    if (!durationChanged) return move;
    return {
      kind: "batch",
      ops: [move, { kind: "update", entity: "task", id: item.id, patch: { durationMin: length } }],
    };
  }
  const patch: PlannerTaskPatch = { due, ...(durationChanged ? { durationMin: length } : {}) };
  return { kind: "update", entity: "task", id: item.id, patch };
}

export function plannerCompleteOp(item: CalendarItem, done: boolean): PlannerOp | null {
  return item.kind === "task" && !item.readOnly ? { kind: "complete", id: item.id, done } : null;
}

export function plannerTrashOp(item: CalendarItem): PlannerOp | null {
  if (item.readOnly) return null;
  if (item.kind === "event") return { kind: "trash", entity: "event", ids: [item.id] };
  if (item.kind === "task") return { kind: "trash", entity: "task", ids: [item.id] };
  return null;
}

/** The item as it will look after the op, shown at once while the write and the reload run. */
export function optimisticItem(item: CalendarItem, timing: CalendarTiming): CalendarItem {
  const next: CalendarItem = { ...item, start: timing.start, end: timing.end, allDay: timing.allDay };
  if (timing.period) next.period = timing.period;
  else delete next.period;
  if (item.kind === "task") {
    delete next.inbox;
    if (!timing.allDay) next.durationMin = wallMinutesBetween(timing.start, timing.end);
  }
  return next;
}

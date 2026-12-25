// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the calendar page's item sources. Planner events and dated tasks,
// routine runs (faint, read-only) and collection date columns (read-only). Each source loads a range of days and
// says when its data went stale; the page merges them.
import type { RoutineCalendarRoutine, RoutineCalendarRunStatus } from "@openbot/contracts/ipc";
import type { PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import { addWallMinutes, type CalendarItem, localWallClock } from "@openbot/ui/features/calendar/calendar-model";
import { createPlannerItemCache } from "@openbot/ui/features/calendar/calendar-planner";
import type { CalendarSource, CalendarSourceRange } from "@openbot/ui/features/calendar/calendar-source";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { desktopScheduleSource } from "../schedule/schedule-port";

/** How long a routine run is drawn; runs have no planned length. */
const RUN_MINUTES = 30;

/** How long a collection date with a time is drawn. */
const RECORD_MINUTES = 30;

/** Fork (WP-VIEWS): a Calendar tab's filter, the view runner's, on the planner's records. */
export interface PlannerCalendarMatch {
  event: (event: PlannerEvent) => boolean;
  task: (task: PlannerTask) => boolean;
}

/** Planner events and dated tasks: the only source the grid can move, check and drop onto. */
export interface PlannerCalendarSource extends CalendarSource {
  /** The records behind the last load, for the item pane and a repeating event's "this one / all". */
  event: (id: string) => PlannerEvent | undefined;
  task: (id: string) => PlannerTask | undefined;
}

export function plannerCalendarSource(match: () => PlannerCalendarMatch | null = () => null): PlannerCalendarSource {
  const cache = createPlannerItemCache();
  let events = new Map<string, PlannerEvent>();
  let tasks = new Map<string, PlannerTask>();
  return {
    id: "planner",
    filterKeys: ["event", "task"],
    event: (id) => events.get(id),
    task: (id) => tasks.get(id),
    async load(range: CalendarSourceRange) {
      const result = await window.openbot.planner.calendar({ from: range.from, to: range.to });
      const filter = match();
      const shownEvents = filter ? result.events.filter(filter.event) : result.events;
      const shownTasks = filter ? result.tasks.filter(filter.task) : result.tasks;
      events = new Map(shownEvents.map((event) => [event.id, event]));
      tasks = new Map(shownTasks.map((task) => [task.id, task]));
      return cache.items(shownEvents, shownTasks, range);
    },
    subscribe(stale) {
      return onScopedAgentEvent(window.openbot.agent, (scoped) => {
        if (scoped.event.type === "planner-changed") stale();
      });
    },
  };
}

export interface RoutineRunSourceOptions {
  serverId: string;
  agentName: (agentId: string) => string | undefined;
  channelsSupported: () => boolean;
}

function runStatus(status: RoutineCalendarRunStatus, active: boolean): NonNullable<CalendarItem["status"]> {
  switch (status) {
    case "scheduled":
      return active ? "active" : "paused";
    case "queued":
    case "running":
      return "active";
    case "succeeded":
    case "cancelled":
      return "completed";
    case "failed":
    case "interrupted":
    case "needs-attention":
      return "failed";
  }
}

/** Routine runs, past and planned, drawn faint at their time (the Schedule page's data). */
export function routineRunCalendarSource(
  options: RoutineRunSourceOptions,
): CalendarSource & { routine: (id: string) => RoutineCalendarRoutine | undefined } {
  const schedule = desktopScheduleSource(() => false);
  let known = new Map<string, RoutineCalendarRoutine>();
  return {
    routine: (id) => known.get(id),
    id: "routines",
    filterKeys: ["run"],
    async load(range: CalendarSourceRange) {
      const from = new Date(`${range.from}T00:00:00`);
      const to = new Date(`${range.to}T23:59:59`);
      const calendar = await schedule.calendar(
        {
          from: new Date(from.getTime() - 86_400_000).toISOString(),
          to: new Date(to.getTime() + 86_400_000).toISOString(),
        },
        options.serverId,
      );
      const routines = new Map(
        calendar.routines
          .filter((routine) => options.channelsSupported() || routine.owner.kind !== "channel")
          .map((routine) => [routine.id, routine]),
      );
      known = routines;
      const items: CalendarItem[] = [];
      const pausedDays = new Set<string>();
      for (const run of calendar.runs) {
        const routine = routines.get(run.routineId);
        if (!routine) continue;
        const start = localWallClock(new Date(run.at));
        const status = runStatus(run.status, routine.active);
        if (status === "paused") {
          // A paused routine shows once a day, as on the Schedule page.
          const day = `${routine.id}@${start.slice(0, 10)}`;
          if (pausedDays.has(day)) continue;
          pausedDays.add(day);
        }
        const agent = routine.owner.kind === "agent" ? options.agentName(routine.owner.agentId) : undefined;
        items.push({
          key: `run:${run.id}`,
          kind: "run",
          id: routine.id,
          title: routine.name,
          start,
          end: addWallMinutes(start, RUN_MINUTES),
          allDay: false,
          readOnly: true,
          faint: true,
          status,
          ...(agent ? { meta: agent } : {}),
        });
      }
      return items;
    },
    subscribe(stale) {
      return schedule.onStale(options.serverId, stale);
    },
  };
}

/**
 * Collection date columns (WP-COLLECTIONS, FEATURES #154): every entry of a date property with "Show in Calendar"
 * on, each occurrence of a repeating date included, as read-only items `{ kind: "record", id: "<table>/<rowId>",
 * meta: <table name> }`. The title carries the entry's price or select value, as Woday's chip does.
 */
export function collectionCalendarSource(): CalendarSource {
  return {
    id: "collections",
    filterKeys: ["record"],
    async load(range: CalendarSourceRange) {
      const items = await window.openbot.collections.calendar({ from: range.from, to: range.to });
      return items.map((item): CalendarItem => {
        const start = item.time ? `${item.date}T${item.time}` : item.date;
        return {
          key: `record:${item.id}`,
          kind: "record",
          id: `${item.table}/${item.key}`,
          title: item.label ? `${item.title} · ${item.label}` : item.title,
          start,
          end: item.time ? addWallMinutes(start, RECORD_MINUTES) : item.date,
          allDay: item.time === null,
          readOnly: true,
          meta: item.icon ? `${item.icon} ${item.table}` : item.table,
        };
      });
    },
    subscribe(stale) {
      return onScopedAgentEvent(window.openbot.agent, (scoped) => {
        if (scoped.event.type === "shared-tables-changed") stale();
      });
    },
  };
}

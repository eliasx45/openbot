// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the order of the Today agenda list, and the ▾ targets.

import type { PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import { type PlannerCarryOverTarget, plannerAddDays } from "@openbot/contracts/planner-today";

export type TodayAgendaRow =
  | { kind: "event"; id: string; event: PlannerEvent; allDay: boolean; start: string; end: string }
  | { kind: "task"; id: string; task: PlannerTask };

function eventRow(event: PlannerEvent, day: string): TodayAgendaRow {
  const startDay = event.start.slice(0, 10);
  const endDay = event.end.slice(0, 10);
  const allDay = event.allDay || (startDay < day && endDay > day);
  return {
    kind: "event",
    id: event.id,
    event,
    allDay,
    start: startDay === day ? event.start.slice(11, 16) || "00:00" : "00:00",
    end: endDay === day ? event.end.slice(11, 16) || "23:59" : "23:59",
  };
}

/**
 * All-day events first; then events and timed tasks by time; then untimed open tasks, most important first;
 * then done tasks. Ties keep the store's order.
 */
export function todayAgendaRows(
  day: string,
  events: readonly PlannerEvent[],
  open: readonly PlannerTask[],
  done: readonly PlannerTask[],
): TodayAgendaRow[] {
  const timed: { at: string; row: TodayAgendaRow }[] = [];
  const allDay: TodayAgendaRow[] = [];
  for (const event of events) {
    const row = eventRow(event, day);
    if (row.kind === "event" && row.allDay) allDay.push(row);
    else if (row.kind === "event") timed.push({ at: row.start, row });
  }
  const untimed: PlannerTask[] = [];
  for (const task of open) {
    if (task.due?.time && task.due.date === day)
      timed.push({ at: task.due.time, row: { kind: "task", id: task.id, task } });
    else untimed.push(task);
  }
  timed.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  const byImportance = [...untimed].sort((left, right) => right.priority - left.priority);
  return [
    ...allDay,
    ...timed.map((entry) => entry.row),
    ...byImportance.map((task): TodayAgendaRow => ({ kind: "task", id: task.id, task })),
    ...done.map((task): TodayAgendaRow => ({ kind: "task", id: task.id, task })),
  ];
}

/** The ▾ menu of a "Move all" button: the days after `first` until a week from `day`, then Someday. */
export function carryOverTargets(day: string, first: string): PlannerCarryOverTarget[] {
  const targets: PlannerCarryOverTarget[] = [];
  for (let next = first; next <= plannerAddDays(day, 7); next = plannerAddDays(next, 1)) targets.push(next);
  targets.push("someday");
  return targets;
}

/** The days the strip shows: `count` days from `start`. */
export function stripDays(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => plannerAddDays(start, index));
}

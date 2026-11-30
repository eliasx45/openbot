// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits page's pure parts: grouping, the
// virtual rows, the history strip's days and the words for a rule (each through the app's text keys).

import type { PlannerHabitEntry, PlannerRepeatRule, PlannerTask } from "@openbot/contracts/planner";
import {
  type HabitRuleParts,
  habitAddDays,
  habitAnchor,
  habitDaysBetween,
  habitOccursOn,
  habitOrdinal,
  habitRuleParts,
  habitSince,
  habitWeekday,
  type PlannerHabit,
} from "@openbot/contracts/planner-habits";
import type { AppTranslate } from "@openbot/i18n";

export const HABIT_GROUP_BYS = ["none", "date", "tag"] as const;
export type HabitGroupBy = (typeof HABIT_GROUP_BYS)[number];

export const HABIT_DATE_GROUPS = ["today", "tomorrow", "week", "later", "completed"] as const;
export type HabitDateGroup = (typeof HABIT_DATE_GROUPS)[number];

export type HabitListRow =
  | { kind: "group"; key: string; group: HabitDateGroup | { tag: string | null }; count: number }
  | { kind: "habit"; key: string; habit: PlannerHabit };

export const HABIT_ROW_HEIGHT = 60;
export const HABIT_GROUP_HEIGHT = 34;

export function habitDateGroup(habit: PlannerHabit, today: string): HabitDateGroup {
  const { state, next } = habit.stats;
  if (state === "ended") return "completed";
  if (state === "overdue" || state === "due" || state === "done" || next === null || next <= today) return "today";
  const days = habitDaysBetween(today, next);
  if (days <= 1) return "tomorrow";
  return days <= 7 ? "week" : "later";
}

/** The page's rows: habits in their groups (each group with its header), flat for the virtual list. */
export function habitListRows(habits: readonly PlannerHabit[], groupBy: HabitGroupBy, today: string): HabitListRow[] {
  if (groupBy === "none") return habits.map((habit) => ({ kind: "habit", key: habit.task.id, habit }));
  const groups = new Map<string, { group: HabitDateGroup | { tag: string | null }; habits: PlannerHabit[] }>();
  const add = (key: string, group: HabitDateGroup | { tag: string | null }, habit: PlannerHabit) => {
    const entry = groups.get(key) ?? { group, habits: [] };
    entry.habits.push(habit);
    groups.set(key, entry);
  };
  for (const habit of habits) {
    if (groupBy === "date") add(habitDateGroup(habit, today), habitDateGroup(habit, today), habit);
    else if (habit.task.tags.length === 0) add("tag:", { tag: null }, habit);
    else for (const tag of habit.task.tags) add(`tag:${tag.toLowerCase()}`, { tag }, habit);
  }
  const keys = [...groups.keys()];
  const order = (key: string) => {
    const index = HABIT_DATE_GROUPS.findIndex((group) => group === key);
    return index >= 0 ? index : key === "tag:" ? 1_000 : 0;
  };
  keys.sort((left, right) => order(left) - order(right) || left.localeCompare(right));
  return keys.flatMap((key) => {
    const entry = groups.get(key);
    if (!entry) return [];
    return [
      { kind: "group" as const, key: `group:${key}`, group: entry.group, count: entry.habits.length },
      ...entry.habits.map((habit) => ({ kind: "habit" as const, key: `${key}\n${habit.task.id}`, habit })),
    ];
  });
}

/** Every tag on the habits, for the funnel. */
export function habitTags(habits: readonly PlannerHabit[]): string[] {
  const tags = new Map<string, string>();
  for (const habit of habits) for (const tag of habit.task.tags) tags.set(tag.toLowerCase(), tag);
  return [...tags.values()].sort((left, right) => left.localeCompare(right));
}

/* ---------- the history strip ---------- */

export const HABIT_STRIP_DAYS = 14;

export type HabitStripState = "done" | "missed" | "due" | "upcoming" | "off" | "before";

export interface HabitStripDay {
  date: string;
  state: HabitStripState;
  scheduled: boolean;
  late: boolean;
}

/** The Monday of `date`'s week. */
export function habitWeekStart(date: string): string {
  return habitAddDays(date, -((habitWeekday(date) + 6) % 7));
}

/** Two weeks ending with the week of `end` (Monday first), each day with what happened. */
export function habitStripDays(
  task: Pick<PlannerTask, "repeat" | "due" | "createdAt">,
  entries: readonly PlannerHabitEntry[],
  end: string,
  today: string,
): HabitStripDay[] {
  const rule = task.repeat;
  const first = habitAddDays(habitWeekStart(end), 7 - HABIT_STRIP_DAYS);
  const anchor = habitAnchor(task);
  const since = habitSince(task);
  const done = new Map(entries.map((entry) => [entry.date, entry]));
  const days: HabitStripDay[] = [];
  for (let index = 0; index < HABIT_STRIP_DAYS; index += 1) {
    const date = habitAddDays(first, index);
    const scheduled = rule !== undefined && date >= since && habitOccursOn(rule, anchor, date);
    const entry = done.get(date);
    const state: HabitStripState = entry
      ? "done"
      : date < since
        ? "before"
        : !scheduled
          ? "off"
          : date < today
            ? "missed"
            : date === today
              ? "due"
              : "upcoming";
    days.push({ date, state, scheduled, late: entry?.late === true });
  }
  return days;
}

/* ---------- words ---------- */

type Translate = AppTranslate;

/** A rule in the app's words, e.g. "Weekdays", "Mon, Wed, Fri", "Monthly on the 5th". */
export function habitRuleLabel(
  rule: PlannerRepeatRule,
  anchor: string,
  t: Translate,
  weekdayName: (weekday: number, length: "short" | "long") => string,
  monthDay: (month: number, day: number) => string,
): string {
  const parts: HabitRuleParts = habitRuleParts(rule, anchor);
  switch (parts.kind) {
    case "daily":
      return t("app.habits.rule.daily");
    case "everyDays":
      return t("app.habits.rule.everyDays", { count: parts.interval });
    case "weekdays":
      return t("app.habits.rule.weekdays");
    case "weekends":
      return t("app.habits.rule.weekends");
    case "days": {
      const names =
        parts.weekdays.length === 1
          ? weekdayName(parts.weekdays[0] ?? 0, "long")
          : parts.weekdays.map((day) => weekdayName(day, "short")).join(", ");
      if (parts.interval > 1) return t("app.habits.rule.everyWeeks", { count: parts.interval, days: names });
      return parts.weekdays.length === 1 ? t("app.habits.rule.weeklyOn", { day: names }) : names;
    }
    case "monthly":
      return parts.interval > 1
        ? t("app.habits.rule.everyMonths", { count: parts.interval, day: habitOrdinal(parts.day) })
        : t("app.habits.rule.monthly", { day: habitOrdinal(parts.day) });
    case "yearly":
      return parts.interval > 1
        ? t("app.habits.rule.everyYears", { count: parts.interval, date: monthDay(parts.month, parts.day) })
        : t("app.habits.rule.yearly", { date: monthDay(parts.month, parts.day) });
  }
}

/** When a habit is next due, in words: today, tomorrow, in 3 days, or a date. */
export function habitNextLabel(
  next: string | null,
  today: string,
  t: Translate,
  shortDate: (date: string) => string,
): string {
  if (next === null) return t("app.habits.next.ended");
  const days = habitDaysBetween(today, next);
  if (days < 0) return t("app.habits.next.overdue", { date: shortDate(next) });
  if (days === 0) return t("app.habits.next.today");
  if (days === 1) return t("app.habits.next.tomorrow");
  return days <= 7 ? t("app.habits.next.inDays", { count: days }) : shortDate(next);
}

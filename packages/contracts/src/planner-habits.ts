/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the pure rules of repeating tasks (habits)
 * and the shapes of the Habits and Analytics pages, shared by the store, the agent tools (`plan_list_habits`,
 * `plan_stats`) and the pages, so they all say the same.
 *
 * Dates are local `YYYY-MM-DD`; the math runs on UTC midnights, so clock changes never shift a day.
 */

import { isIdentifier } from "./ipc-bounded-values";
import {
  isPlannerDate,
  isPlannerTask,
  type PlannerHabitEntry,
  type PlannerRepeatRule,
  type PlannerTask,
  type PlannerTaskPatch,
} from "./planner";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

const DAY_MS = 86_400_000;
/** The furthest the next-day search looks (a yearly rule every 99 years is the worst real case). */
const SEARCH_DAYS = 40_000;

/* ---------- dates ---------- */

function dayNumber(date: string): number {
  return Math.floor(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS,
  );
}

function dateOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function habitAddDays(date: string, days: number): string {
  return dateOfDay(dayNumber(date) + days);
}

export function habitDaysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/** 0 = Sunday … 6 = Saturday. */
export function habitWeekday(date: string): number {
  return (((dayNumber(date) + 4) % 7) + 7) % 7;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function mondayOf(date: string): number {
  return dayNumber(date) - ((habitWeekday(date) + 6) % 7);
}

/** The local date of a moment, as `YYYY-MM-DD`, in a time zone (default: this computer's). */
export function habitLocalDate(at: Date, timezone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** `YYYY-MM` → its first and last day. */
export function habitMonthRange(month: string): { from: string; to: string } {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(year, index)).padStart(2, "0")}` };
}

export function habitShiftMonth(month: string, by: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${String(Math.floor(total / 12)).padStart(4, "0")}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/* ---------- rules ---------- */

export const HABIT_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
export const HABIT_WEEKENDS: readonly number[] = [0, 6];

/** The day a rule's rhythm counts from: its start, else the task's due day, else the day it was made. */
export function habitAnchor(task: Pick<PlannerTask, "repeat" | "due" | "createdAt">): string {
  return task.repeat?.start ?? task.due?.date ?? task.createdAt.slice(0, 10);
}

/** The first day the habit's history counts (missed days before it are not missed). */
export function habitSince(task: Pick<PlannerTask, "repeat" | "createdAt">): string {
  return task.repeat?.start ?? task.createdAt.slice(0, 10);
}

function weekdaySet(rule: PlannerRepeatRule, anchor: string): ReadonlySet<number> {
  return new Set(rule.weekdays?.length ? rule.weekdays : [habitWeekday(anchor)]);
}

/** Whether the rule falls on `date` (ignoring `until`, `count` and dates before the anchor's rhythm start). */
export function habitOccursOn(rule: PlannerRepeatRule, anchor: string, date: string): boolean {
  if (rule.until !== undefined && date > rule.until) return false;
  if (rule.start !== undefined && date < rule.start) return false;
  const interval = Math.max(1, rule.interval);
  switch (rule.every) {
    case "day": {
      if (rule.weekdays?.length) return rule.weekdays.includes(habitWeekday(date));
      const gap = habitDaysBetween(anchor, date);
      return ((gap % interval) + interval) % interval === 0;
    }
    case "week": {
      if (!weekdaySet(rule, anchor).has(habitWeekday(date))) return false;
      const weeks = Math.round((mondayOf(date) - mondayOf(anchor)) / 7);
      return ((weeks % interval) + interval) % interval === 0;
    }
    case "month": {
      const months =
        (Number(date.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 +
        Number(date.slice(5, 7)) -
        Number(anchor.slice(5, 7));
      if (((months % interval) + interval) % interval !== 0) return false;
      const wanted = rule.monthDay ?? Number(anchor.slice(8, 10));
      const last = daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7)));
      return Number(date.slice(8, 10)) === Math.min(wanted, last);
    }
    case "year": {
      const years = Number(date.slice(0, 4)) - Number(anchor.slice(0, 4));
      if (((years % interval) + interval) % interval !== 0) return false;
      if (date.slice(5, 7) !== anchor.slice(5, 7)) return false;
      const wanted = Number(anchor.slice(8, 10));
      const last = daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7)));
      return Number(date.slice(8, 10)) === Math.min(wanted, last);
    }
  }
}

/** The first day after `after` (not `after` itself) the rule falls on, or null when it has ended. */
export function habitNextOccurrence(rule: PlannerRepeatRule, anchor: string, after: string): string | null {
  let day = dayNumber(after) + 1;
  const stop = day + SEARCH_DAYS;
  const until = rule.until === undefined ? Number.POSITIVE_INFINITY : dayNumber(rule.until);
  for (; day < stop && day <= until; day += 1) {
    const date = dateOfDay(day);
    if (habitOccursOn(rule, anchor, date)) return date;
  }
  return null;
}

/** The first day on or after `from` the rule falls on, or null. */
export function habitFirstOccurrence(rule: PlannerRepeatRule, anchor: string, from: string): string | null {
  return habitOccursOn(rule, anchor, from) ? from : habitNextOccurrence(rule, anchor, from);
}

/** Every day from `from` to `to` (both included) the rule falls on. */
export function habitOccurrences(rule: PlannerRepeatRule, anchor: string, from: string, to: string): string[] {
  const days: string[] = [];
  const last = Math.min(dayNumber(to), rule.until === undefined ? Number.POSITIVE_INFINITY : dayNumber(rule.until));
  for (let day = dayNumber(from); day <= last; day += 1) {
    const date = dateOfDay(day);
    if (habitOccursOn(rule, anchor, date)) days.push(date);
  }
  return days;
}

/**
 * The patch that makes a task a habit with `rule` (or edits its rule), or with `null` makes it a plain task
 * again ("Stop habit": the date stays, the history stays in the journal's reach). A new habit starts today
 * (its history and rhythm count from then) and is due on its first day from today; an edited one keeps its
 * start, and its due day when that still fits the rule.
 */
export function habitRepeatPatch(
  task: Pick<PlannerTask, "repeat" | "due" | "status" | "createdAt">,
  rule: PlannerRepeatRule | null,
  today: string,
): PlannerTaskPatch {
  if (rule === null) return { repeat: null };
  const start = rule.start ?? task.repeat?.start ?? today;
  const repeat: PlannerRepeatRule = { ...rule, start };
  const due = task.due?.date;
  const keeps = task.repeat !== undefined && due !== undefined && due >= today && habitOccursOn(repeat, start, due);
  const first = keeps ? due : habitFirstOccurrence(repeat, start, today > start ? today : start);
  const patch: PlannerTaskPatch = { repeat };
  if (first !== null && first !== due) patch.due = { ...task.due, date: first };
  if (first !== null && (task.status === "inbox" || task.status === "waiting")) patch.status = "todo";
  return patch;
}

/* ---------- rule text ---------- */

/** What a rule says, as parts a page can put in words (each language its own) and `habitRuleText` in English. */
export type HabitRuleParts =
  | { kind: "daily" }
  | { kind: "everyDays"; interval: number }
  | { kind: "weekdays" }
  | { kind: "weekends" }
  | { kind: "days"; weekdays: number[]; interval: number }
  | { kind: "monthly"; day: number; interval: number }
  | { kind: "yearly"; month: number; day: number; interval: number };

export function habitRuleParts(rule: PlannerRepeatRule, anchor: string): HabitRuleParts {
  const interval = Math.max(1, rule.interval);
  const days = [...new Set(rule.weekdays ?? [])].sort((left, right) => ((left + 6) % 7) - ((right + 6) % 7));
  if (rule.every === "month") return { kind: "monthly", day: rule.monthDay ?? Number(anchor.slice(8, 10)), interval };
  if (rule.every === "year")
    return { kind: "yearly", month: Number(anchor.slice(5, 7)), day: Number(anchor.slice(8, 10)), interval };
  const weekly = rule.every === "week" ? interval : 1;
  if (rule.every === "day" && days.length === 0)
    return interval === 1 ? { kind: "daily" } : { kind: "everyDays", interval };
  const chosen = days.length ? days : [habitWeekday(anchor)];
  if (weekly === 1 && chosen.length === 7) return { kind: "daily" };
  if (weekly === 1 && chosen.length === 5 && HABIT_WEEKDAYS.every((day) => chosen.includes(day)))
    return { kind: "weekdays" };
  if (weekly === 1 && chosen.length === 2 && HABIT_WEEKENDS.every((day) => chosen.includes(day)))
    return { kind: "weekends" };
  return { kind: "days", weekdays: chosen, interval: weekly };
}

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function habitOrdinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

/** The rule in English, as Woday words it ("Weekdays", "Mon, Wed, Fri", "Monthly on the 5th"). */
export function habitRuleText(rule: PlannerRepeatRule, anchor: string): string {
  const parts = habitRuleParts(rule, anchor);
  switch (parts.kind) {
    case "daily":
      return "Daily";
    case "everyDays":
      return `Every ${parts.interval} days`;
    case "weekdays":
      return "Weekdays";
    case "weekends":
      return "Weekends";
    case "days": {
      const names =
        parts.weekdays.length === 1
          ? (LONG_DAYS[parts.weekdays[0] ?? 0] ?? "")
          : parts.weekdays.map((day) => SHORT_DAYS[day]).join(", ");
      if (parts.interval === 1) return parts.weekdays.length === 1 ? `Weekly on ${names}` : names;
      return parts.interval === 2 ? `Every other week on ${names}` : `Every ${parts.interval} weeks on ${names}`;
    }
    case "monthly":
      return parts.interval === 1
        ? `Monthly on the ${habitOrdinal(parts.day)}`
        : `Every ${parts.interval} months on the ${habitOrdinal(parts.day)}`;
    case "yearly": {
      const when = `${MONTHS[parts.month - 1] ?? ""} ${parts.day}`;
      return parts.interval === 1 ? `Yearly on ${when}` : `Every ${parts.interval} years on ${when}`;
    }
  }
}

/* ---------- stats ---------- */

export const HABIT_DOT_STATES = ["done", "missed", "upcoming", "off"] as const;
export type HabitDotState = (typeof HABIT_DOT_STATES)[number];

export interface HabitDot {
  date: string;
  state: HabitDotState;
}

/**
 * Where a habit stands today.
 * - `overdue`: its day is past and it is not checked off. `due`: due today.
 * - `done`: checked off today (click again to undo). `ahead`: its next day is still to come. `ended`: finished.
 */
export const HABIT_STATES = ["overdue", "due", "done", "ahead", "ended"] as const;
export type HabitState = (typeof HABIT_STATES)[number];

export interface HabitStats {
  /** On-time completions in a row, up to today (today does not break it until it is over). */
  streak: number;
  best: number;
  /** Completions ever. */
  total: number;
  target: number | null;
  /** This month's due days so far (today only once done), and how many of them were done. */
  month: { done: number; due: number; percent: number | null };
  /** The seven days up to today. */
  dots: HabitDot[];
  state: HabitState;
  next: string | null;
  rule: string;
  doneToday: boolean;
}

export interface PlannerHabit {
  task: PlannerTask;
  stats: HabitStats;
}

export interface PlannerHabitList {
  today: string;
  habits: PlannerHabit[];
  /** Due today (open, due on or before today) and checked off today. */
  dueToday: number;
  doneToday: number;
}

export interface PlannerHabitListQuery {
  ids?: string[] | undefined;
  tag?: string | undefined;
  /** Default true: finished habits are listed too (the page's Completed group). */
  includeEnded?: boolean | undefined;
}

export interface PlannerHabitHistoryQuery {
  id: string;
  from: string;
  to: string;
}

export interface PlannerHabitHistory {
  id: string;
  from: string;
  to: string;
  entries: PlannerHabitEntry[];
}

/**
 * Streak, best streak, month rate, dots and state from a habit's history. `entries` may be in any order and
 * may hold days outside the rule (they count towards the total, not the streak). O(days since the start).
 */
export function habitStats(task: PlannerTask, entries: readonly PlannerHabitEntry[], today: string): HabitStats {
  const rule = task.repeat ?? { every: "day", interval: 1 };
  const anchor = habitAnchor(task);
  const since = habitSince(task);
  const done = new Map<string, PlannerHabitEntry>();
  for (const entry of entries) done.set(entry.date, entry);
  let run = 0;
  let best = 0;
  const end = rule.until !== undefined && rule.until < today ? rule.until : today;
  for (const date of since <= end ? habitOccurrences(rule, anchor, since, end) : []) {
    const entry = done.get(date);
    if (entry) {
      run = entry.late ? 1 : run + 1;
      best = Math.max(best, run);
    } else if (date < today) run = 0;
  }
  const month = today.slice(0, 7);
  const monthFrom = `${month}-01` > since ? `${month}-01` : since;
  let monthDue = 0;
  let monthDone = 0;
  for (const date of monthFrom <= today ? habitOccurrences(rule, anchor, monthFrom, today) : []) {
    const isDone = done.has(date);
    if (date === today && !isDone) continue;
    monthDue += 1;
    if (isDone) monthDone += 1;
  }
  const dots: HabitDot[] = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const date = habitAddDays(today, offset);
    const scheduled = date >= since && habitOccursOn(rule, anchor, date);
    const state: HabitDotState = done.has(date) ? "done" : !scheduled ? "off" : date < today ? "missed" : "upcoming";
    dots.push({ date, state });
  }
  const doneToday = done.has(today);
  const due = task.due?.date;
  const state: HabitState =
    task.status === "done" || task.status === "cancelled"
      ? "ended"
      : due !== undefined && due < today
        ? "overdue"
        : due === today
          ? "due"
          : doneToday
            ? "done"
            : "ahead";
  return {
    streak: run,
    best,
    total: done.size,
    target: rule.habit?.target ?? null,
    month: { done: monthDone, due: monthDue, percent: monthDue > 0 ? Math.round((monthDone / monthDue) * 100) : null },
    dots,
    state,
    next: state === "ended" ? null : (due ?? null),
    rule: habitRuleText(rule, anchor),
    doneToday,
  };
}

/* ---------- analytics ---------- */

export const PLANNER_STAT_TILES = [
  "tasksCreated",
  "tasksCompleted",
  "doneOnTime",
  "events",
  "notesCreated",
  "habitRate",
] as const;
export type PlannerStatTile = (typeof PLANNER_STAT_TILES)[number];

export interface PlannerStatValue {
  key: PlannerStatTile;
  /** A count, or a percent for `doneOnTime` and `habitRate` (null: nothing to measure). */
  value: number | null;
  previous: number | null;
  /** Change against last month in percent (null when last month was 0 or unknown). */
  delta: number | null;
  unit: "count" | "percent";
}

export interface PlannerStatDay {
  date: string;
  created: number;
  completed: number;
  habits: number;
  events: number;
}

export interface PlannerStatHighlights {
  busiestDay: { date: string; count: number } | null;
  bestWeekday: { weekday: number; count: number } | null;
  bestStreak: { taskId: string; title: string; streak: number } | null;
  bestHabit: { taskId: string; title: string; percent: number } | null;
}

/** One bot's planner output in the month (from the journal and the `/task` drafts). */
export interface PlannerBotOutput {
  agentId: string;
  tasksClosed: number;
  habitsTicked: number;
  analysesRun: number;
  draftsAccepted: number;
  draftsDiscarded: number;
  draftsOpen: number;
}

export interface PlannerStatsQuery {
  /** `YYYY-MM`, default this month. */
  month?: string | undefined;
}

export interface PlannerMonthStats {
  month: string;
  from: string;
  to: string;
  /** The last day counted: the month's end, or today in the current month. */
  through: string;
  tiles: PlannerStatValue[];
  days: PlannerStatDay[];
  highlights: PlannerStatHighlights;
  bots: PlannerBotOutput[];
}

export function plannerStatDelta(value: number | null, previous: number | null): number | null {
  if (value === null || previous === null || previous === 0) return null;
  return Math.round(((value - previous) / previous) * 100);
}

/* ---------- guards ---------- */

function isCount(value: unknown): value is number {
  return isNumber(value) && Number.isInteger(value) && value >= 0;
}

function isNullable<T>(value: unknown, guard: (value: unknown) => value is T): value is T | null {
  return value === null || guard(value);
}

export function isPlannerHabitEntry(value: unknown): value is PlannerHabitEntry {
  return (
    isDynamicRecord(value) &&
    isPlannerDate(value.date) &&
    isString(value.at) &&
    (value.late === undefined || isBoolean(value.late)) &&
    (value.agentId === undefined || isIdentifier(value.agentId))
  );
}

function isHabitStats(value: unknown): value is HabitStats {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.month)) return false;
  return (
    isCount(value.streak) &&
    isCount(value.best) &&
    isCount(value.total) &&
    isNullable(value.target, isCount) &&
    isCount(value.month.done) &&
    isCount(value.month.due) &&
    isNullable(value.month.percent, isCount) &&
    Array.isArray(value.dots) &&
    value.dots.every(
      (dot) => isDynamicRecord(dot) && isPlannerDate(dot.date) && isOneOf(HABIT_DOT_STATES, dot.state),
    ) &&
    isOneOf(HABIT_STATES, value.state) &&
    isNullable(value.next, isPlannerDate) &&
    isString(value.rule) &&
    isBoolean(value.doneToday)
  );
}

export function isPlannerHabitList(value: unknown): value is PlannerHabitList {
  return (
    isDynamicRecord(value) &&
    isPlannerDate(value.today) &&
    isCount(value.dueToday) &&
    isCount(value.doneToday) &&
    Array.isArray(value.habits) &&
    value.habits.every((habit) => isDynamicRecord(habit) && isPlannerTask(habit.task) && isHabitStats(habit.stats))
  );
}

export function isPlannerHabitHistory(value: unknown): value is PlannerHabitHistory {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isPlannerDate(value.from) &&
    isPlannerDate(value.to) &&
    Array.isArray(value.entries) &&
    value.entries.every(isPlannerHabitEntry)
  );
}

function isStatValue(value: unknown): value is PlannerStatValue {
  return (
    isDynamicRecord(value) &&
    isOneOf(PLANNER_STAT_TILES, value.key) &&
    isNullable(value.value, isNumber) &&
    isNullable(value.previous, isNumber) &&
    isNullable(value.delta, isNumber) &&
    isOneOf(["count", "percent"], value.unit)
  );
}

function isStatDay(value: unknown): value is PlannerStatDay {
  return (
    isDynamicRecord(value) &&
    isPlannerDate(value.date) &&
    isCount(value.created) &&
    isCount(value.completed) &&
    isCount(value.habits) &&
    isCount(value.events)
  );
}

function isBotOutput(value: unknown): value is PlannerBotOutput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.agentId) &&
    isCount(value.tasksClosed) &&
    isCount(value.habitsTicked) &&
    isCount(value.analysesRun) &&
    isCount(value.draftsAccepted) &&
    isCount(value.draftsDiscarded) &&
    isCount(value.draftsOpen)
  );
}

export function isPlannerMonthStats(value: unknown): value is PlannerMonthStats {
  return (
    isDynamicRecord(value) &&
    isString(value.month) &&
    /^\d{4}-\d{2}$/u.test(value.month) &&
    isPlannerDate(value.from) &&
    isPlannerDate(value.to) &&
    isPlannerDate(value.through) &&
    Array.isArray(value.tiles) &&
    value.tiles.every(isStatValue) &&
    Array.isArray(value.days) &&
    value.days.every(isStatDay) &&
    isDynamicRecord(value.highlights) &&
    Array.isArray(value.bots) &&
    value.bots.every(isBotOutput)
  );
}

/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): read-only numbers for the Habits and
 * Analytics pages and the `plan_list_habits` / `plan_stats` tools. Everything is read with a few SQL queries
 * (habits by the `planner_tasks_repeat` index, history by task and day), never by parsing every task.
 */

import type { DatabaseSync } from "node:sqlite";
import type { PlannerDraftState, PlannerHabitEntry, PlannerTask, TaskDraft } from "@openbot/contracts/planner";
import {
  type HabitStats,
  habitAnchor,
  habitMonthRange,
  habitOccurrences,
  habitShiftMonth,
  habitSince,
  habitStats,
  habitWeekday,
  type PlannerBotOutput,
  type PlannerHabit,
  type PlannerHabitHistory,
  type PlannerHabitHistoryQuery,
  type PlannerHabitList,
  type PlannerHabitListQuery,
  type PlannerMonthStats,
  type PlannerStatDay,
  type PlannerStatValue,
  plannerStatDelta,
} from "@openbot/contracts/planner-habits";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { parsePlannerRow, plannerFail } from "./planner-ops";
import { readHabitEntries, readHabitLogs } from "./planner-repeat";

const HABIT_WHERE = "json_extract(item_json, '$.repeat') IS NOT NULL";

function taskRow(json: unknown): PlannerTask {
  const item = parsePlannerRow("task", json);
  if (!("status" in item)) throw plannerFail("invalid", "A planner task row is damaged.");
  return item;
}

/** Every habit (repeating task) not in the trash, done ones too. */
function readHabitTasks(db: DatabaseSync): PlannerTask[] {
  return db
    .prepare(
      `SELECT item_json FROM planner_tasks WHERE ${HABIT_WHERE} AND trashed_at IS NULL ORDER BY sort_order, task_id`,
    )
    .all()
    .map((row) => taskRow(row.item_json));
}

/** The Habits page: each habit with its streak, best, month rate, seven dots and state, sorted by state. */
export function plannerHabits(db: DatabaseSync, today: string, query: PlannerHabitListQuery = {}): PlannerHabitList {
  const ids = query.ids ? new Set(query.ids) : null;
  const tag = query.tag?.toLowerCase();
  const tasks = readHabitTasks(db).filter(
    (task) =>
      (ids === null || ids.has(task.id)) &&
      (tag === undefined || task.tags.some((entry) => entry.toLowerCase() === tag)),
  );
  const logs = readHabitLogs(
    db,
    tasks.map((task) => task.id),
  );
  const habits: PlannerHabit[] = [];
  let dueToday = 0;
  let doneToday = 0;
  for (const task of tasks) {
    const stats = habitStats(task, logs.get(task.id) ?? [], today);
    if (stats.state === "ended" && query.includeEnded === false) continue;
    if (stats.state === "overdue" || stats.state === "due") dueToday += 1;
    if (stats.doneToday) doneToday += 1;
    habits.push({ task, stats });
  }
  // By day (a habit done today stays among today's, so a tick never moves its row), finished ones last.
  const day = (habit: PlannerHabit) => (habit.stats.doneToday ? today : (habit.stats.next ?? "9999"));
  habits.sort(
    (left, right) =>
      Number(left.stats.state === "ended") - Number(right.stats.state === "ended") ||
      day(left).localeCompare(day(right)) ||
      left.task.order - right.task.order,
  );
  return { today, habits, dueToday, doneToday };
}

export function plannerHabitHistory(db: DatabaseSync, query: PlannerHabitHistoryQuery): PlannerHabitHistory {
  return { ...query, entries: readHabitEntries(db, query.id, query.from, query.to) };
}

/* ---------- local days of stored instants ---------- */

/** Turns ISO instants into local dates; the zone's offset is looked up once per hour of time. */
export function localDayReader(timezone?: string): (iso: string) => string {
  const offsets = new Map<string, number>();
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    format = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hourCycle: "h23" });
  }
  const offsetOf = (hourMs: number): number => {
    const parts = Object.fromEntries(format.formatToParts(new Date(hourMs)).map((part) => [part.type, part.value]));
    const wall = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour) % 24,
      Number(parts.minute),
    );
    return wall - hourMs;
  };
  return (iso) => {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return iso.slice(0, 10);
    const hour = Math.floor(ms / 3_600_000) * 3_600_000;
    const key = String(hour);
    let offset = offsets.get(key);
    if (offset === undefined) {
      offset = offsetOf(hour);
      if (offsets.size > 20_000) offsets.clear();
      offsets.set(key, offset);
    }
    return new Date(ms + offset).toISOString().slice(0, 10);
  };
}

/* ---------- month stats ---------- */

interface MonthCounts {
  created: number;
  completed: number;
  completedDue: number;
  onTime: number;
  events: number;
  notes: number;
  habitDue: number;
  habitDone: number;
}

interface TaskFacts {
  created: string;
  completed: string | null;
  due: string | null;
}

function emptyCounts(): MonthCounts {
  return { created: 0, completed: 0, completedDue: 0, onTime: 0, events: 0, notes: 0, habitDue: 0, habitDone: 0 };
}

function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

function tile(
  key: PlannerStatValue["key"],
  unit: PlannerStatValue["unit"],
  value: number | null,
  previous: number | null,
): PlannerStatValue {
  return { key, unit, value, previous, delta: plannerStatDelta(value, previous) };
}

function opsOf(op: unknown): { kind: string; id?: string; done?: boolean }[] {
  if (!isDynamicRecord(op)) return [];
  const record = op;
  if (record.kind === "batch" && Array.isArray(record.ops)) return record.ops.flatMap(opsOf);
  return [
    {
      kind: String(record.kind),
      ...(isString(record.id) ? { id: record.id } : {}),
      ...(typeof record.done === "boolean" ? { done: record.done } : {}),
    },
  ];
}

const OPEN_DRAFTS: ReadonlySet<PlannerDraftState> = new Set(["queued", "running", "ready"]);

/**
 * One month of the planner: tiles with the change against last month (tasks created and completed, done on
 * time, events, notes, habit rate), each day's activity, highlights, and each bot's output (tasks closed and
 * habits ticked from the journal; analyses and drafts accepted, discarded or open from the `/task` drafts).
 * `today` caps the current month; a later month counts nothing yet.
 */
export function plannerMonthStats(
  db: DatabaseSync,
  month: string,
  today: string,
  timezone?: string,
): PlannerMonthStats {
  const current = habitMonthRange(month);
  const before = habitMonthRange(habitShiftMonth(month, -1));
  const through = current.to < today ? current.to : today;
  const localDay = localDayReader(timezone);
  const counts = { current: emptyCounts(), previous: emptyCounts() };
  const dayIndex = new Map<string, PlannerStatDay>();
  const days: PlannerStatDay[] = [];
  for (let date = current.from; date <= current.to; ) {
    const entry: PlannerStatDay = { date, created: 0, completed: 0, habits: 0, events: 0 };
    days.push(entry);
    dayIndex.set(date, entry);
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    date = next.toISOString().slice(0, 10);
  }
  const bucket = (date: string): MonthCounts | null =>
    date >= current.from && date <= through
      ? counts.current
      : date >= before.from && date <= before.to
        ? counts.previous
        : null;
  // Instants are stored in UTC: read a day around the two months so every local day is in.
  const low = new Date(Date.parse(`${before.from}T00:00:00.000Z`) - 86_400_000).toISOString();
  const high = new Date(Date.parse(`${current.to}T00:00:00.000Z`) + 2 * 86_400_000).toISOString();

  const facts = db
    .prepare(
      `SELECT json_extract(item_json, '$.createdAt') AS created, json_extract(item_json, '$.completedAt') AS completed,
         status, due_date FROM planner_tasks WHERE trashed_at IS NULL
         AND (json_extract(item_json, '$.createdAt') BETWEEN ? AND ? OR json_extract(item_json, '$.completedAt') BETWEEN ? AND ?)`,
    )
    .all(low, high, low, high)
    .map(
      (row): TaskFacts => ({
        created: String(row.created),
        completed: row.status === "done" && isString(row.completed) ? row.completed : null,
        due: isString(row.due_date) ? row.due_date : null,
      }),
    );
  for (const task of facts) {
    const createdDay = localDay(task.created);
    const created = bucket(createdDay);
    if (created) created.created += 1;
    if (created === counts.current) {
      const day = dayIndex.get(createdDay);
      if (day) day.created += 1;
    }
    if (task.completed === null) continue;
    const completedDay = localDay(task.completed);
    const completed = bucket(completedDay);
    if (!completed) continue;
    completed.completed += 1;
    if (task.due !== null) {
      completed.completedDue += 1;
      if (completedDay <= task.due) completed.onTime += 1;
    }
    if (completed === counts.current) {
      const day = dayIndex.get(completedDay);
      if (day) day.completed += 1;
    }
  }

  for (const row of db
    .prepare("SELECT start_at FROM planner_events WHERE trashed_at IS NULL AND start_at >= ? AND start_at <= ?")
    .all(before.from, `${current.to}T23:59`)) {
    const date = String(row.start_at).slice(0, 10);
    const target = bucket(date);
    if (!target) continue;
    target.events += 1;
    if (target === counts.current) {
      const day = dayIndex.get(date);
      if (day) day.events += 1;
    }
  }

  for (const row of db
    .prepare(
      "SELECT json_extract(item_json, '$.createdAt') AS created FROM planner_notes WHERE trashed_at IS NULL AND json_extract(item_json, '$.createdAt') BETWEEN ? AND ?",
    )
    .all(low, high)) {
    const target = bucket(localDay(String(row.created)));
    if (target) target.notes += 1;
  }

  // Habits: due days and done days per month, check-ins per day, and the best of them.
  const habits = readHabitTasks(db);
  const habitIds = new Set(habits.map((habit) => habit.id));
  const logs = readHabitLogs(
    db,
    habits.map((habit) => habit.id),
    before.from,
    through < before.to ? before.to : through,
  );
  let bestHabit: PlannerMonthStats["highlights"]["bestHabit"] = null;
  for (const habit of habits) {
    const rule = habit.repeat;
    if (!rule) continue;
    const anchor = habitAnchor(habit);
    const since = habitSince(habit);
    const entries: readonly PlannerHabitEntry[] = logs.get(habit.id) ?? [];
    const done = new Set(entries.map((entry) => entry.date));
    for (const entry of entries) {
      const day = dayIndex.get(entry.date);
      if (day && entry.date <= through) day.habits += 1;
    }
    for (const [range, target, last] of [
      [current, counts.current, through],
      [before, counts.previous, before.to],
    ] as const) {
      const from = range.from > since ? range.from : since;
      let due = 0;
      let hit = 0;
      for (const date of from <= last ? habitOccurrences(rule, anchor, from, last) : []) {
        const isDone = done.has(date);
        if (date === today && !isDone) continue;
        due += 1;
        if (isDone) hit += 1;
      }
      target.habitDue += due;
      target.habitDone += hit;
      if (target === counts.current && due > 0) {
        const rate = Math.round((hit / due) * 100);
        if (!bestHabit || rate > bestHabit.percent) bestHabit = { taskId: habit.id, title: habit.title, percent: rate };
      }
    }
  }
  let bestStreak: PlannerMonthStats["highlights"]["bestStreak"] = null;
  if (habits.length > 0) {
    const full = readHabitLogs(
      db,
      habits.map((habit) => habit.id),
      "0000-00-00",
      through,
    );
    for (const habit of habits) {
      const stats: HabitStats = habitStats(habit, full.get(habit.id) ?? [], through < today ? through : today);
      const streak = through < today ? stats.best : stats.streak;
      if (streak > 0 && (!bestStreak || streak > bestStreak.streak))
        bestStreak = { taskId: habit.id, title: habit.title, streak };
    }
  }

  // Bots: closed tasks and ticked habits from the journal (undone changes left out), drafts from the tasks.
  const bots = new Map<string, PlannerBotOutput>();
  const bot = (agentId: string): PlannerBotOutput => {
    const known = bots.get(agentId);
    if (known) return known;
    const created: PlannerBotOutput = {
      agentId,
      tasksClosed: 0,
      habitsTicked: 0,
      analysesRun: 0,
      draftsAccepted: 0,
      draftsDiscarded: 0,
      draftsOpen: 0,
    };
    bots.set(agentId, created);
    return created;
  };
  const inMonth = (iso: string | undefined) => {
    if (iso === undefined) return false;
    const date = localDay(iso);
    return date >= current.from && date <= through;
  };
  for (const row of db
    .prepare(
      `SELECT agent_id, at, change_json FROM planner_changes
       WHERE actor_kind = 'agent' AND undone_by IS NULL AND undoes IS NULL AND at >= ? AND at <= ?`,
    )
    .all(low, high)) {
    if (!isString(row.agent_id) || !inMonth(String(row.at))) continue;
    let change: { op?: unknown };
    try {
      change = JSON.parse(String(row.change_json));
    } catch {
      continue;
    }
    for (const op of opsOf(change.op)) {
      if (op.kind === "habit" && op.done) bot(row.agent_id).habitsTicked += 1;
      else if (op.kind === "complete" && op.done && op.id !== undefined) {
        if (habitIds.has(op.id)) bot(row.agent_id).habitsTicked += 1;
        else bot(row.agent_id).tasksClosed += 1;
      }
    }
  }
  for (const row of db
    .prepare(
      "SELECT json_extract(item_json, '$.drafts') AS drafts FROM planner_tasks WHERE json_array_length(item_json, '$.drafts') > 0",
    )
    .all()) {
    let drafts: TaskDraft[];
    try {
      drafts = JSON.parse(String(row.drafts));
    } catch {
      continue;
    }
    for (const draft of drafts) {
      if (draft.kind === "analysis") {
        if (inMonth(draft.startedAt)) bot(draft.agentId).analysesRun += 1;
        continue;
      }
      if (draft.state === "accepted" && inMonth(draft.finishedAt ?? draft.startedAt))
        bot(draft.agentId).draftsAccepted += 1;
      else if (draft.state === "discarded" && inMonth(draft.finishedAt ?? draft.startedAt))
        bot(draft.agentId).draftsDiscarded += 1;
      else if (OPEN_DRAFTS.has(draft.state) && inMonth(draft.startedAt)) bot(draft.agentId).draftsOpen += 1;
    }
  }

  // Highlights.
  let busiestDay: PlannerMonthStats["highlights"]["busiestDay"] = null;
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const day of days) {
    if (day.date > through) break;
    const count = day.completed + day.habits;
    weekdays[habitWeekday(day.date)] = (weekdays[habitWeekday(day.date)] ?? 0) + count;
    if (count > 0 && (!busiestDay || count > busiestDay.count)) busiestDay = { date: day.date, count };
  }
  let bestWeekday: PlannerMonthStats["highlights"]["bestWeekday"] = null;
  for (const [weekday, count] of weekdays.entries())
    if (count > 0 && (!bestWeekday || count > bestWeekday.count)) bestWeekday = { weekday, count };

  const { current: now, previous: then } = counts;
  const hadPrevious = before.to < today;
  const previous = (value: number | null) => (hadPrevious ? value : null);
  return {
    month,
    from: current.from,
    to: current.to,
    through,
    tiles: [
      tile("tasksCreated", "count", now.created, previous(then.created)),
      tile("tasksCompleted", "count", now.completed, previous(then.completed)),
      tile(
        "doneOnTime",
        "percent",
        percent(now.onTime, now.completedDue),
        previous(percent(then.onTime, then.completedDue)),
      ),
      tile("events", "count", now.events, previous(then.events)),
      tile("notesCreated", "count", now.notes, previous(then.notes)),
      tile(
        "habitRate",
        "percent",
        percent(now.habitDone, now.habitDue),
        previous(percent(then.habitDone, then.habitDue)),
      ),
    ],
    days,
    highlights: { busiestDay, bestWeekday, bestStreak, bestHabit },
    bots: [...bots.values()]
      .filter(
        (entry) =>
          entry.tasksClosed +
            entry.habitsTicked +
            entry.analysesRun +
            entry.draftsAccepted +
            entry.draftsDiscarded +
            entry.draftsOpen >
          0,
      )
      .sort(
        (left, right) =>
          right.tasksClosed + right.draftsAccepted - (left.tasksClosed + left.draftsAccepted) ||
          left.agentId.localeCompare(right.agentId),
      ),
  };
}

/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): what checking off a repeating task does.
 * `PlannerWrite` calls these inside `PlannerStore.apply`, so every tick, back-fill and roll-forward is one
 * journaled change that one undo takes back (the task and its history rows together).
 *
 * - Ticking the due day logs it and moves the task to its next day (a weekday habit done on Friday moves to
 *   Monday). A habit overdue from an earlier day logs today when today is one of its days, else logs its own
 *   day as late (a late check-off starts a new streak at 1).
 * - When it reaches `count` completions or no day is left before `until`, the last tick completes it for good.
 * - Unticking takes back today's (or the latest) check-off and moves the task back to that day.
 * - Back-filling a day logs it on time; the task moves on only if that day is its due day or later.
 */

import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { PlannerHabitEntry, PlannerTask } from "@openbot/contracts/planner";
import { habitAnchor, habitNextOccurrence, habitOccursOn } from "@openbot/contracts/planner-habits";
import { plannerFail } from "./planner-errors";

type LogRow = NonNullable<ReturnType<StatementSync["get"]>>;

function entryOf(row: LogRow): PlannerHabitEntry {
  return {
    date: String(row.day),
    at: String(row.done_at),
    ...(row.late === 1 ? { late: true } : {}),
    ...(typeof row.agent_id === "string" ? { agentId: row.agent_id } : {}),
  };
}

export function readHabitEntry(db: DatabaseSync, taskId: string, date: string): PlannerHabitEntry | null {
  const row = db
    .prepare("SELECT day, done_at, late, agent_id FROM planner_habit_log WHERE task_id = ? AND day = ?")
    .get(taskId, date);
  return row ? entryOf(row) : null;
}

/** A habit's history, oldest first; `from`/`to` bound it (both included). */
export function readHabitEntries(db: DatabaseSync, taskId: string, from?: string, to?: string): PlannerHabitEntry[] {
  return db
    .prepare(
      "SELECT day, done_at, late, agent_id FROM planner_habit_log WHERE task_id = ? AND day >= ? AND day <= ? ORDER BY day",
    )
    .all(taskId, from ?? "0000-00-00", to ?? "9999-99-99")
    .map(entryOf);
}

/** Every history row of these habits, grouped by task (one query, for the Habits page and the stats). */
export function readHabitLogs(
  db: DatabaseSync,
  taskIds: readonly string[],
  from = "0000-00-00",
  to = "9999-99-99",
): Map<string, PlannerHabitEntry[]> {
  const logs = new Map<string, PlannerHabitEntry[]>(taskIds.map((id) => [id, []]));
  if (taskIds.length === 0) return logs;
  const statement = db.prepare(
    "SELECT task_id, day, done_at, late, agent_id FROM planner_habit_log WHERE task_id = ? AND day >= ? AND day <= ? ORDER BY day",
  );
  for (const id of taskIds) {
    logs.set(id, statement.all(id, from, to).map(entryOf));
  }
  return logs;
}

export function writeHabitEntry(db: DatabaseSync, taskId: string, entry: PlannerHabitEntry): void {
  db.prepare(
    `INSERT INTO planner_habit_log (task_id, day, done_at, late, agent_id) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(task_id, day) DO UPDATE SET done_at = excluded.done_at, late = excluded.late, agent_id = excluded.agent_id`,
  ).run(taskId, entry.date, entry.at, entry.late ? 1 : 0, entry.agentId ?? null);
}

export function deleteHabitEntry(db: DatabaseSync, taskId: string, date: string): void {
  db.prepare("DELETE FROM planner_habit_log WHERE task_id = ? AND day = ?").run(taskId, date);
}

export function habitDays(db: DatabaseSync, taskId: string): string[] {
  return db
    .prepare("SELECT day FROM planner_habit_log WHERE task_id = ? ORDER BY day")
    .all(taskId)
    .map((row) => String(row.day));
}

/** How `PlannerWrite` reads and writes one habit's history (it records the rows before, for the inverse). */
export interface HabitLog {
  get(date: string): PlannerHabitEntry | null;
  set(entry: PlannerHabitEntry): void;
  unset(date: string): void;
  count(): number;
  /** The latest checked-off day on or before `date`. */
  latest(onOrBefore: string): PlannerHabitEntry | null;
}

export interface HabitWriteContext {
  today: string;
  at: string;
  agentId?: string | undefined;
}

function finished(task: PlannerTask, at: string): PlannerTask {
  return { ...task, status: "done", completedAt: at, updatedAt: at };
}

/** The task after its day `date` was done: on to the next day, or completed when the rule has ended. */
function rollForward(task: PlannerTask, log: HabitLog, from: string, at: string): PlannerTask {
  const rule = task.repeat;
  if (!rule) return task;
  if (rule.count !== undefined && log.count() >= rule.count) return finished(task, at);
  const next = habitNextOccurrence(rule, habitAnchor(task), from);
  if (next === null) return finished(task, at);
  const status = task.status === "inbox" || task.status === "waiting" ? "todo" : task.status;
  return { ...task, status, due: { ...task.due, date: next }, updatedAt: at };
}

/** Check off a habit's current day (the checkbox, `plan_complete_task`). */
export function tickHabit(task: PlannerTask, log: HabitLog, context: HabitWriteContext): PlannerTask {
  const rule = task.repeat;
  if (!rule) return task;
  const { today, at } = context;
  const due = task.due?.date ?? today;
  if (due > today)
    throw plannerFail("refused", `"${task.title}" is next due on ${due}. A habit is checked off from its day.`);
  const onTime = due === today || habitOccursOn(rule, habitAnchor(task), today);
  const date = onTime ? today : due;
  if (!log.get(date))
    log.set({
      date,
      at,
      ...(onTime ? {} : { late: true }),
      ...(context.agentId ? { agentId: context.agentId } : {}),
    });
  return rollForward(task, log, today, at);
}

/** Take back the latest check-off (on or before today) and put the habit back on that day. */
export function untickHabit(task: PlannerTask, log: HabitLog, context: HabitWriteContext): PlannerTask {
  const { today, at } = context;
  const latest = log.latest(today);
  const reopened: PlannerTask =
    task.status === "done" || task.status === "cancelled" ? { ...task, status: "todo", updatedAt: at } : task;
  if (task.status === "done") Reflect.deleteProperty(reopened, "completedAt");
  if (!latest) return reopened;
  log.unset(latest.date);
  const due = reopened.due?.date;
  return due === undefined || latest.date < due || reopened !== task
    ? { ...reopened, due: { ...reopened.due, date: latest.date }, updatedAt: at }
    : reopened;
}

/** Tick or untick one day (the history strip; back-fill). Days after today cannot be ticked. */
export function markHabitDay(
  task: PlannerTask,
  log: HabitLog,
  date: string,
  done: boolean,
  context: HabitWriteContext,
): PlannerTask {
  const { today, at } = context;
  if (date > today) throw plannerFail("refused", `${date} has not come yet. Only past days and today can be ticked.`);
  if (done) {
    if (log.get(date)) return task;
    log.set({ date, at, ...(context.agentId ? { agentId: context.agentId } : {}) });
    const due = task.due?.date;
    if (task.status === "done" || task.status === "cancelled") return { ...task, updatedAt: at };
    return due === undefined || date >= due ? rollForward(task, log, date, at) : { ...task, updatedAt: at };
  }
  if (!log.get(date)) return task;
  log.unset(date);
  const due = task.due?.date;
  // Unticking today's check-off puts the habit back on today ("Done today — click to undo").
  if (date === today && due !== undefined && due > today && task.repeat && task.status !== "done")
    return { ...task, due: { ...task.due, date: today }, updatedAt: at };
  return { ...task, updatedAt: at };
}

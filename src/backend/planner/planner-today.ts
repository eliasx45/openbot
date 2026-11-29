/**
 * Fork (docs/fork/FEATURES.md #151, "Today page", WP-TODAY): carry-over, the This-week card and briefings.
 * Every write goes through `PlannerStore.apply`; "Move all" is one op, so one change and one undo step.
 */

import {
  isPlannerDate,
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerEvent,
  type PlannerItemRef,
  type PlannerOp,
  type PlannerTask,
} from "@openbot/contracts/planner";
import {
  isPlannerCarryOverTarget,
  type PlannerBriefing,
  type PlannerBriefingKind,
  type PlannerBriefingSection,
  type PlannerCarryOverInput,
  type PlannerCarryOverResult,
  type PlannerWeek,
  plannerAddDays,
  plannerItemsFence,
  plannerWeekEnd,
} from "@openbot/contracts/planner-today";
import { plannerFail } from "./planner-ops";
import type { PlannerApplyOptions, PlannerStore } from "./planner-store";

/** The most tasks one "Move all" moves. */
export const PLANNER_CARRY_OVER_MAX = 10_000;
const PAGE = PLANNER_LIMITS.page;
const WEEK_LIST = 50;
const BRIEFING_SECTION = 20;

function isOpen(task: PlannerTask): boolean {
  return task.trashedAt === undefined && task.status !== "done" && task.status !== "cancelled";
}

/** Every task a query finds, page by page, up to `max`. */
function collect(store: PlannerStore, query: Parameters<PlannerStore["listTasks"]>[0], max: number): PlannerTask[] {
  const tasks: PlannerTask[] = [];
  let cursor: string | undefined;
  do {
    const page = store.listTasks({ ...query, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
    tasks.push(...page.tasks);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined && tasks.length < max);
  return tasks.slice(0, max);
}

function carryOverTasks(store: PlannerStore, input: PlannerCarryOverInput): PlannerTask[] {
  const earlier = input.includeEarlier ?? true;
  const fits = (task: PlannerTask) => {
    const due = task.due?.date;
    return due !== undefined && (due === input.from || (earlier && due < input.from));
  };
  if (input.ids !== undefined) {
    if (input.ids.length > PLANNER_CARRY_OVER_MAX) throw plannerFail("invalid", "Too many tasks at once.");
    return [...new Set(input.ids)].map((id) => {
      const task = store.task(id);
      if (!task) throw plannerFail("missing", `No task ${id}.`);
      if (!isOpen(task) || !fits(task))
        throw plannerFail(
          "conflict",
          `Task ${id} is not an open task due on ${input.from}${earlier ? " or before" : ""}.`,
        );
      return task;
    });
  }
  const query = earlier ? { overdueOn: plannerAddDays(input.from, 1) } : { dueFrom: input.from, dueTo: input.from };
  return collect(store, query, PLANNER_CARRY_OVER_MAX).filter(fits);
}

/** One op for all of them: a move per time of day (so each task keeps its time), nested in batches of 500. */
function plannerCarryOverOp(tasks: readonly PlannerTask[], to: PlannerCarryOverInput["to"]): PlannerOp | null {
  const byTime = new Map<string, string[]>();
  for (const task of tasks) {
    if (to !== "someday" && task.due?.date === to) continue;
    const time = to === "someday" ? "" : (task.due?.time ?? "");
    byTime.set(time, [...(byTime.get(time) ?? []), task.id]);
  }
  const moves: PlannerOp[] = [];
  for (const [time, ids] of byTime)
    for (let start = 0; start < ids.length; start += PLANNER_LIMITS.ids)
      moves.push({
        kind: "move",
        ids: ids.slice(start, start + PLANNER_LIMITS.ids),
        to: { due: to === "someday" ? { period: "someday" } : { date: to, ...(time ? { time } : {}) } },
      });
  return nest(moves);
}

function nest(ops: PlannerOp[]): PlannerOp | null {
  if (ops.length === 0) return null;
  if (ops.length === 1) return ops[0] ?? null;
  if (ops.length <= PLANNER_LIMITS.batch) return { kind: "batch", ops };
  const groups: PlannerOp[] = [];
  for (let start = 0; start < ops.length; start += PLANNER_LIMITS.batch)
    groups.push({ kind: "batch", ops: ops.slice(start, start + PLANNER_LIMITS.batch) });
  return nest(groups);
}

function movedCount(op: PlannerOp): number {
  if (op.kind === "move") return op.ids.length;
  if (op.kind === "batch") return op.ops.reduce((sum, inner) => sum + movedCount(inner), 0);
  return 0;
}

/**
 * "Move all to today" (and the plate card's "Move all to tomorrow"): moves the open tasks as one change in one
 * journal group, so one ⌘Z or one `plan_undo` puts every task back.
 */
export function plannerCarryOver(
  store: PlannerStore,
  actor: PlannerActor,
  input: PlannerCarryOverInput,
  options: PlannerApplyOptions = {},
): PlannerCarryOverResult {
  if (!isPlannerDate(input.from)) throw plannerFail("invalid", "from: use YYYY-MM-DD.");
  if (!isPlannerCarryOverTarget(input.to)) throw plannerFail("invalid", 'to: use YYYY-MM-DD or "someday".');
  const op = plannerCarryOverOp(carryOverTasks(store, input), input.to);
  if (!op) return { status: "none", moved: 0 };
  const result: PlannerApplyResult = store.apply(op, actor, options);
  if (result.status === "pending") return { status: "pending", moved: 0, proposalId: result.proposal.id };
  return { status: "applied", moved: movedCount(op), changeId: result.change.id, groupId: result.change.groupId };
}

/** The This-week card for `date`: open tasks due after it until Sunday, then the undated "this week" ones. */
export function plannerWeek(store: PlannerStore, date: string): PlannerWeek {
  const from = plannerAddDays(date, 1);
  const to = plannerWeekEnd(date);
  const dated = from <= to ? store.listTasks({ dueFrom: from, dueTo: to, limit: WEEK_LIST }) : null;
  const datedCount = from <= to ? store.agendaCounts(from, to).due : 0;
  const undated = store.listTasks({ noDue: true, period: "week", limit: WEEK_LIST });
  const tasks = [...(dated?.tasks ?? []), ...undated.tasks].slice(0, WEEK_LIST);
  const total = datedCount + undated.tasks.length + (undated.next ? 1 : 0);
  return { from, to, tasks, more: Math.max(0, total - tasks.length) };
}

/* ---------- briefings ---------- */

const byPriority = (left: PlannerTask, right: PlannerTask) => right.priority - left.priority;

function taskSection(key: string, label: string, tasks: PlannerTask[], count = tasks.length): PlannerBriefingSection {
  return {
    key,
    label,
    count,
    items: [...tasks]
      .sort(byPriority)
      .slice(0, BRIEFING_SECTION)
      .map((task): PlannerItemRef => ({ entity: "task", id: task.id })),
  };
}

function eventSection(key: string, label: string, events: PlannerEvent[]): PlannerBriefingSection {
  return {
    key,
    label,
    count: events.length,
    items: events.slice(0, BRIEFING_SECTION).map((event): PlannerItemRef => ({ entity: "event", id: event.id })),
  };
}

function done(store: PlannerStore, from: string, to: string): PlannerTask[] {
  return store.listTasks({ status: ["done"], dueFrom: from, dueTo: to, limit: PAGE }).tasks;
}

function weekday(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * A briefing for `date`, ready to post: morning (events, today, left from before), evening (done today, still
 * open, tomorrow) or weekly (done this week, still open, next week). Read only.
 */
export function plannerBriefing(store: PlannerStore, kind: PlannerBriefingKind, date: string): PlannerBriefing {
  const agenda = store.agenda({ date });
  const counts = agenda.counts;
  const sections: PlannerBriefingSection[] = [];
  let heading: string;
  if (kind === "morning") {
    heading = `Good morning. ${weekday(date)}: ${counts.due} open task${counts.due === 1 ? "" : "s"} and ${counts.events} event${counts.events === 1 ? "" : "s"}.`;
    sections.push(eventSection("events", "Events", agenda.events));
    sections.push(taskSection("today", "Today", agenda.due, counts.due));
    sections.push(taskSection("overdue", "Left from before", agenda.overdue, counts.overdue));
  } else if (kind === "evening") {
    const finished = done(store, date, date);
    const tomorrow = store.agenda({ date: plannerAddDays(date, 1) });
    heading = `Evening review for ${weekday(date)}: ${counts.done} done, ${counts.due} still open.`;
    sections.push(taskSection("done", "Done today", finished, counts.done));
    sections.push(taskSection("open", "Still on your plate", agenda.due, counts.due));
    sections.push(taskSection("tomorrow", "Tomorrow", tomorrow.due, tomorrow.counts.due));
    sections.push(eventSection("tomorrow-events", "Tomorrow's events", tomorrow.events));
  } else {
    const weekEnd = plannerWeekEnd(date);
    const weekStart = plannerAddDays(weekEnd, -6);
    const week = store.agenda({ date: weekStart, days: 7 });
    const next = store.agenda({ date: plannerAddDays(weekEnd, 1), days: 7 });
    heading = `Weekly review, ${weekday(weekStart)} to ${weekday(weekEnd)}: ${week.counts.done} done, ${week.counts.due + week.counts.overdue} open.`;
    sections.push(taskSection("done", "Done this week", done(store, weekStart, weekEnd), week.counts.done));
    sections.push(
      taskSection("open", "Still open", [...week.overdue, ...week.due], week.counts.due + week.counts.overdue),
    );
    sections.push(taskSection("next-week", "Next week", next.due, next.counts.due));
    sections.push(eventSection("next-week-events", "Next week's events", next.events));
  }
  const shown = sections.filter((section) => section.count > 0);
  const lines = [heading];
  for (const section of shown) {
    const extra = section.count > section.items.length ? ` (${section.items.length} of ${section.count})` : "";
    lines.push("", `**${section.label}**${extra}`, plannerItemsFence({ items: section.items }));
  }
  if (shown.length === 0) lines.push("", "Nothing is planned.");
  return { kind, date, counts, sections: shown, message: lines.join("\n") };
}

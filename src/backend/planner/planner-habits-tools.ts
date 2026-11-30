/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits and Analytics pages' agent tools,
 * deferred (found with `tool_search`). Every user action on the pages has one:
 * - the checkbox: `plan_complete_task` (core; a habit logs the day and moves to its next day);
 * - the history strip (back-fill or untick a day): `plan_log_habit`;
 * - New habit, the repeat editor, "Repeat as habit…" and "Stop habit": `plan_set_repeat` (no id: a new habit);
 * - reading the rows and the Analytics page: `plan_list_habits`, `plan_stats`.
 * An agent ticking a habit (complete or log) waits for approval unless the user let agents tick that habit
 * (`agentCanComplete`, which only the user sets: the tools keep whatever it was). Reminders are part of the
 * rule (`remindAt`): a notification on the habit's days, no routine is made.
 *
 * No tool, on purpose: grouping, the tag filter and paging the history strip only change what the page shows.
 */

import {
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerOp,
  type PlannerRepeatRule,
  type PlannerTask,
} from "@openbot/contracts/planner";
import { type HabitStats, habitRepeatPatch, type PlannerMonthStats } from "@openbot/contracts/planner-habits";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerToolContext } from "./planner-tools";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, "Use HH:MM.");
const reason = z.string().trim().min(1).max(PLANNER_LIMITS.reason).describe("why, for the user who approves");

const ruleSchema = z.strictObject({
  every: z.enum(["day", "week", "month", "year"]),
  interval: z.number().int().min(1).max(99).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional().describe("0 Sun … 6 Sat"),
  monthDay: z.number().int().min(1).max(31).optional(),
  start: date.optional(),
  until: date.optional(),
  count: z.number().int().min(1).max(10_000).optional().describe("ends after N completions"),
  target: z.number().int().min(1).max(100_000).optional(),
  remindAt: time.optional().describe("notification time"),
});
type RuleInput = z.infer<typeof ruleSchema>;

const listSchema = z.strictObject({
  ids: z.array(plannerId).min(1).max(PLANNER_LIMITS.page).optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  includeEnded: z.boolean().optional(),
});
const statsSchema = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/u, "Use YYYY-MM.")
    .optional(),
});
const setRepeatSchema = z
  .strictObject({
    id: plannerId.optional().describe("the task; none: a new habit named title"),
    title: z.string().trim().min(1).max(PLANNER_LIMITS.title).optional(),
    rule: ruleSchema.nullable().describe("null: a plain task again"),
    reason: reason.optional(),
  })
  .refine((input) => input.id !== undefined || (input.title !== undefined && input.rule !== null), {
    message: "Give the task id, or a title and a rule for a new habit.",
  });
const logSchema = z.strictObject({
  id: plannerId,
  date,
  done: z.boolean().optional().describe("false unticks"),
  reason: reason.optional(),
});

export const PLANNER_HABITS_TOOL_DEFINITIONS = [
  {
    name: "plan_list_habits",
    description: "The user's habits (repeating tasks) with streak, best, target, month rate, next day, last 7 days.",
    shape: listSchema.shape,
  },
  {
    name: "plan_stats",
    description: "Planner stats for a month (YYYY-MM): totals vs last month, days, highlights, per-bot output.",
    shape: statsSchema.shape,
  },
  {
    name: "plan_set_repeat",
    description: "Make a task a habit, change its rule or stop it; without id, create a new habit.",
    shape: setRepeatSchema.shape,
  },
  {
    name: "plan_log_habit",
    description: "Tick or untick a past day of a habit. Ticking habits waits for approval unless the user allows it.",
    shape: logSchema.shape,
  },
] as const;

export const PLANNER_HABITS_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_HABITS_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class PlannerHabitsInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new PlannerHabitsInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

/** A tool rule as a stored rule; `agentCanComplete` stays what the user set. */
function ruleOf(input: RuleInput, current: PlannerRepeatRule | undefined): PlannerRepeatRule {
  const habit = {
    ...(input.target !== undefined ? { target: input.target } : {}),
    ...(input.remindAt !== undefined ? { remindAt: input.remindAt } : {}),
    ...(current?.habit?.agentCanComplete ? { agentCanComplete: true } : {}),
  };
  return {
    every: input.every,
    interval: input.interval ?? 1,
    ...(input.weekdays ? { weekdays: [...new Set(input.weekdays)].sort() } : {}),
    ...(input.monthDay !== undefined ? { monthDay: input.monthDay } : {}),
    ...(input.start !== undefined ? { start: input.start } : {}),
    ...(input.until !== undefined ? { until: input.until } : {}),
    ...(input.count !== undefined ? { count: input.count } : {}),
    ...(Object.keys(habit).length > 0 ? { habit } : {}),
  };
}

const DOT = { done: "●", missed: "○", upcoming: "◌", off: "·" } as const;

function habitRow(task: PlannerTask, stats: HabitStats) {
  return {
    id: task.id,
    title: task.title,
    rule: stats.rule,
    state: stats.state,
    next: stats.next,
    time: task.due?.time ?? null,
    streak: stats.streak,
    best: stats.best,
    total: stats.total,
    target: stats.target,
    monthRate: stats.month.percent,
    doneToday: stats.doneToday,
    last7: stats.dots.map((dot) => DOT[dot.state]).join(""),
    tags: task.tags,
    agentCanComplete: task.repeat?.habit?.agentCanComplete === true,
    remindAt: task.repeat?.habit?.remindAt ?? null,
  };
}

type WriteReply =
  | { status: "pending"; proposalId: string; reason: string; next: string }
  | {
      status: "done";
      changeId: string;
      habit: ReturnType<typeof habitRow> | null;
      task: { id: string; title: string };
    };

function writeReply(planner: PlannerStore, result: PlannerApplyResult, id: string): WriteReply {
  if (result.status === "pending")
    return {
      status: "pending",
      proposalId: result.proposal.id,
      reason: result.proposal.reason,
      next: "The user approves or rejects it in the planner. Do not propose it again.",
    };
  const habit = planner.habits({ ids: [id] }).habits[0];
  const task = planner.task(id);
  return {
    status: "done",
    changeId: result.change.id,
    habit: habit ? habitRow(habit.task, habit.stats) : null,
    task: { id, title: task?.title ?? "" },
  };
}

type HabitsReply =
  | { today: string; dueToday: number; doneToday: number; habits: ReturnType<typeof habitRow>[]; legend: string }
  | PlannerMonthStats
  | WriteReply;

function runTool(tool: string, args: unknown, context: PlannerToolContext & { planner: PlannerStore }): HabitsReply {
  const { planner, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const today = planner.today(context.timezone);
  switch (tool) {
    case "plan_list_habits": {
      const input = parse(listSchema, args);
      const list = planner.habits(
        { ids: input.ids, tag: input.tag, includeEnded: input.includeEnded ?? true },
        context.timezone,
      );
      return {
        today: list.today,
        dueToday: list.dueToday,
        doneToday: list.doneToday,
        habits: list.habits.map((habit) => habitRow(habit.task, habit.stats)),
        legend: "last7, oldest first: ● done, ○ missed, ◌ due today, · not a habit day",
      };
    }
    case "plan_stats":
      return planner.stats(parse(statsSchema, args), context.timezone);
    case "plan_set_repeat": {
      const input = parse(setRepeatSchema, args);
      if (input.id === undefined) return createHabit(planner, actor, input.title ?? "", input.rule, today);
      const task = planner.task(input.id);
      if (!task) throw new PlannerHabitsInputError(`No task ${input.id}.`);
      const rule = input.rule === null ? null : ruleOf(input.rule, task.repeat);
      const patch = habitRepeatPatch(task, rule, today);
      if (rule && !patch.due && !task.due?.date)
        throw new PlannerHabitsInputError("This rule has no day left to start on.");
      const result = planner.apply(
        { kind: "update", entity: "task", id: task.id, patch },
        actor,
        input.reason ? { reason: input.reason } : {},
      );
      return writeReply(planner, result, task.id);
    }
    case "plan_log_habit": {
      const input = parse(logSchema, args);
      const task = planner.task(input.id);
      if (!task?.repeat) throw new PlannerHabitsInputError(`No habit ${input.id}.`);
      const result = planner.apply(
        { kind: "habit", id: task.id, date: input.date, done: input.done ?? true },
        actor,
        input.reason ? { reason: input.reason } : {},
      );
      return writeReply(planner, result, task.id);
    }
    default:
      throw new PlannerHabitsInputError(`Unknown planner tool ${tool}.`);
  }
}

function createHabit(
  planner: PlannerStore,
  actor: PlannerActor,
  title: string,
  input: RuleInput | null,
  today: string,
): WriteReply {
  if (input === null) throw new PlannerHabitsInputError("A new habit needs a rule.");
  const draft = { repeat: undefined, due: undefined, status: "todo" as const, createdAt: `${today}T00:00:00.000Z` };
  const patch = habitRepeatPatch(draft, ruleOf(input, undefined), today);
  if (!patch.repeat || !patch.due?.date) throw new PlannerHabitsInputError("This rule has no day left to start on.");
  const op: PlannerOp = {
    kind: "create",
    entity: "task",
    item: { title, status: "todo", repeat: patch.repeat, due: { date: patch.due.date } },
  };
  const result = planner.apply(op, actor);
  return writeReply(planner, result, result.status === "applied" ? (result.refs[0]?.id ?? "") : "");
}

export const handlePlannerHabitsTool = Effect.fn("PlannerHabitsTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_HABITS_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof PlannerHabitsInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});

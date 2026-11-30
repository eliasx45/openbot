import {
  PLANNER_LIMITS,
  PLANNER_SOURCES,
  type PlannerActor,
  type PlannerOp,
  type PlannerTask,
} from "@openbot/contracts/planner";
import { plainTextNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  PLANNER_TASK_GROUP_BYS,
  PLANNER_TASK_SHOWS,
  PLANNER_TASK_SORTS,
  PLANNER_USER_OWNER,
  type PlannerTaskGroup,
  parsePlannerGroupKey,
  plannerAddDays,
  plannerDropOp,
  plannerGroupKeyFromWords,
  plannerSubtaskCount,
  plannerSubtaskOp,
  plannerTaskBot,
  plannerTaskGroups,
  plannerTaskIndex,
} from "@openbot/contracts/planner-task-groups";
import { z } from "zod";
import { appendToNote, rewriteNote } from "./planner-notes";
import { plannerFail, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";

const MAX_TASKS = 20_000;
const person = z.string().min(1).max(128).describe('"me" (you), "user" (no bot), or an agent id');
const priority = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

export const plannerGroupKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .describe(
    'A Tasks page group: "inbox", "today", "tomorrow", a YYYY-MM-DD day, "this week", "someday", "waiting", "done", "in progress", "todo", "bot:<agentId>", or a group key from plan_task_groups such as "priority:3" or "tag:work"',
  );

const taskGroupsSchema = z.strictObject({
  groupBy: z.enum(PLANNER_TASK_GROUP_BYS).optional().describe("default date, as the Tasks page"),
  sort: z.enum(PLANNER_TASK_SORTS).optional(),
  show: z.enum(PLANNER_TASK_SHOWS).optional(),
  priority: z.array(priority).max(4).optional(),
  tags: z.array(z.string().min(1).max(PLANNER_LIMITS.tag)).max(20).optional(),
  owners: z.array(person).max(20).optional().describe("owner bots to keep"),
  sources: z.array(z.enum(PLANNER_SOURCES)).max(PLANNER_SOURCES.length).optional(),
  includeDone: z.boolean().optional(),
  text: z.string().max(200).optional(),
  emptyGroups: z.boolean().optional().describe("true: also the empty board columns"),
  perGroup: z.number().int().min(0).max(PLANNER_LIMITS.page).optional().describe("tasks listed per group, default 20"),
});

const subtaskSchema = z.strictObject({
  ids: z.array(plannerId).min(1).max(PLANNER_LIMITS.ids),
  parentId: plannerId.nullable().describe("null makes them top-level tasks again"),
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});

export const PLANNER_TASKS_TOOL_DEFINITIONS = [
  {
    name: "plan_task_groups",
    description:
      "The user's planner tasks grouped and filtered as the Tasks page shows them (by date, status, owner bot, priority, tag or draft state), with counts and each day's done/total.",
    shape: taskGroupsSchema.shape,
  },
  {
    name: "plan_subtask",
    description:
      "Make planner tasks subtasks of another task, as dropping a row on a row in the Tasks table does, or top-level again. Changing several tasks waits for the user's approval.",
    shape: subtaskSchema.shape,
  },
] as const;

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw plannerFail(
      "invalid",
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

function plannerAllTasks(planner: PlannerStore): PlannerTask[] {
  const tasks: PlannerTask[] = [];
  let cursor: string | undefined;
  do {
    const page = planner.listTasks({ includeDone: true, limit: PLANNER_LIMITS.page, cursor });
    tasks.push(...page.tasks);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined && tasks.length < MAX_TASKS);
  return tasks;
}

function readTasks(planner: PlannerStore, ids: readonly string[]): PlannerTask[] {
  return ids.map((id) => {
    const task = planner.task(id);
    if (!task) throw plannerFail("missing", `No task ${id}.`);
    return task;
  });
}

export function plannerGroupMoveOp(
  planner: PlannerStore,
  ids: readonly string[],
  group: string,
  today: string,
): PlannerOp {
  const key = plannerGroupKeyFromWords(group, today);
  if (!key) throw plannerFail("invalid", `Unknown group "${group}".`);
  const { kind } = parsePlannerGroupKey(key);
  if (kind === "overdue" || kind === "draft" || kind === "all")
    throw plannerFail("invalid", `Tasks cannot be moved to the ${kind} group.`);
  const op = plannerDropOp(readTasks(planner, ids), key, { today });
  if (!op) throw plannerFail("invalid", "The tasks are in that group already.");
  return op;
}

export const PLANNER_TASK_NOTES_MODES = ["append", "replace"] as const;

export function plannerBlockNoteOps(
  planner: PlannerStore,
  taskId: string,
  notes: string | null,
  mode: (typeof PLANNER_TASK_NOTES_MODES)[number],
  today: string,
): { ops: PlannerOp[]; requireApproval: boolean } | null {
  const noteId = planner.task(taskId)?.noteId;
  const note = noteId ? planner.note({ id: noteId }) : null;
  if (!note) return null;
  const context = { today, taskId, ...(note.date ? { date: note.date } : {}) };
  if (mode === "append" && notes !== null) {
    if (notes.trim() === "") return { ops: [], requireApproval: false };
    const added = appendToNote(note, plainTextNoteMarkdown(notes), context);
    const patch =
      added.tags.join("\n") === note.tags.join("\n")
        ? { bodyMd: added.bodyMd }
        : { bodyMd: added.bodyMd, tags: added.tags };
    return { ops: [...added.ops, { kind: "update", entity: "note", id: note.id, patch }], requireApproval: false };
  }
  const rewritten = rewriteNote(note, notes === null ? "" : plainTextNoteMarkdown(notes), context);
  return {
    ops: [
      ...rewritten.ops,
      { kind: "update", entity: "note", id: note.id, patch: { bodyMd: rewritten.bodyMd, tags: rewritten.tags } },
    ],
    requireApproval: true,
  };
}

function groupLabel(group: PlannerTaskGroup, today: string): string {
  const { kind, value } = group;
  if (kind === "day" && value === today) return "Today";
  if (kind === "day" && value === plannerAddDays(today, 1)) return "Tomorrow";
  if (kind === "day" || kind === "week" || kind === "month") return `${kind} ${value ?? ""}`;
  if (kind === "owner") return value === PLANNER_USER_OWNER ? "No bot" : `Bot ${value ?? ""}`;
  if (kind === "priority") return ["None", "Low", "Medium", "High"][Number(value)] ?? "None";
  if (kind === "tag") return value ? `#${value}` : "No tag";
  if (value) return `${kind} ${value}`;
  return kind[0]?.toUpperCase() + kind.slice(1);
}

function taskSummary(task: PlannerTask, subtasks: { done: number; total: number } | null) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    ...(task.due ? { due: task.due } : {}),
    ...(task.waitUntil ? { waitUntil: task.waitUntil } : {}),
    ...(task.tags.length > 0 ? { tags: task.tags } : {}),
    bot: plannerTaskBot(task),
    ...(subtasks ? { subtasks: `${subtasks.done}/${subtasks.total}` } : {}),
  };
}

interface PlannerTasksToolContext<Reply> {
  planner: PlannerStore;
  agentId: string;
  actor: PlannerActor;
  today: string;
  apply: (op: PlannerOp, reason?: string) => Reply;
}

export interface PlannerTaskGroupsReply {
  today: string;
  groups: {
    key: string;
    label: string;
    count: number;
    progress?: string;
    tasks: ReturnType<typeof taskSummary>[];
    more: number;
  }[];
}

export function runPlannerTasksTool<Reply>(
  tool: string,
  args: unknown,
  context: PlannerTasksToolContext<Reply>,
): PlannerTaskGroupsReply | Reply | undefined {
  const who = (value: string) => (value === "me" ? context.agentId : value);
  switch (tool) {
    case "plan_task_groups": {
      const input = parse(taskGroupsSchema, args);
      const tasks = plannerAllTasks(context.planner);
      const index = plannerTaskIndex(tasks);
      const bots = [...new Set(tasks.map(plannerTaskBot).filter((bot): bot is string => bot !== null))];
      const groups = plannerTaskGroups(
        tasks,
        {
          ...DEFAULT_PLANNER_TASK_FILTER,
          show: input.show ?? "all",
          priorities: input.priority ?? [],
          tags: input.tags ?? [],
          owners: (input.owners ?? []).map(who),
          sources: input.sources ?? [],
          includeDone: input.includeDone ?? true,
          text: input.text ?? "",
        },
        {
          groupBy: input.groupBy ?? "date",
          sort: input.sort ?? "manual",
          today: context.today,
          bots,
          fixedColumns: input.emptyGroups ?? false,
        },
        index,
      );
      const perGroup = input.perGroup ?? 20;
      const reply: PlannerTaskGroupsReply = {
        today: context.today,
        groups: groups.map((group) => ({
          key: group.key,
          label: groupLabel(group, context.today),
          count: group.tasks.length,
          ...(group.progress ? { progress: `${group.progress.done}/${group.progress.total}` } : {}),
          tasks: group.tasks.slice(0, perGroup).map((task) => taskSummary(task, plannerSubtaskCount(index, task.id))),
          more: Math.max(0, group.tasks.length - perGroup),
        })),
      };
      return reply;
    }
    case "plan_subtask": {
      const input = parse(subtaskSchema, args);
      if (input.parentId !== null && !context.planner.task(input.parentId))
        throw plannerFail("missing", `No task ${input.parentId}.`);
      const op = plannerSubtaskOp(readTasks(context.planner, input.ids), input.parentId);
      if (!op) throw plannerFail("invalid", "The tasks are there already.");
      return context.apply(op, input.reason);
    }
    default:
      return undefined;
  }
}

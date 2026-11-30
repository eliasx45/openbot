import type { PlannerTrashItem } from "@openbot/contracts/app-undo";
import {
  PLANNER_AUTONOMY_LEVELS,
  PLANNER_ENTITIES,
  PLANNER_LIMITS,
  PLANNER_TASK_STATUSES,
  type PlannerActor,
  type PlannerAgenda,
  type PlannerApplyResult,
  type PlannerDayHours,
  type PlannerEvent,
  type PlannerEventPatch,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerLink,
  type PlannerMoveTarget,
  type PlannerOp,
  type PlannerSearchHit,
  type PlannerTaskInput,
  type PlannerTaskPage,
  type PlannerTaskPatch,
  plannerDayHours,
} from "@openbot/contracts/planner";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerDueSchema, plannerId } from "./planner-ops";
import type { PlannerFreeSlot, PlannerStore } from "./planner-store";
import {
  PLANNER_TASK_NOTES_MODES,
  PLANNER_TASKS_TOOL_DEFINITIONS,
  type PlannerTaskGroupsReply,
  plannerBlockNoteOps,
  plannerGroupKeySchema,
  plannerGroupMoveOp,
  runPlannerTasksTool,
} from "./planner-tasks-tools";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, "Use HH:MM.");
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/u, "Use YYYY-MM-DDTHH:MM, local time.");
const dateOrTime = z.union([date, dateTime]);
const title = z.string().trim().min(1).max(PLANNER_LIMITS.title);
const notes = z.string().max(PLANNER_LIMITS.text);
const status = z.enum(PLANNER_TASK_STATUSES);
const priority = z
  .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
  .describe("0 none, 1 low, 2 medium, 3 high");
const person = z.string().min(1).max(128).describe('"me" (you), "user", or an agent id');
const tags = z.array(z.string().trim().min(1).max(PLANNER_LIMITS.tag)).max(PLANNER_LIMITS.tags);
const ids = z.array(plannerId).min(1).max(PLANNER_LIMITS.ids);
const reason = z.string().trim().min(1).max(PLANNER_LIMITS.reason).describe("why, for the user who approves");

const agendaSchema = z.strictObject({
  date: date.optional().describe("first day, default today"),
  days: z.number().int().min(1).max(31).optional(),
});
const listTasksSchema = z.strictObject({
  status: z.array(status).max(6).optional(),
  includeDone: z.boolean().optional(),
  dueFrom: date.optional(),
  dueTo: date.optional(),
  overdue: z.boolean().optional(),
  noDue: z.boolean().optional(),
  owner: person.optional(),
  assignee: person.optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  parentId: plannerId.nullable().optional().describe("null: top-level tasks only"),
  text: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.page).optional(),
  cursor: z.string().max(32).optional(),
});
const createTaskSchema = z.strictObject({
  title,
  notes: notes.optional(),
  status: status.optional(),
  priority: priority.optional(),
  due: plannerDueSchema.optional(),
  durationMin: z.number().int().min(1).max(10_080).optional(),
  tags: tags.optional(),
  parentId: plannerId.optional(),
  owner: z.enum(["user", "me"]).optional().describe("default from the planner settings (the user)"),
  assignees: z.array(person).max(PLANNER_LIMITS.assignees).optional().describe("default: you"),
  autonomy: z.enum(PLANNER_AUTONOMY_LEVELS).optional(),
  messageId: z.string().max(256).optional().describe("the chat message the task comes from"),
  context: z.string().max(PLANNER_LIMITS.contextSnapshot).optional().describe("chat context to keep with the task"),
});
const updateTaskSchema = z.strictObject({
  id: plannerId,
  title: title.optional(),
  notes: notes
    .nullable()
    .optional()
    .describe(
      "plain text; with a block note it is appended there (free), or rewrites it if null or notesMode replace (asks)",
    ),
  notesMode: z.enum(PLANNER_TASK_NOTES_MODES).optional(),
  status: status.optional(),
  priority: priority.optional(),
  due: plannerDueSchema.nullable().optional(),
  waitUntil: date.nullable().optional(),
  durationMin: z.number().int().min(1).max(10_080).nullable().optional(),
  tags: tags.optional(),
  parentId: plannerId.nullable().optional(),
  assignees: z.array(person).max(PLANNER_LIMITS.assignees).optional(),
  autonomy: z.enum(PLANNER_AUTONOMY_LEVELS).nullable().optional(),
  trash: z.boolean().optional().describe("true moves it to the trash, false restores it"),
  reason: reason.optional(),
});
const completeSchema = z.strictObject({ id: plannerId, done: z.boolean().optional(), reason: reason.optional() });
const moveSchema = z.strictObject({
  ids,
  group: plannerGroupKeySchema.optional(),
  due: plannerDueSchema.nullable().optional().describe("null clears the date"),
  status: status.optional(),
  waitUntil: date.nullable().optional(),
  parentId: plannerId.nullable().optional(),
  reason: reason.optional(),
});
const rangeSchema = z.strictObject({ from: date, to: date });
const createEventSchema = z.strictObject({
  title,
  start: dateTime,
  end: dateTime,
  allDay: z.boolean().optional(),
  location: z.string().max(1_000).optional(),
  notes: notes.optional(),
  attendees: z.array(z.string().min(1).max(320)).max(200).optional(),
});
const updateEventSchema = z.strictObject({
  id: plannerId,
  title: title.optional(),
  start: dateTime.optional(),
  end: dateTime.optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(1_000).nullable().optional(),
  notes: notes.nullable().optional(),
  attendees: z.array(z.string().min(1).max(320)).max(200).optional(),
  trash: z.boolean().optional(),
  reason: reason.optional(),
});
const freeTimeSchema = z.strictObject({
  from: dateOrTime,
  to: dateOrTime,
  durationMin: z.number().int().min(5).max(1_440),
  dayStart: time.optional().describe("default: when the user's day starts"),
  dayEnd: time.optional().describe("default: when the user's day ends"),
  weekdaysOnly: z.boolean().optional().describe("skip Saturdays and Sundays"),
  limit: z.number().int().min(1).max(50).optional(),
});
const searchSchema = z.strictObject({
  query: z.string().trim().min(1).max(200),
  types: z.array(z.enum(PLANNER_ENTITIES)).max(4).optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.search).optional(),
});
const historySchema = z.strictObject({
  itemId: plannerId.optional(),
  mine: z.boolean().optional(),
  trash: z.boolean().optional().describe("list the Trash instead"),
  limit: z.number().int().min(1).max(100).optional(),
});
const undoSchema = z.strictObject({
  changeId: plannerId.optional(),
  groupId: z.string().min(1).max(300).optional(),
});

const APPROVAL_NOTE =
  "Creating is free. Changing an item you do not own, or several at once, waits for the user's approval.";

export const PLANNER_TOOL_DEFINITIONS = [
  {
    name: "plan_agenda",
    description:
      "The user's planner for a day or a few days: overdue and due tasks, events, counts as Today shows them, day hours.",
    shape: agendaSchema.shape,
  },
  {
    name: "plan_list_tasks",
    description: "List planner tasks (the user's to-dos) by status, due date, owner, assignee, tag, parent or text.",
    shape: listTasksSchema.shape,
  },
  {
    name: "plan_create_task",
    description: `Add a task to the user's planner. It links to this chat; the user owns it and you are its assignee unless you say otherwise. ${APPROVAL_NOTE}`,
    shape: createTaskSchema.shape,
  },
  {
    name: "plan_update_task",
    description: `Change, trash or restore a planner task. Pass only what changes; null clears. ${APPROVAL_NOTE}`,
    shape: updateTaskSchema.shape,
  },
  {
    name: "plan_complete_task",
    description: `Mark a planner task done, or done false to reopen it. ${APPROVAL_NOTE}`,
    shape: completeSchema.shape,
  },
  {
    name: "plan_move",
    description: `Move planner tasks to a Tasks page group (the same change as a board drop), or to a date, status or parent. ${APPROVAL_NOTE}`,
    shape: moveSchema.shape,
  },
  {
    name: "plan_list_events",
    description: "List the planner calendar events that overlap from..to (dates, inclusive).",
    shape: rangeSchema.shape,
  },
  {
    name: "plan_create_event",
    description: "Add an event to the user's planner calendar. Times are local YYYY-MM-DDTHH:MM.",
    shape: createEventSchema.shape,
  },
  {
    name: "plan_update_event",
    description: `Change, trash or restore a planner event. ${APPROVAL_NOTE}`,
    shape: updateEventSchema.shape,
  },
  {
    name: "plan_find_free_time",
    description: "Find free slots of at least durationMin between events and timed tasks, within the user's day.",
    shape: freeTimeSchema.shape,
  },
  {
    name: "plan_search",
    description: "Search planner tasks, events, notes and views by text.",
    shape: searchSchema.shape,
  },
  {
    name: "plan_history",
    description: "Recent planner changes with their actor, turn group and change id, newest first.",
    shape: historySchema.shape,
  },
  {
    name: "plan_undo",
    description:
      "Undo your own planner changes: one change, one turn group, or by default your last turn's changes. You cannot undo other people's changes.",
    shape: undoSchema.shape,
  },
  ...PLANNER_TASKS_TOOL_DEFINITIONS,
] as const;

export const PLANNER_TOOL_NAMES: ReadonlySet<string> = new Set(PLANNER_TOOL_DEFINITIONS.map((tool) => tool.name));

export interface PlannerToolContext {
  planner: PlannerStore | null;
  agentId: string;
  threadId: string | null;
  turnId: string;
  timezone?: string | undefined;
  redact: (text: string) => string;
}

class PlannerInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new PlannerInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

function hasValues(value: PlannerTaskPatch | PlannerEventPatch | PlannerMoveTarget): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}

type PlannerToolChangeReply =
  | { status: "pending"; proposalId: string; reason: string; next: string }
  | { status: "done"; changeId: string; groupId: string; summary: string; item?: PlannerItem };

interface PlannerToolHistoryEntry {
  changeId: string;
  at: string;
  actor: PlannerActor;
  groupId: string;
  summary: string;
  refs: PlannerItemRef[];
  undone: boolean;
  undoable: boolean;
}

type PlannerToolReply =
  | (PlannerAgenda & { day: PlannerDayHours })
  | PlannerTaskPage
  | PlannerEvent[]
  | PlannerToolChangeReply
  | { slots: PlannerFreeSlot[] }
  | { hits: PlannerSearchHit[] }
  | { changes: PlannerToolHistoryEntry[] }
  | { trash: PlannerTrashItem[] }
  | PlannerTaskGroupsReply;

function applied(result: PlannerApplyResult, item?: PlannerItem | null): PlannerToolChangeReply {
  if (result.status === "pending")
    return {
      status: "pending",
      proposalId: result.proposal.id,
      reason: result.proposal.reason,
      next: "The user approves or rejects it in the planner. Do not propose it again.",
    };
  return {
    status: "done",
    changeId: result.change.id,
    groupId: result.change.groupId,
    summary: result.change.summary,
    ...(item ? { item } : {}),
  };
}

function single(ops: PlannerOp[]): PlannerOp {
  const [only] = ops;
  if (!only) throw new PlannerInputError("Say what to change.");
  return ops.length === 1 ? only : { kind: "batch", ops };
}

function runTool(
  tool: string,
  args: unknown,
  context: PlannerToolContext & { planner: PlannerStore },
): PlannerToolReply {
  const { planner, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const who = (value: string) => (value === "me" ? agentId : value);
  const apply = (op: PlannerOp, why?: string) => planner.apply(op, actor, why ? { reason: why } : {});
  switch (tool) {
    case "plan_agenda":
      // Fork #151: the user's day hours with the agenda (its `counts` are what the Today page shows).
      return {
        ...planner.agenda(parse(agendaSchema, args), context.timezone),
        day: plannerDayHours(planner.settings()),
      };
    case "plan_list_tasks": {
      const { overdue, owner, assignee, ...rest } = parse(listTasksSchema, args);
      return planner.listTasks({
        ...rest,
        ...(overdue ? { overdueOn: planner.today(context.timezone) } : {}),
        owner: owner === undefined ? undefined : who(owner),
        assignee: assignee === undefined ? undefined : who(assignee),
      });
    }
    case "plan_create_task": {
      const { owner, assignees, messageId, context: chatContext, ...fields } = parse(createTaskSchema, args);
      // Fork #150: a task an agent creates always links the chat (and thread) it was made in.
      const links: PlannerLink[] = [
        {
          kind: "chat",
          agentId,
          ...(context.threadId ? { threadId: context.threadId } : {}),
          ...(messageId === undefined ? {} : { messageId }),
          ...(chatContext === undefined ? {} : { contextSnapshot: chatContext }),
        },
      ];
      const item: PlannerTaskInput = {
        ...fields,
        owner: owner === "me" ? { kind: "agent", agentId } : owner === "user" ? { kind: "user" } : undefined,
        assignees: assignees?.map(who),
        links,
      };
      const result = apply({ kind: "create", entity: "task", item });
      const created = result.status === "applied" ? result.refs[0] : undefined;
      return applied(result, created ? planner.task(created.id) : undefined);
    }
    case "plan_update_task": {
      const {
        id,
        trash,
        reason: why,
        assignees,
        notesMode,
        notes: noteText,
        ...fields
      } = parse(updateTaskSchema, args);
      const routed =
        noteText === undefined
          ? null
          : plannerBlockNoteOps(planner, id, noteText, notesMode ?? "append", planner.today(context.timezone));
      const patch: PlannerTaskPatch = {
        ...fields,
        ...(noteText !== undefined && !routed ? { notes: noteText } : {}),
        assignees: assignees?.map(who),
      };
      const ops: PlannerOp[] = [];
      if (hasValues(patch)) ops.push({ kind: "update", entity: "task", id, patch });
      if (trash !== undefined) ops.push({ kind: trash ? "trash" : "restore", entity: "task", ids: [id] });
      if (routed) ops.push(...routed.ops);
      const result = planner.apply(single(ops), actor, {
        ...(why ? { reason: why } : {}),
        ...(routed?.requireApproval ? { requireApproval: true } : {}),
      });
      return applied(result, result.status === "applied" ? planner.task(id) : undefined);
    }
    case "plan_complete_task": {
      const input = parse(completeSchema, args);
      const result = apply({ kind: "complete", id: input.id, done: input.done ?? true }, input.reason);
      return applied(result, result.status === "applied" ? planner.task(input.id) : undefined);
    }
    case "plan_move": {
      const { ids: taskIds, reason: why, group, ...to } = parse(moveSchema, args);
      if (group !== undefined) {
        if (hasValues(to)) throw new PlannerInputError("Give a group, or a date, status or parent, not both.");
        return applied(apply(plannerGroupMoveOp(planner, taskIds, group, planner.today(context.timezone)), why));
      }
      if (!hasValues(to)) throw new PlannerInputError("Say where to move the tasks.");
      return applied(apply({ kind: "move", ids: taskIds, to }, why));
    }
    case "plan_list_events":
      return planner.listEvents(parse(rangeSchema, args));
    case "plan_create_event": {
      const result = apply({ kind: "create", entity: "event", item: parse(createEventSchema, args) });
      const created = result.status === "applied" ? result.refs[0] : undefined;
      return applied(result, created ? planner.event(created.id) : undefined);
    }
    case "plan_update_event": {
      const { id, trash, reason: why, ...fields } = parse(updateEventSchema, args);
      const patch: PlannerEventPatch = fields;
      const ops: PlannerOp[] = [];
      if (hasValues(patch)) ops.push({ kind: "update", entity: "event", id, patch });
      if (trash !== undefined) ops.push({ kind: trash ? "trash" : "restore", entity: "event", ids: [id] });
      const result = apply(single(ops), why);
      return applied(result, result.status === "applied" ? planner.event(id) : undefined);
    }
    case "plan_find_free_time":
      return { slots: planner.findFreeTime(parse(freeTimeSchema, args)) };
    case "plan_search": {
      const input = parse(searchSchema, args);
      return { hits: planner.search({ text: input.query, entities: input.types, limit: input.limit }) };
    }
    case "plan_history": {
      const input = parse(historySchema, args);
      // Fork (WP-UNDO): History › Trash. Restore with plan_update_task or plan_update_event, trash false.
      if (input.trash) return { trash: planner.trash(input.limit ?? 20) };
      const changes = planner.history({
        itemId: input.itemId,
        agentId: input.mine ? agentId : undefined,
        limit: input.limit ?? 20,
      });
      return {
        changes: changes.map((change) => ({
          changeId: change.id,
          at: change.at,
          actor: change.actor,
          groupId: change.groupId,
          summary: change.summary,
          refs: change.refs,
          undone: change.undoneBy !== undefined,
          undoable: change.undoable,
        })),
      };
    }
    case "plan_undo":
      return applied(planner.undo(parse(undoSchema, args), actor));
    default: {
      const reply = runPlannerTasksTool(tool, args, {
        planner,
        agentId,
        actor,
        today: planner.today(context.timezone),
        apply: (op, why) => applied(apply(op, why)),
      });
      if (reply === undefined) throw new PlannerInputError(`Unknown planner tool ${tool}.`);
      return reply;
    }
  }
}

export const handlePlannerTool = Effect.fn("PlannerTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof PlannerInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});

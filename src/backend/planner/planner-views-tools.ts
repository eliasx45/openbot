// Fork (docs/fork/FEATURES.md, WP-VIEWS): the saved views' agent tools. Woday's list_views / run_view /
// create_view / update_view / delete_view, plus `page` to make a view a tab on the Tasks, Calendar or Collections
// page. Writes go through `PlannerStore.apply`: a view an agent makes is its own (it may change it freely), a
// change to the user's view waits for approval, and deleting a view always does.
import {
  PLANNER_DRAFT_GROUPS,
  PLANNER_LIMITS,
  PLANNER_SOURCES,
  PLANNER_TASK_STATUSES,
  PLANNER_VIEW_DUE_PRESETS,
  PLANNER_VIEW_LAYOUTS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerOp,
  type PlannerPage,
  type PlannerView,
  type PlannerViewPatch,
  type PlannerViewQuery,
} from "@openbot/contracts/planner";
import { plannerDraftGroup, plannerTaskBot } from "@openbot/contracts/planner-task-groups";
import {
  PLANNER_VIEW_FIELDS,
  PLANNER_VIEW_GROUP_BYS,
  PLANNER_VIEW_SORTS,
  PLANNER_VIEW_TEMPLATES,
  type PlannerViewEntry,
  type PlannerViewSpec,
  plannerBlankView,
  plannerViewTemplate,
} from "@openbot/contracts/planner-views";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerFail, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerToolContext } from "./planner-tools";
import { plannerSavedView, runPlannerViewSpec } from "./planner-views";

const RUN_LIMIT_MAX = 200;
const PAGE_OF = { tasks: "planner-tasks", calendar: "calendar", collections: "collections" } as const satisfies Record<
  string,
  PlannerPage
>;
const PAGE_NAME: Record<string, string> = {
  "planner-tasks": "tasks",
  calendar: "calendar",
  collections: "collections",
};

const viewRef = z.string().trim().min(1).max(PLANNER_LIMITS.title).describe("view id or exact name");
const tag = z.string().trim().min(1).max(PLANNER_LIMITS.tag);
const person = z.string().min(1).max(128);

const filterFields = {
  types: z
    .array(z.enum(["task", "event", "note"]))
    .min(1)
    .max(3)
    .optional()
    .describe("default all three"),
  status: z.array(z.enum(PLANNER_TASK_STATUSES)).max(6).optional(),
  due: z
    .enum(PLANNER_VIEW_DUE_PRESETS)
    .optional()
    .describe("relative, resolved each time the view runs: a today view always shows today"),
  priority: z
    .array(z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]))
    .max(4)
    .optional(),
  tags: z.array(tag).max(PLANNER_LIMITS.tags).optional().describe("items with any of them"),
  folders: z.array(plannerId).max(50).optional().describe("folder view ids"),
  owners: z.array(person).max(50).optional().describe('the bot on the task: "me", an agent id, or "user" for none'),
  assignees: z.array(person).max(50).optional().describe('"me", an agent id, or "none"'),
  drafts: z.array(z.enum(PLANNER_DRAFT_GROUPS)).max(5).optional().describe("draft state; ready = waits for review"),
  sources: z.array(z.enum(PLANNER_SOURCES)).max(PLANNER_SOURCES.length).optional(),
  recurring: z.boolean().optional().describe("only repeating tasks and habits"),
  hideCompleted: z.boolean().optional(),
  text: z.string().max(200).optional(),
};
const shapeFields = {
  layout: z.enum(PLANNER_VIEW_LAYOUTS).optional(),
  groupBy: z.enum(PLANNER_VIEW_GROUP_BYS).optional(),
  sortBy: z.enum(PLANNER_VIEW_SORTS).optional(),
  sortDesc: z.boolean().optional(),
  fields: z.array(z.enum(PLANNER_VIEW_FIELDS)).max(PLANNER_VIEW_FIELDS.length).optional(),
  icon: z.string().trim().min(1).max(64).optional(),
};

const FILTER_KEYS = [
  "types",
  "status",
  "due",
  "priority",
  "tags",
  "folders",
  "owners",
  "assignees",
  "drafts",
  "sources",
  "recurring",
  "hideCompleted",
  "text",
] as const satisfies readonly (keyof typeof filterFields)[];

const listSchema = z.strictObject({
  page: z.enum(["tasks", "calendar", "collections", "global"]).optional().describe("only the tabs of one page"),
});
const runSchema = z.strictObject({
  view: viewRef,
  limit: z.number().int().min(1).max(RUN_LIMIT_MAX).optional().describe("default 50"),
  offset: z.number().int().min(0).optional(),
});
const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(PLANNER_LIMITS.title),
  template: z.enum(PLANNER_VIEW_TEMPLATES).optional().describe("start from a template, then apply the other fields"),
  page: z
    .enum(["tasks", "calendar"])
    .optional()
    .describe("show it as a tab on this page; default a global view (sidebar and Views page)"),
  ...filterFields,
  ...shapeFields,
});
const updateSchema = z.strictObject({
  view: viewRef,
  newName: z.string().trim().min(1).max(PLANNER_LIMITS.title).optional(),
  ...filterFields,
  ...shapeFields,
  clear: z.array(z.enum(FILTER_KEYS)).max(20).optional().describe("filters to remove"),
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});
const deleteSchema = z.strictObject({
  view: viewRef,
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});

const APPROVAL = "Changing the user's view waits for approval; deleting any view always does.";

export const PLANNER_VIEWS_TOOL_DEFINITIONS = [
  {
    name: "plan_list_views",
    description:
      "The user's saved planner views: where each shows (global, a page tab), filters, grouping, sort, layout.",
    shape: listSchema.shape,
  },
  {
    name: "plan_run_view",
    description: "The items a saved planner view shows now, in its groups and order (the same as its tab or page).",
    shape: runSchema.shape,
  },
  {
    name: "plan_create_view",
    description:
      "Save a planner view: filters (types, status, relative due, priority, tags, bot, draft state…), grouping, sort and layout, as a global view or a page tab.",
    shape: createSchema.shape,
  },
  {
    name: "plan_update_view",
    description: `Change a saved planner view; only the fields you pass change. ${APPROVAL}`,
    shape: updateSchema.shape,
  },
  {
    name: "plan_delete_view",
    description: `Delete a saved planner view. Its items are not touched. ${APPROVAL}`,
    shape: deleteSchema.shape,
  },
] as const;

export const PLANNER_VIEWS_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_VIEWS_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class ViewToolInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new ViewToolInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

/** A view by id, else by its name (case-insensitive, must be unique). */
function findPlannerView(store: PlannerStore, ref: string): PlannerView {
  const byId = plannerSavedView(store, ref);
  if (byId) return byId;
  const wanted = ref.trim().toLowerCase();
  const named = store.listViews().filter((view) => view.name.trim().toLowerCase() === wanted);
  const [only] = named;
  if (only && named.length === 1) return only;
  if (named.length > 1)
    throw new ViewToolInputError(`${named.length} views are named "${ref}"; use an id: ${named.map((v) => v.id)}.`);
  throw new ViewToolInputError(`No saved view "${ref}". plan_list_views lists them.`);
}

type FilterInput = { [Key in keyof typeof filterFields]?: z.infer<(typeof filterFields)[Key]> };

function queryWith(base: PlannerViewQuery, input: FilterInput, who: (id: string) => string): PlannerViewQuery {
  const query: PlannerViewQuery = { ...base };
  if (input.types) query.entities = input.types;
  if (input.status) query.status = input.status;
  if (input.due) query.due = { preset: input.due };
  if (input.priority) query.priority = input.priority;
  if (input.tags) query.tags = input.tags;
  if (input.folders) query.folders = input.folders;
  if (input.owners) query.owners = input.owners.map(who);
  if (input.assignees) query.assignees = input.assignees.map(who);
  if (input.drafts) query.drafts = input.drafts;
  if (input.sources) query.sources = input.sources;
  if (input.recurring !== undefined) query.recurring = input.recurring;
  if (input.hideCompleted !== undefined) query.hideCompleted = input.hideCompleted;
  if (input.text !== undefined) query.text = input.text;
  return query;
}

const CLEAR_KEY: Record<keyof typeof filterFields, keyof PlannerViewQuery> = {
  types: "entities",
  status: "status",
  due: "due",
  priority: "priority",
  tags: "tags",
  folders: "folders",
  owners: "owners",
  assignees: "assignees",
  drafts: "drafts",
  sources: "sources",
  recurring: "recurring",
  hideCompleted: "hideCompleted",
  text: "text",
};

function viewSummary(view: PlannerView) {
  return {
    id: view.id,
    name: view.name,
    shows: view.scope === "page" && view.page ? `tab on the ${PAGE_NAME[view.page] ?? view.page} page` : view.scope,
    layout: view.layout,
    ...(view.group ? { groupBy: view.group } : {}),
    ...(view.sort ? { sortBy: view.sort } : {}),
    ...(view.sortDesc ? { sortDesc: true } : {}),
    filters: view.query,
    ...(view.fields ? { fields: view.fields } : {}),
    owner: view.owner.kind === "agent" ? view.owner.agentId : "user",
  };
}

function entrySummary(entry: PlannerViewEntry) {
  switch (entry.entity) {
    case "task": {
      const task = entry.item;
      const draft = plannerDraftGroup(task);
      return {
        type: "task" as const,
        id: task.id,
        title: task.title,
        status: task.status,
        ...(task.priority > 0 ? { priority: task.priority } : {}),
        ...(task.due ? { due: task.due } : {}),
        ...(task.tags.length > 0 ? { tags: task.tags } : {}),
        bot: plannerTaskBot(task),
        ...(draft === "none" ? {} : { drafts: draft }),
      };
    }
    case "event":
      return {
        type: "event" as const,
        id: entry.item.id,
        title: entry.item.title,
        start: entry.item.start,
        end: entry.item.end,
        ...(entry.item.allDay ? { allDay: true } : {}),
      };
    case "note":
      return {
        type: "note" as const,
        id: entry.item.id,
        title: entry.item.title,
        ...(entry.item.date ? { date: entry.item.date } : {}),
      };
  }
}

type ChangeReply =
  | { status: "pending"; proposalId: string; reason: string; next: string }
  | { status: "done"; changeId: string; groupId: string; summary: string; view?: ReturnType<typeof viewSummary> };

function changeReply(result: PlannerApplyResult, view: PlannerView | null): ChangeReply {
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
    ...(view ? { view: viewSummary(view) } : {}),
  };
}

type ShapeInput = { [Key in keyof typeof shapeFields]?: z.infer<(typeof shapeFields)[Key]> };

function shapeOf(input: ShapeInput): Partial<PlannerViewSpec> {
  return {
    ...(input.layout ? { layout: input.layout } : {}),
    ...(input.groupBy ? { group: input.groupBy } : {}),
    ...(input.sortBy ? { sort: input.sortBy } : {}),
    ...(input.sortDesc !== undefined ? { sortDesc: input.sortDesc } : {}),
    ...(input.fields ? { fields: input.fields } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
  };
}

function runTool(tool: string, args: unknown, context: PlannerToolContext & { planner: PlannerStore }) {
  const { planner, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const who = (value: string) => (value === "me" ? agentId : value);
  const apply = (op: PlannerOp, reason?: string) => planner.apply(op, actor, reason ? { reason } : {});
  switch (tool) {
    case "plan_list_views": {
      const { page } = parse(listSchema, args);
      const views =
        page === undefined
          ? planner.listViews()
          : page === "global"
            ? planner.listViews({ scope: "global" })
            : planner.listViews({ scope: "page", page: PAGE_OF[page] });
      return { views: views.map(viewSummary) };
    }
    case "plan_run_view": {
      const input = parse(runSchema, args);
      const view = findPlannerView(planner, input.view);
      if (view.collection)
        throw new ViewToolInputError(
          `"${view.name}" is a Collections tab: saved view settings of the table "${view.collection.table}". Read its rows with query_data.`,
        );
      const today = planner.today(context.timezone);
      const result = runPlannerViewSpec(planner, view, { today });
      const limit = input.limit ?? 50;
      let skip = input.offset ?? 0;
      let left = limit;
      const groups = result.groups.map((group) => {
        const from = Math.min(skip, group.items.length);
        skip -= from;
        const items = group.items.slice(from, from + left).map(entrySummary);
        left -= items.length;
        return { key: group.key, count: group.items.length, items };
      });
      const listed = groups.reduce((sum, group) => sum + group.items.length, 0);
      const rows = groups.reduce((sum, group) => sum + group.count, 0);
      return {
        view: { id: view.id, name: view.name },
        today,
        total: result.total,
        groups,
        more: (input.offset ?? 0) + listed < rows,
      };
    }
    case "plan_create_view": {
      const input = parse(createSchema, args);
      const page = input.page ? PAGE_OF[input.page] : undefined;
      const start = input.template ? plannerViewTemplate(input.template) : plannerBlankView(page);
      const spec: PlannerViewSpec = {
        ...start,
        ...shapeOf(input),
        name: input.name,
        scope: page ? "page" : "global",
        ...(page ? { page } : {}),
        query: queryWith(start.query, input, who),
      };
      if (page === "calendar" && !input.layout) spec.layout = "calendar";
      const result = apply({
        kind: "create",
        entity: "view",
        item: { ...spec, owner: { kind: "agent", agentId }, source: "agent" },
      });
      const ref = result.status === "applied" ? result.refs.find((entry) => entry.entity === "view") : undefined;
      return changeReply(result, ref ? plannerSavedView(planner, ref.id) : null);
    }
    case "plan_update_view": {
      const { view: ref, newName, clear, reason, ...input } = parse(updateSchema, args);
      const view = findPlannerView(planner, ref);
      let query = queryWith(view.query, input, who);
      if (clear?.length) {
        query = { ...query };
        for (const key of clear) Reflect.deleteProperty(query, CLEAR_KEY[key]);
      }
      const patch: PlannerViewPatch = { ...shapeOf(input), ...(newName ? { name: newName } : {}) };
      if (JSON.stringify(query) !== JSON.stringify(view.query)) patch.query = query;
      if (Object.keys(patch).length === 0) throw new ViewToolInputError("Say what to change.");
      const result = apply({ kind: "update", entity: "view", id: view.id, patch }, reason);
      return changeReply(result, plannerSavedView(planner, view.id));
    }
    case "plan_delete_view": {
      const { view: ref, reason } = parse(deleteSchema, args);
      const view = findPlannerView(planner, ref);
      return changeReply(apply({ kind: "delete", entity: "view", ids: [view.id] }, reason), null);
    }
    default:
      throw plannerFail("invalid", `Unknown tool ${tool}.`);
  }
}

export const handlePlannerViewsTool = Effect.fn("PlannerViewsTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_VIEWS_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof ViewToolInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});

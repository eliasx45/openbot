import { UNDO_HISTORY_LIMIT } from "@openbot/contracts/app-undo";
import {
  isPlannerSettings,
  PLANNER_DRAFT_STATES,
  PLANNER_DUE_PERIODS,
  PLANNER_ENTITIES,
  PLANNER_LIMITS,
  PLANNER_PAGES,
  PLANNER_TASK_STATUSES,
  type PlannerActor,
  type PlannerApplyInput,
  type PlannerSettings,
} from "@openbot/contracts/planner";
import { PLANNER_BRIEFING_KINDS, PLANNER_ITEMS_FENCE_LIMIT } from "@openbot/contracts/planner-today";
import { isPlannerViewSpec, PLANNER_VIEW_RUN_LIMIT, type PlannerViewSpec } from "@openbot/contracts/planner-views";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import type { PlannerStore } from "../../backend/planner/planner-store";
import {
  PLANNER_CARRY_OVER_MAX,
  plannerBriefing,
  plannerCarryOver,
  plannerWeek,
} from "../../backend/planner/planner-today";
import { runPlannerViewRequest } from "../../backend/planner/planner-views";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const dateOrTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/u);
const id = z.string().min(1).max(128);

const taskQuery = z.strictObject({
  ids: z.array(id).max(PLANNER_LIMITS.page).optional(),
  status: z.array(z.enum(PLANNER_TASK_STATUSES)).max(6).optional(),
  includeDone: z.boolean().optional(),
  dueFrom: date.optional(),
  dueTo: date.optional(),
  overdueOn: date.optional(),
  noDue: z.boolean().optional(),
  period: z.enum(PLANNER_DUE_PERIODS).optional(),
  draftState: z.enum(PLANNER_DRAFT_STATES).optional(),
  owner: id.optional(),
  assignee: id.optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  parentId: id.nullable().optional(),
  text: z.string().max(200).optional(),
  includeTrashed: z.boolean().optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.page).optional(),
  cursor: z.string().max(32).optional(),
});
const range = z.strictObject({ from: dateOrTime, to: dateOrTime });
const calendarRange = z
  .strictObject({ from: date, to: date })
  .refine((query) => query.from <= query.to, "The range ends before it starts.");
const agenda = z.strictObject({ date: date.optional(), days: z.number().int().min(1).max(31).optional() });
const search = z.strictObject({
  text: z.string().min(1).max(200),
  entities: z.array(z.enum(PLANNER_ENTITIES)).max(4).optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.search).optional(),
});
const history = z.strictObject({
  limit: z.number().int().min(1).max(PLANNER_LIMITS.history).optional(),
  itemId: id.optional(),
  agentId: id.optional(),
  beforeSeq: z.number().int().min(0).optional(),
});
const undo = z.strictObject({ changeId: id.optional(), groupId: z.string().min(1).max(300).optional() });
const step = z.strictObject({ id: z.string().min(1).max(300).optional() });
const steps = z.strictObject({ limit: z.number().int().min(1).max(UNDO_HISTORY_LIMIT).optional() });
const carryOver = z.strictObject({
  from: date,
  to: z.union([date, z.literal("someday")]),
  ids: z.array(id).min(1).max(PLANNER_CARRY_OVER_MAX).optional(),
  includeEarlier: z.boolean().optional(),
});
const week = z.strictObject({ date });
const items = z.array(z.strictObject({ entity: z.enum(PLANNER_ENTITIES), id })).max(PLANNER_ITEMS_FENCE_LIMIT);
const briefing = z.strictObject({ kind: z.enum(PLANNER_BRIEFING_KINDS), date: date.optional() });
const notesQuery = z.strictObject({
  text: z.string().max(200).optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  date: date.optional(),
  dated: z.boolean().optional(),
  parentId: id.optional(),
  sort: z.enum(["edited", "created", "title"]).optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.page).optional(),
  cursor: z.string().max(32).optional(),
});
const noteLookup = z.strictObject({ id: id.optional(), date: date.optional() });
const viewList = z.strictObject({
  scope: z.enum(["global", "folder", "tag", "page"]).optional(),
  page: z.enum(PLANNER_PAGES).optional(),
});
const viewRun = z.strictObject({
  id: id.optional(),
  view: z.custom<PlannerViewSpec>(isPlannerViewSpec, "Invalid view.").optional(),
  today: date.optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(PLANNER_VIEW_RUN_LIMIT).optional(),
});
const habits = z.strictObject({
  ids: z.array(id).min(1).max(PLANNER_LIMITS.page).optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  includeEnded: z.boolean().optional(),
});
const habitHistory = z
  .strictObject({ id, from: date, to: date })
  .refine((query) => query.from <= query.to, "The range ends before it starts.");
const stats = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/u)
    .optional(),
});
const decide = z.strictObject({ proposalId: id, approve: z.boolean(), alwaysAllow: z.boolean().optional() });

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new Error(`Invalid planner ${label} request.`);
    return parsed.data;
  };
}

function isApplyInput(value: unknown): value is PlannerApplyInput {
  return (
    isDynamicRecord(value) &&
    isDynamicRecord(value.op) &&
    typeof value.op.kind === "string" &&
    (value.groupId === undefined || (typeof value.groupId === "string" && value.groupId.length <= 300)) &&
    (value.coalesce === undefined || typeof value.coalesce === "boolean")
  );
}

function decodeApply(value: unknown): PlannerApplyInput {
  if (!isApplyInput(value)) throw new Error("Invalid planner change request.");
  return value;
}

function decodeSettings(value: unknown): PlannerSettings {
  if (!isPlannerSettings(value)) throw new Error("Invalid planner settings.");
  return value;
}

const PERSON: PlannerActor = { kind: "user" };

function store(planner: () => PlannerStore | null): PlannerStore {
  const current = planner();
  if (!current) throw new Error("The planner is not ready.");
  return current;
}

export function plannerIpcHandlers(dependencies: {
  planner: () => PlannerStore | null;
}): Pick<IpcGroupHandlers, "planner"> {
  const planner = () => store(dependencies.planner);
  return {
    planner: {
      snapshot: handler(() => planner().snapshot()),
      listTasks: payloadHandler(decoder(taskQuery, "tasks"), (query) => planner().listTasks(query)),
      listEvents: payloadHandler(decoder(range, "events"), (query) => planner().listEvents(query)),
      agenda: payloadHandler(decoder(agenda, "agenda"), (query) => planner().agenda(query)),
      search: payloadHandler(decoder(search, "search"), (query) => planner().search(query)),
      apply: payloadHandler(decodeApply, (input) =>
        planner().apply(input.op, PERSON, {
          ...(input.groupId === undefined ? {} : { groupId: input.groupId }),
          ...(input.coalesce ? { coalesce: true } : {}),
        }),
      ),
      undo: payloadHandler(decoder(undo, "undo"), (input) => planner().undo(input, PERSON)),
      history: payloadHandler(decoder(history, "history"), (query) => planner().history(query)),
      proposals: handler(() => planner().proposals()),
      decide: payloadHandler(decoder(decide, "decision"), (input) => planner().decide(input, PERSON)),
      settings: handler(() => planner().settings()),
      setSettings: payloadHandler(decodeSettings, (settings) => planner().setSettings(settings)),
      // Fork (docs/fork/FEATURES.md #151): the Today page. "Move all" is one change: one undo step.
      carryOver: payloadHandler(decoder(carryOver, "carry-over"), (input) =>
        plannerCarryOver(planner(), PERSON, input),
      ),
      week: payloadHandler(decoder(week, "week"), (input) => plannerWeek(planner(), input.date)),
      briefing: payloadHandler(decoder(briefing, "briefing"), (input) =>
        plannerBriefing(planner(), input.kind, input.date ?? planner().today()),
      ),
      items: payloadHandler(decoder(items, "items"), (refs) => {
        const store = planner();
        return refs.map((ref) => {
          const item = store.get(ref.entity, ref.id);
          return item && item.trashedAt === undefined ? item : null;
        });
      }),
      calendar: payloadHandler(decoder(calendarRange, "calendar"), (query) => planner().calendarRange(query)),
      // Fork (docs/fork/FEATURES.md #155): the notes list, and one note or a day's note.
      notes: payloadHandler(decoder(notesQuery, "notes"), (query) => planner().notes(query)),
      note: payloadHandler(decoder(noteLookup, "note"), (lookup) => planner().note(lookup)),
      // Fork (WP-UNDO): the app-wide ⌘Z (the user may undo anyone's change but a sync's), History and Trash.
      undoState: handler(() => planner().undoState(PERSON)),
      undoStep: payloadHandler(decoder(step, "undo"), (input) => planner().undoStep(input, PERSON)),
      redoStep: payloadHandler(decoder(step, "redo"), (input) => planner().redoStep(input, PERSON)),
      steps: payloadHandler(decoder(steps, "history"), (input) => planner().steps(input.limit)),
      trash: payloadHandler(decoder(steps, "trash"), (input) => planner().trash(input.limit)),
      // Fork (WP-VIEWS): saved views, and one run (a saved view by id, or a spec with temporary edits).
      listViews: payloadHandler(decoder(viewList, "views"), (query) => planner().listViews(query)),
      runView: payloadHandler(decoder(viewRun, "view run"), (input) => runPlannerViewRequest(planner(), input)),
      // Fork (WP-HABITS): read-only; ticks and back-fills go through `apply`.
      habits: payloadHandler(decoder(habits, "habits"), (query) => planner().habits(query)),
      habitHistory: payloadHandler(decoder(habitHistory, "habit history"), (query) => planner().habitHistory(query)),
      stats: payloadHandler(decoder(stats, "stats"), (query) => planner().stats(query)),
    },
  };
}

import { randomBytes } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  isPlannerActor,
  isPlannerEvent,
  isPlannerNote,
  isPlannerTask,
  isPlannerView,
  PLANNER_AUTONOMY_LEVELS,
  PLANNER_DRAFT_GROUPS,
  PLANNER_DRAFT_KINDS,
  PLANNER_DRAFT_STATES,
  PLANNER_DUE_PERIODS,
  PLANNER_ENTITIES,
  PLANNER_LIMITS,
  PLANNER_PAGES,
  PLANNER_PRIORITIES,
  PLANNER_SOURCES,
  PLANNER_TASK_STATUSES,
  PLANNER_VIEW_DUE_PRESETS,
  PLANNER_VIEW_LAYOUTS,
  PLANNER_VIEW_SCOPES,
  type PlannerActor,
  type PlannerEntity,
  type PlannerEvent,
  type PlannerHabitEntry,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerItems,
  type PlannerLink,
  type PlannerMoveTarget,
  type PlannerNote,
  type PlannerOp,
  type PlannerOwner,
  type PlannerSettings,
  type PlannerSource,
  type PlannerTask,
  type PlannerView,
  type TaskDraft,
  type TaskDraftInput,
} from "@openbot/contracts/planner";
import { MAGIC_LEVELS, MAGIC_LIMITS, MAGIC_PRESET_IDS } from "@openbot/contracts/planner-magic-lines";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { z } from "zod";

// Fork (WP-HABITS): the error lives in its own module so `planner-repeat.ts` can use it without a cycle.
import { plannerFail } from "./planner-errors";
import {
  deleteHabitEntry,
  type HabitLog,
  habitDays,
  markHabitDay,
  readHabitEntry,
  tickHabit,
  untickHabit,
  writeHabitEntry,
} from "./planner-repeat";

export { PlannerError, plannerFail } from "./planner-errors";

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/u;
export const plannerId = z.string().regex(ID_PATTERN, "Use a planner id.");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, "Use HH:MM.");
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/u, "Use YYYY-MM-DDTHH:MM (local time).");
const timestamp = z.string().min(1).max(64);
const title = z.string().min(1).max(PLANNER_LIMITS.title).regex(/\S/u, "Give a title.");
const text = z.string().max(PLANNER_LIMITS.text);
const shortText = z.string().max(PLANNER_LIMITS.reason);
const tags = z.array(z.string().min(1).max(PLANNER_LIMITS.tag).regex(/\S/u)).max(PLANNER_LIMITS.tags);
const agentIds = z.array(plannerId).max(PLANNER_LIMITS.assignees);
const ids = z.array(plannerId).min(1).max(PLANNER_LIMITS.ids);
const entity = z.enum(PLANNER_ENTITIES);

export const plannerDueSchema = z
  .strictObject({ date: date.optional(), time: time.optional(), period: z.enum(PLANNER_DUE_PERIODS).optional() })
  .refine((due) => due.time === undefined || due.date !== undefined, "A due time needs a due date.");

const repeatSchema = z.strictObject({
  every: z.enum(["day", "week", "month", "year"]),
  interval: z.number().int().min(1).max(366),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  // Fork (WP-HABITS): monthly day, the habit's first day, and its reminder time.
  monthDay: z.number().int().min(1).max(31).optional(),
  start: date.optional(),
  until: date.optional(),
  count: z.number().int().min(1).max(10_000).optional(),
  // Fork (WP-CALENDAR): occurrences left out ("this one" moved or deleted).
  exceptDates: z.array(date).max(1_000).optional(),
  habit: z
    .strictObject({
      target: z.number().int().min(1).max(100_000).optional(),
      agentCanComplete: z.boolean().optional(),
      remindAt: time.optional(),
    })
    .optional(),
});

const actorSchema = z.union([
  z.strictObject({ kind: z.literal("user"), personId: z.string().max(128).optional() }),
  z.strictObject({
    kind: z.literal("agent"),
    agentId: plannerId,
    threadId: z.string().max(256).optional(),
    turnId: z.string().max(256).optional(),
  }),
  z.strictObject({ kind: z.literal("sync"), source: z.string().min(1).max(128) }),
]);

const ownerSchema = z.union([
  z.strictObject({ kind: z.literal("user") }),
  z.strictObject({ kind: z.literal("agent"), agentId: plannerId }),
]);

const linkSchema = z.union([
  z.strictObject({
    kind: z.literal("chat"),
    agentId: plannerId,
    threadId: z.string().max(256).optional(),
    messageId: z.string().max(256).optional(),
    messageIds: z.array(z.string().max(256)).max(100).optional(),
    contextSnapshot: z.string().max(PLANNER_LIMITS.contextSnapshot).optional(),
  }),
  z.strictObject({
    kind: z.literal("run"),
    agentId: plannerId,
    threadId: z.string().min(1).max(256),
    agentTaskId: z.string().max(256).optional(),
  }),
  z.strictObject({ kind: z.enum(["task", "event", "note", "view"]), id: plannerId }),
  z.strictObject({ kind: z.literal("record"), table: z.string().min(1).max(128), rowId: z.string().min(1).max(256) }),
  z.strictObject({ kind: z.literal("url"), url: z.string().url().max(2_000), title: z.string().max(500).optional() }),
]);
const links = z.array(linkSchema).max(PLANNER_LIMITS.links);

const assignmentSchema = z.strictObject({
  agentId: plannerId,
  method: z.enum(["auto", "manual", "chat"]),
  reason: shortText,
  score: z.number().optional(),
  candidates: z
    .array(z.strictObject({ agentId: plannerId, score: z.number() }))
    .max(50)
    .optional(),
  at: timestamp,
});

const draftFields = {
  kind: z.enum(PLANNER_DRAFT_KINDS),
  agentId: plannerId,
  threadId: z.string().max(256).optional(),
  agentTaskId: z.string().max(256).optional(),
  state: z.enum(PLANNER_DRAFT_STATES),
  summary: z.string().max(4_000).optional(),
  contentMd: text.optional(),
  files: z.array(z.string().min(1).max(4_096)).max(50).optional(),
  confidence: z.number().min(0).max(1).optional(),
  estimateMin: z.number().int().min(0).max(1_000_000).optional(),
  brief: z.string().max(PLANNER_LIMITS.contextSnapshot).optional(),
  finishedAt: timestamp.optional(),
};
const draftSchema = z.strictObject({ ...draftFields, id: plannerId, taskId: plannerId, startedAt: timestamp });
const draftInputSchema = z.strictObject({ ...draftFields, id: plannerId.optional(), startedAt: timestamp.optional() });

const externalSchema = z.strictObject({
  source: z.string().min(1).max(128),
  id: z.string().min(1).max(512),
  readOnly: z.boolean().optional(),
  etag: z.string().max(512).optional(),
});

const baseFields = {
  owner: ownerSchema,
  links,
  source: z.enum(PLANNER_SOURCES),
  external: externalSchema.optional(),
};
const recordFields = {
  ...baseFields,
  id: plannerId,
  createdBy: actorSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  trashedAt: timestamp.optional(),
};

const taskFields = {
  title,
  notes: text.optional(),
  noteId: plannerId.optional(),
  status: z.enum(PLANNER_TASK_STATUSES),
  priority: z.union(PLANNER_PRIORITIES.map((priority) => z.literal(priority))),
  due: plannerDueSchema.optional(),
  waitUntil: date.optional(),
  durationMin: z.number().int().min(1).max(10_080).optional(),
  reminderAt: timestamp.optional(),
  repeat: repeatSchema.optional(),
  parentId: plannerId.optional(),
  tags,
  order: z.number().finite(),
  assignees: agentIds,
  assignment: assignmentSchema.optional(),
  autonomy: z.enum(PLANNER_AUTONOMY_LEVELS).optional(),
};
const eventFields = {
  title,
  notes: text.optional(),
  start: dateTime,
  end: dateTime,
  allDay: z.boolean(),
  timezone: z.string().max(64).optional(),
  location: z.string().max(1_000).optional(),
  calendarId: z.string().max(256).optional(),
  repeat: repeatSchema.optional(),
  attendees: z.array(z.string().min(1).max(320)).max(200),
};
const noteFields = {
  title: z.string().max(PLANNER_LIMITS.title),
  bodyMd: z.string().max(PLANNER_LIMITS.noteBody),
  date: date.optional(),
  parentId: plannerId.optional(),
  icon: z.string().max(64).optional(),
  cover: z.string().max(2_000).optional(),
  tags,
  // Fork (WP-MAGIC): the note's Magic Lines setup.
  magic: z
    .strictObject({
      enabled: z.boolean(),
      preset: z.enum([...MAGIC_PRESET_IDS, "custom"]),
      prompt: z.string().max(MAGIC_LIMITS.prompt),
      level: z.enum(MAGIC_LEVELS),
      botId: z.string().min(1).max(128).optional(),
    })
    .optional(),
};
const viewQuerySchema = z.strictObject({
  entities: z.array(entity).max(4).optional(),
  status: z.array(z.enum(PLANNER_TASK_STATUSES)).max(6).optional(),
  due: z
    .strictObject({
      preset: z.enum(PLANNER_VIEW_DUE_PRESETS).optional(),
      overdue: z.boolean().optional(),
      none: z.boolean().optional(),
      fromDays: z.number().int().min(-3_660).max(3_660).optional(),
      toDays: z.number().int().min(-3_660).max(3_660).optional(),
    })
    .optional(),
  priority: z
    .array(z.union(PLANNER_PRIORITIES.map((priority) => z.literal(priority))))
    .max(4)
    .optional(),
  tags: tags.optional(),
  owners: z.array(z.string().min(1).max(128)).max(50).optional(),
  assignees: agentIds.optional(),
  draftStates: z.array(z.enum(PLANNER_DRAFT_STATES)).max(6).optional(),
  text: z.string().max(500).optional(),
  includeDone: z.boolean().optional(),
  // Fork (docs/fork/FEATURES.md, WP-VIEWS).
  sources: z.array(z.enum(PLANNER_SOURCES)).max(PLANNER_SOURCES.length).optional(),
  recurring: z.boolean().optional(),
  folders: z.array(plannerId).max(50).optional(),
  drafts: z.array(z.enum(PLANNER_DRAFT_GROUPS)).max(PLANNER_DRAFT_GROUPS.length).optional(),
  hideCompleted: z.boolean().optional(),
});
const viewCalendarSchema = z.strictObject({
  view: z.enum(["day", "days", "week", "month"]),
  daysCount: z.number().int().min(2).max(5).optional(),
  hidden: z
    .array(z.enum(["event", "task", "run", "record"]))
    .max(4)
    .optional(),
});
const viewFields = {
  name: title,
  scope: z.enum(PLANNER_VIEW_SCOPES),
  page: z.enum(PLANNER_PAGES).optional(),
  layout: z.enum(PLANNER_VIEW_LAYOUTS),
  query: viewQuerySchema,
  group: z.string().max(64).optional(),
  sort: z.string().max(64).optional(),
  fields: z.array(z.string().min(1).max(64)).max(50).optional(),
  order: z.number().finite(),
  icon: z.string().min(1).max(64).optional(),
  sortDesc: z.boolean().optional(),
  calendar: viewCalendarSchema.optional(),
  collection: z
    .strictObject({ table: z.string().min(1).max(256), viewsJson: z.string().min(2).max(50_000) })
    .optional(),
};

const taskRecord = z.strictObject({
  ...recordFields,
  ...taskFields,
  drafts: z.array(draftSchema).max(PLANNER_LIMITS.drafts),
  completedAt: timestamp.optional(),
});
const eventRecord = z
  .strictObject({ ...recordFields, ...eventFields })
  .refine((event) => event.end >= event.start, "An event ends after it starts.");
const noteRecord = z.strictObject({ ...recordFields, ...noteFields });
const viewRecord = z.strictObject({ ...recordFields, ...viewFields });

function optionalAll(shape: z.ZodRawShape): z.ZodRawShape {
  return Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, z.optional(value)]));
}

function clearableAll(shape: z.ZodRawShape): z.ZodRawShape {
  return Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, z.optional(z.nullable(value))]));
}

const inputBase = { ...optionalAll(baseFields), id: plannerId.optional() };
const taskInput = z.strictObject({ ...inputBase, ...optionalAll(taskFields), title });
const eventInput = z.strictObject({ ...inputBase, ...optionalAll(eventFields), title, start: dateTime, end: dateTime });
const noteInput = z.strictObject({ ...inputBase, ...optionalAll(noteFields), title: noteFields.title });
const viewInput = z.strictObject({ ...inputBase, ...optionalAll(viewFields), name: title });

const patchBase = clearableAll({ owner: ownerSchema, links, external: externalSchema });
const taskPatch = z.strictObject({ ...patchBase, ...clearableAll(taskFields) });
const eventPatch = z.strictObject({ ...patchBase, ...clearableAll(eventFields) });
const notePatch = z.strictObject({ ...patchBase, ...clearableAll(noteFields) });
const viewPatch = z.strictObject({ ...patchBase, ...clearableAll(viewFields) });

const moveTarget = z
  .strictObject({
    due: plannerDueSchema.nullable().optional(),
    status: z.enum(PLANNER_TASK_STATUSES).optional(),
    waitUntil: date.nullable().optional(),
    parentId: plannerId.nullable().optional(),
    order: z.number().finite().optional(),
  })
  .refine((to) => Object.values(to).some((value) => value !== undefined), "Say where to move.");

const habitEntrySchema = z.strictObject({
  date,
  at: timestamp,
  late: z.boolean().optional(),
  agentId: plannerId.optional(),
});

const putOp = (name: PlannerEntity, record: z.ZodType) =>
  z.strictObject({
    kind: z.literal("put"),
    entity: z.literal(name),
    items: z.array(record).min(1).max(PLANNER_LIMITS.batch),
  });

const opSchema: z.ZodType = z.lazy(() =>
  z.union([
    z.strictObject({ kind: z.literal("create"), entity: z.literal("task"), item: taskInput }),
    z.strictObject({ kind: z.literal("create"), entity: z.literal("event"), item: eventInput }),
    z.strictObject({ kind: z.literal("create"), entity: z.literal("note"), item: noteInput }),
    z.strictObject({ kind: z.literal("create"), entity: z.literal("view"), item: viewInput }),
    z.strictObject({ kind: z.literal("update"), entity: z.literal("task"), id: plannerId, patch: taskPatch }),
    z.strictObject({ kind: z.literal("update"), entity: z.literal("event"), id: plannerId, patch: eventPatch }),
    z.strictObject({ kind: z.literal("update"), entity: z.literal("note"), id: plannerId, patch: notePatch }),
    z.strictObject({ kind: z.literal("update"), entity: z.literal("view"), id: plannerId, patch: viewPatch }),
    z.strictObject({ kind: z.literal("complete"), id: plannerId, done: z.boolean() }),
    z.strictObject({ kind: z.literal("move"), ids, to: moveTarget }),
    z.strictObject({ kind: z.literal("draft"), taskId: plannerId, draft: draftInputSchema }),
    z.strictObject({ kind: z.literal("trash"), entity, ids }),
    z.strictObject({ kind: z.literal("restore"), entity, ids }),
    z.strictObject({ kind: z.literal("delete"), entity, ids }),
    putOp("task", taskRecord),
    putOp("event", eventRecord),
    putOp("note", noteRecord),
    putOp("view", viewRecord),
    z.strictObject({ kind: z.literal("batch"), ops: z.array(opSchema).min(1).max(PLANNER_LIMITS.batch) }),
    // Fork (WP-HABITS): a habit's day, and its raw history rows (the inverse).
    z.strictObject({ kind: z.literal("habit"), id: plannerId, date, done: z.boolean() }),
    z.strictObject({
      kind: z.literal("habit_log"),
      id: plannerId,
      set: z.array(habitEntrySchema).max(PLANNER_LIMITS.batch),
      unset: z.array(date).max(PLANNER_LIMITS.batch),
    }),
  ]),
);

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "op"}: ${issue.message}`).join("; ");
}

function isValidPlannerOp(value: unknown): value is PlannerOp {
  const parsed = opSchema.safeParse(value);
  if (!parsed.success) throw plannerFail("invalid", issues(parsed.error));
  return true;
}

export function parsePlannerOp(value: unknown): PlannerOp {
  if (!isValidPlannerOp(value)) throw plannerFail("invalid", "Unknown planner change.");
  return value;
}

function isValidActor(value: unknown): value is PlannerActor {
  return actorSchema.safeParse(value).success && isPlannerActor(value);
}

export function parsePlannerActor(value: unknown): PlannerActor {
  if (!isValidActor(value)) throw plannerFail("invalid", "Unknown planner actor.");
  return value;
}

const RECORD_SCHEMAS = { task: taskRecord, event: eventRecord, note: noteRecord, view: viewRecord } as const;

export type PlannerEntry = { [E in PlannerEntity]: { entity: E; item: PlannerItems[E] } }[PlannerEntity];

const TABLES = {
  task: { table: "planner_tasks", key: "task_id" },
  event: { table: "planner_events", key: "event_id" },
  note: { table: "planner_notes", key: "note_id" },
  view: { table: "planner_views", key: "view_id" },
} as const satisfies Record<PlannerEntity, { table: string; key: string }>;

function entryColumns(entry: PlannerEntry): [string, SQLInputValue][] {
  switch (entry.entity) {
    case "task":
      return [
        ["title", entry.item.title],
        ["status", entry.item.status],
        ["due_date", entry.item.due?.date ?? null],
        ["parent_id", entry.item.parentId ?? null],
        ["owner_agent_id", entry.item.owner.kind === "agent" ? entry.item.owner.agentId : null],
        ["sort_order", entry.item.order],
      ];
    case "event":
      return [
        ["title", entry.item.title],
        ["start_at", entry.item.start],
        ["end_at", entry.item.end],
      ];
    case "note":
      return [
        ["title", entry.item.title],
        ["note_date", entry.item.date ?? null],
      ];
    case "view":
      return [
        ["name", entry.item.name],
        ["sort_order", entry.item.order],
        // Fork (WP-VIEWS, planner schema 3): where the view shows, for the tab and sidebar lists.
        ["scope", entry.item.scope],
        ["page", entry.item.page ?? null],
      ];
  }
}

export function plannerTable(entity: PlannerEntity): { table: string; key: string } {
  return TABLES[entity];
}

function itemOf(entity: PlannerEntity, value: unknown): PlannerItem | null {
  if (entity === "task") return isPlannerTask(value) ? value : null;
  if (entity === "event") return isPlannerEvent(value) ? value : null;
  if (entity === "note") return isPlannerNote(value) ? value : null;
  return isPlannerView(value) ? value : null;
}

function entryOf(entity: PlannerEntity, value: unknown): PlannerEntry | null {
  if (entity === "task") return isPlannerTask(value) ? { entity, item: value } : null;
  if (entity === "event") return isPlannerEvent(value) ? { entity, item: value } : null;
  if (entity === "note") return isPlannerNote(value) ? { entity, item: value } : null;
  return isPlannerView(value) ? { entity, item: value } : null;
}

export function parsePlannerRow(entity: PlannerEntity, json: unknown): PlannerItem {
  const value = isString(json) ? JSON.parse(json) : null;
  const item = itemOf(entity, value);
  if (!item) throw plannerFail("invalid", `A planner ${entity} row is damaged.`);
  return item;
}

export function readPlannerItem(db: DatabaseSync, entity: PlannerEntity, id: string): PlannerItem | null {
  const { table, key } = TABLES[entity];
  const row = db.prepare(`SELECT item_json FROM ${table} WHERE ${key} = ?`).get(id);
  return row ? parsePlannerRow(entity, row.item_json) : null;
}

export function readPlannerTask(db: DatabaseSync, id: string): PlannerTask | null {
  const item = readPlannerItem(db, "task", id);
  return item && isPlannerTask(item) ? item : null;
}

function writePlannerEntry(db: DatabaseSync, entry: PlannerEntry): void {
  const { table, key } = TABLES[entry.entity];
  const columns: [string, SQLInputValue][] = [
    ...entryColumns(entry),
    ["trashed_at", entry.item.trashedAt ?? null],
    ["updated_at", entry.item.updatedAt],
  ];
  const names = columns.map(([name]) => name);
  db.prepare(
    `INSERT INTO ${table} (${key}, ${names.join(", ")}, item_json) VALUES (?, ${names.map(() => "?").join(", ")}, ?)
     ON CONFLICT(${key}) DO UPDATE SET ${[...names, "item_json"].map((name) => `${name} = excluded.${name}`).join(", ")}`,
  ).run(entry.item.id, ...columns.map(([, value]) => value), canonicalJson(entry.item));
}

function sortedJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((entry) => (entry === undefined ? "null" : sortedJson(entry))).join(",")}]`;
  if (!isDynamicRecord(value)) return JSON.stringify(value);
  const parts = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`);
  return `{${parts.join(",")}}`;
}

function canonicalJson(value: PlannerItem): string {
  return sortedJson(value);
}

function deletePlannerItem(db: DatabaseSync, entity: PlannerEntity, id: string): void {
  const { table, key } = TABLES[entity];
  db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(id);
}

export function newPlannerId(): string {
  return randomBytes(16).toString("hex");
}

function withoutNulls<T extends object>(patch: { [Key in keyof T]?: T[Key] | null | undefined }): Partial<T> {
  const result: Partial<T> = {};
  for (const key in patch) {
    const value = patch[key];
    if (value !== null && value !== undefined) result[key] = value;
  }
  return result;
}

function clearedKeys<T extends PlannerItem>(patch: { [Key in keyof T]?: T[Key] | null | undefined }): string[] {
  return Object.entries(patch).flatMap(([key, value]) => (value === null ? [key] : []));
}

function patched<T extends PlannerItem>(
  item: T,
  patch: { [Key in keyof T]?: T[Key] | null | undefined },
  at: string,
): T {
  const next: T = { ...item, ...withoutNulls<T>(patch), updatedAt: at };
  for (const key of clearedKeys<T>(patch)) Reflect.deleteProperty(next, key);
  return next;
}

export interface PlannerWriteContext {
  readonly db: DatabaseSync;
  readonly actor: PlannerActor;
  readonly at: string;
  readonly settings: PlannerSettings;
  readonly undo: boolean;
  /** Fork (WP-HABITS): the user's local date, for habits ("today"). Default: the date of `at`. */
  readonly today?: string | undefined;
}

interface Touched {
  entity: PlannerEntity;
  id: string;
  before: PlannerEntry | null;
}

export interface PlannerWriteOutcome {
  refs: PlannerItemRef[];
  inverse: PlannerOp;
  summary: string;
}

const refKey = (entity: PlannerEntity, id: string) => `${entity}:${id}`;

type CreateOp = Extract<PlannerOp, { kind: "create" }>;
type UpdateOp = Extract<PlannerOp, { kind: "update" }>;

export class PlannerWrite {
  readonly #context: PlannerWriteContext;
  readonly #touched = new Map<string, Touched>();
  /** Fork (WP-HABITS): habit history rows changed, with what they were before (for the inverse). */
  readonly #habitRows = new Map<string, { taskId: string; date: string; before: PlannerHabitEntry | null }>();
  readonly #summary: string[] = [];

  constructor(context: PlannerWriteContext) {
    this.#context = context;
  }

  run(op: PlannerOp): PlannerWriteOutcome {
    this.#apply(op);
    return { refs: this.#refs(), inverse: this.#inverse(), summary: summarize(this.#summary) };
  }

  get #db() {
    return this.#context.db;
  }

  #read(entity: PlannerEntity, id: string): PlannerEntry {
    const item = readPlannerItem(this.#db, entity, id);
    const entry = item ? entryOf(entity, item) : null;
    if (!entry) throw plannerFail("missing", `No ${entity} ${id}.`);
    return entry;
  }

  #readTask(id: string): PlannerTask {
    const task = readPlannerTask(this.#db, id);
    if (!task) throw plannerFail("missing", `No task ${id}.`);
    return task;
  }

  #touch(entity: PlannerEntity, id: string): void {
    const key = refKey(entity, id);
    if (this.#touched.has(key)) return;
    const item = readPlannerItem(this.#db, entity, id);
    this.#touched.set(key, { entity, id, before: item ? entryOf(entity, item) : null });
  }

  #writable(entity: PlannerEntity, item: PlannerItem): void {
    if (item.external?.readOnly && this.#context.actor.kind !== "sync" && !this.#context.undo)
      throw plannerFail("refused", `This ${entity} comes from ${item.external.source} and is read-only here.`);
  }

  #save(entry: PlannerEntry): void {
    const parsed = RECORD_SCHEMAS[entry.entity].safeParse(entry.item);
    if (!parsed.success) throw plannerFail("invalid", issues(parsed.error));
    this.#touch(entry.entity, entry.item.id);
    writePlannerEntry(this.#db, entry);
  }

  #apply(op: PlannerOp): void {
    switch (op.kind) {
      case "batch":
        for (const inner of op.ops) this.#apply(inner);
        break;
      case "create":
        this.#create(op);
        break;
      case "update":
        this.#update(op);
        break;
      case "complete":
        this.#complete(op.id, op.done);
        break;
      case "move":
        for (const id of op.ids) this.#move(id, op.to);
        this.#summary.push(`move ${op.ids.length} task${op.ids.length === 1 ? "" : "s"}`);
        break;
      case "draft":
        this.#draft(op.taskId, op.draft);
        break;
      case "trash":
      case "restore":
        for (const id of op.ids) this.#trash(op.entity, id, op.kind === "trash");
        this.#summary.push(`${op.kind} ${op.ids.length} ${op.entity}${op.ids.length === 1 ? "" : "s"}`);
        break;
      case "delete":
        for (const id of op.ids) {
          const { item } = this.#read(op.entity, id);
          this.#writable(op.entity, item);
          if (op.entity === "task") this.#refuseOrphans(id, new Set(op.ids));
          this.#touch(op.entity, id);
          if (op.entity === "task") for (const day of habitDays(this.#db, id)) this.#habitLog(id).unset(day);
          deletePlannerItem(this.#db, op.entity, id);
        }
        this.#summary.push(`delete ${op.ids.length} ${op.entity}${op.ids.length === 1 ? "" : "s"}`);
        break;
      case "put":
        for (const item of op.items) {
          const entry = entryOf(op.entity, item);
          if (!entry) throw plannerFail("invalid", `A ${op.entity} record is not valid.`);
          this.#save(entry);
        }
        this.#summary.push(`restore ${op.items.length} ${op.entity}${op.items.length === 1 ? "" : "s"}`);
        break;
      case "habit":
        this.#habitDay(op.id, op.date, op.done);
        break;
      case "habit_log": {
        const task = this.#readTask(op.id);
        this.#touch("task", task.id);
        const log = this.#habitLog(op.id);
        for (const day of op.unset) log.unset(day);
        for (const entry of op.set) log.set(entry);
        this.#summary.push(`restore the history of habit "${task.title}"`);
        break;
      }
    }
  }

  get #today(): string {
    return this.#context.today ?? this.#context.at.slice(0, 10);
  }

  #habitContext() {
    const actor = this.#context.actor;
    return { today: this.#today, at: this.#context.at, ...(actor.kind === "agent" ? { agentId: actor.agentId } : {}) };
  }

  /** One habit's history, recording each row's state before its first change in this write. */
  #habitLog(taskId: string): HabitLog {
    const db = this.#db;
    const remember = (date: string) => {
      const key = `${taskId}\n${date}`;
      if (!this.#habitRows.has(key))
        this.#habitRows.set(key, { taskId, date, before: readHabitEntry(db, taskId, date) });
    };
    return {
      get: (date) => readHabitEntry(db, taskId, date),
      set: (entry) => {
        remember(entry.date);
        writeHabitEntry(db, taskId, entry);
      },
      unset: (date) => {
        remember(date);
        deleteHabitEntry(db, taskId, date);
      },
      count: () =>
        Number(db.prepare("SELECT count(*) AS count FROM planner_habit_log WHERE task_id = ?").get(taskId)?.count ?? 0),
      latest: (onOrBefore) => {
        const row = db
          .prepare("SELECT day FROM planner_habit_log WHERE task_id = ? AND day <= ? ORDER BY day DESC LIMIT 1")
          .get(taskId, onOrBefore);
        return row ? readHabitEntry(db, taskId, String(row.day)) : null;
      },
    };
  }

  #habitDay(id: string, date: string, done: boolean): void {
    const task = this.#readTask(id);
    this.#writable("task", task);
    if (!task.repeat) throw plannerFail("invalid", `"${task.title}" does not repeat, so it has no days to tick.`);
    this.#touch("task", id);
    const next = markHabitDay(task, this.#habitLog(id), date, done, this.#habitContext());
    if (next !== task) this.#save({ entity: "task", item: next });
    this.#summary.push(`${done ? "tick" : "untick"} ${date} of habit "${task.title}"`);
  }

  #trash(entity: PlannerEntity, id: string, trash: boolean): void {
    const entry = this.#read(entity, id);
    this.#writable(entity, entry.item);
    const at = this.#context.at;
    const next = { ...entry.item, updatedAt: at, trashedAt: trash ? at : undefined };
    const saved = entryOf(entity, next);
    if (!saved) throw plannerFail("invalid", `No ${entity} ${id}.`);
    if (!trash) Reflect.deleteProperty(saved.item, "trashedAt");
    this.#save(saved);
  }

  #refuseOrphans(id: string, deleting: ReadonlySet<string>): void {
    const children = this.#db
      .prepare("SELECT task_id FROM planner_tasks WHERE parent_id = ?")
      .all(id)
      .map((row) => String(row.task_id))
      .filter((child) => !deleting.has(child));
    if (children.length > 0) throw plannerFail("conflict", `Task ${id} still has subtasks: ${children.join(", ")}.`);
  }

  #owner(given: PlannerOwner | undefined): PlannerOwner {
    if (given) return given;
    const actor = this.#context.actor;
    return actor.kind === "agent" && this.#context.settings.defaultOwner === "chat_agent"
      ? { kind: "agent", agentId: actor.agentId }
      : { kind: "user" };
  }

  #source(given: PlannerSource | undefined): PlannerSource {
    if (given) return given;
    const kind = this.#context.actor.kind;
    return kind === "agent" ? "agent" : kind === "sync" ? "sync" : "ui";
  }

  #links(given: readonly PlannerLink[] | undefined): PlannerLink[] {
    const list = [...(given ?? [])];
    const actor = this.#context.actor;
    if (actor.kind === "agent" && this.#context.settings.capture.chatLink && !list.some((link) => link.kind === "chat"))
      list.push({ kind: "chat", agentId: actor.agentId, ...(actor.threadId ? { threadId: actor.threadId } : {}) });
    return list;
  }

  #newId(given: string | undefined, entity: PlannerEntity): string {
    if (given === undefined) return newPlannerId();
    if (readPlannerItem(this.#db, entity, given)) throw plannerFail("conflict", `A ${entity} ${given} exists already.`);
    return given;
  }

  #base(op: CreateOp) {
    const at = this.#context.at;
    return {
      id: this.#newId(op.item.id, op.entity),
      owner: this.#owner(op.item.owner),
      links: this.#links(op.item.links),
      source: this.#source(op.item.source),
      createdBy: this.#context.actor,
      createdAt: at,
      updatedAt: at,
    };
  }

  #create(op: CreateOp): void {
    const base = this.#base(op);
    let entry: PlannerEntry;
    switch (op.entity) {
      case "task": {
        const { id: _id, owner: _owner, links: _links, source: _source, ...fields } = op.item;
        const status = fields.status ?? (fields.due?.date || fields.due?.period ? "todo" : "inbox");
        const task: PlannerTask = {
          ...fields,
          ...base,
          priority: fields.priority ?? 0,
          tags: fields.tags ?? [],
          status,
          assignees: fields.assignees ?? this.#defaultAssignees(),
          drafts: [],
          order: fields.order ?? this.#nextOrder("planner_tasks"),
          ...(status === "done" ? { completedAt: base.createdAt } : {}),
        };
        if (task.parentId) this.#checkParent(task.id, task.parentId);
        entry = { entity: "task", item: task };
        break;
      }
      case "event": {
        const { id: _id, owner: _owner, links: _links, source: _source, ...fields } = op.item;
        const event: PlannerEvent = {
          ...fields,
          ...base,
          allDay: fields.allDay ?? false,
          attendees: fields.attendees ?? [],
        };
        entry = { entity: "event", item: event };
        break;
      }
      case "note": {
        const { id: _id, owner: _owner, links: _links, source: _source, ...fields } = op.item;
        const note: PlannerNote = { ...fields, ...base, bodyMd: fields.bodyMd ?? "", tags: fields.tags ?? [] };
        entry = { entity: "note", item: note };
        break;
      }
      case "view": {
        const { id: _id, owner: _owner, links: _links, source: _source, ...fields } = op.item;
        const view: PlannerView = {
          ...fields,
          ...base,
          scope: fields.scope ?? "global",
          layout: fields.layout ?? "list",
          query: fields.query ?? {},
          order: fields.order ?? this.#nextOrder("planner_views"),
        };
        entry = { entity: "view", item: view };
        break;
      }
    }
    this.#touch(op.entity, entry.item.id);
    this.#save(entry);
    this.#summary.push(`create ${op.entity} "${titleOf(entry.item)}"`);
  }

  #defaultAssignees(): string[] {
    const actor = this.#context.actor;
    return actor.kind === "agent" && this.#context.settings.defaultAssignee !== "none" ? [actor.agentId] : [];
  }

  #nextOrder(table: "planner_tasks" | "planner_views"): number {
    const row = this.#db.prepare(`SELECT MAX(sort_order) AS top FROM ${table}`).get();
    const top = row && typeof row.top === "number" ? row.top : 0;
    return Math.floor(top) + 1;
  }

  #checkParent(id: string, parentId: string): void {
    let cursor: string | undefined = parentId;
    const seen = new Set<string>([id]);
    while (cursor !== undefined) {
      if (seen.has(cursor)) throw plannerFail("conflict", "A task cannot be its own subtask.");
      seen.add(cursor);
      cursor = this.#readTask(cursor).parentId;
    }
  }

  #update(op: UpdateOp): void {
    const entry = this.#read(op.entity, op.id);
    this.#writable(op.entity, entry.item);
    const at = this.#context.at;
    let next: PlannerEntry;
    if (op.entity === "task" && entry.entity === "task") {
      const task = patched(entry.item, op.patch, at);
      this.#taskTransition(entry.item, task);
      next = { entity: "task", item: task };
    } else if (op.entity === "event" && entry.entity === "event")
      next = { entity: "event", item: patched(entry.item, op.patch, at) };
    else if (op.entity === "note" && entry.entity === "note")
      next = { entity: "note", item: patched(entry.item, op.patch, at) };
    else if (op.entity === "view" && entry.entity === "view")
      next = { entity: "view", item: patched(entry.item, op.patch, at) };
    else throw plannerFail("invalid", `No ${op.entity} ${op.id}.`);
    this.#save(next);
    this.#summary.push(`update ${op.entity} "${titleOf(next.item)}"`);
  }

  #taskTransition(before: PlannerTask, next: PlannerTask): void {
    if (next.parentId && next.parentId !== before.parentId) this.#checkParent(next.id, next.parentId);
    const done = next.status === "done";
    if (done && before.status !== "done") next.completedAt = this.#context.at;
    if (!done) Reflect.deleteProperty(next, "completedAt");
  }

  #complete(id: string, done: boolean): void {
    const task = this.#readTask(id);
    this.#writable("task", task);
    // Fork (WP-HABITS): a repeating task logs the day and moves on to its next day instead of closing.
    if (task.repeat && !this.#context.undo) {
      this.#touch("task", id);
      const log = this.#habitLog(id);
      const next = done ? tickHabit(task, log, this.#habitContext()) : untickHabit(task, log, this.#habitContext());
      this.#save({ entity: "task", item: next });
      this.#summary.push(`${done ? "check off" : "uncheck"} habit "${task.title}"`);
      return;
    }
    const next: PlannerTask = { ...task, updatedAt: this.#context.at, status: done ? "done" : "todo" };
    this.#taskTransition(task, next);
    this.#save({ entity: "task", item: next });
    this.#summary.push(`${done ? "complete" : "reopen"} task "${task.title}"`);
  }

  #move(id: string, to: PlannerMoveTarget): void {
    const task = this.#readTask(id);
    this.#writable("task", task);
    const next: PlannerTask = { ...task, updatedAt: this.#context.at };
    if (to.due === null) Reflect.deleteProperty(next, "due");
    else if (to.due !== undefined) next.due = to.due;
    if (to.status !== undefined) next.status = to.status;
    if (to.waitUntil === null) Reflect.deleteProperty(next, "waitUntil");
    else if (to.waitUntil !== undefined) next.waitUntil = to.waitUntil;
    if (to.parentId === null) Reflect.deleteProperty(next, "parentId");
    else if (to.parentId !== undefined) next.parentId = to.parentId;
    if (to.order !== undefined) next.order = to.order;
    this.#taskTransition(task, next);
    this.#save({ entity: "task", item: next });
  }

  #draft(taskId: string, input: TaskDraftInput): void {
    const task = this.#readTask(taskId);
    const draftId = input.id ?? newPlannerId();
    const previous = task.drafts.find((draft) => draft.id === draftId);
    const draft: TaskDraft = {
      ...previous,
      ...input,
      id: draftId,
      taskId,
      startedAt: input.startedAt ?? previous?.startedAt ?? this.#context.at,
    };
    const drafts = previous
      ? task.drafts.map((entry) => (entry.id === draftId ? draft : entry))
      : [...task.drafts, draft];
    if (drafts.length > PLANNER_LIMITS.drafts) throw plannerFail("refused", "This task has too many drafts.");
    this.#save({ entity: "task", item: { ...task, drafts, updatedAt: this.#context.at } });
    this.#summary.push(`${previous ? "update" : "add"} ${draft.kind} on task "${task.title}"`);
  }

  #refs(): PlannerItemRef[] {
    return [...this.#touched.values()].map(({ entity, id }) => ({ entity, id }));
  }

  #inverse(): PlannerOp {
    const ops: PlannerOp[] = [];
    const touched = [...this.#touched.values()];
    for (const entityName of PLANNER_ENTITIES) {
      const created = touched
        .filter(
          (entry) =>
            entry.entity === entityName && entry.before === null && readPlannerItem(this.#db, entityName, entry.id),
        )
        .map((entry) => entry.id);
      if (created.length > 0) ops.push({ kind: "delete", entity: entityName, ids: created });
    }
    const befores = touched.flatMap((entry) => (entry.before ? [entry.before] : []));
    const tasks = befores.flatMap((entry) => (entry.entity === "task" ? [entry.item] : []));
    const events = befores.flatMap((entry) => (entry.entity === "event" ? [entry.item] : []));
    const notes = befores.flatMap((entry) => (entry.entity === "note" ? [entry.item] : []));
    const views = befores.flatMap((entry) => (entry.entity === "view" ? [entry.item] : []));
    if (tasks.length > 0) ops.push({ kind: "put", entity: "task", items: tasks });
    if (events.length > 0) ops.push({ kind: "put", entity: "event", items: events });
    if (notes.length > 0) ops.push({ kind: "put", entity: "note", items: notes });
    if (views.length > 0) ops.push({ kind: "put", entity: "view", items: views });
    const rows = new Map<string, { set: PlannerHabitEntry[]; unset: string[] }>();
    for (const row of this.#habitRows.values()) {
      const entry = rows.get(row.taskId) ?? { set: [], unset: [] };
      if (row.before) entry.set.push(row.before);
      else entry.unset.push(row.date);
      rows.set(row.taskId, entry);
    }
    for (const [id, entry] of rows) ops.push({ kind: "habit_log", id, ...entry });
    const [only] = ops;
    return ops.length === 1 && only ? only : { kind: "batch", ops };
  }
}

function titleOf(item: PlannerItem): string {
  const name = "name" in item ? item.name : item.title;
  return name.length > 80 ? `${name.slice(0, 79)}…` : name;
}

function summarize(parts: readonly string[]): string {
  if (parts.length <= 3) return parts.join("; ");
  return `${parts.slice(0, 3).join("; ")}; and ${parts.length - 3} more`;
}

export interface PlannerOpShape {
  kinds: Set<PlannerOp["kind"]>;
  existing: PlannerItemRef[];
  drafts: { taskId: string; agentId: string }[];
}

export function plannerOpShape(op: PlannerOp): PlannerOpShape {
  const shape: PlannerOpShape = { kinds: new Set(), existing: [], drafts: [] };
  const seen = new Set<string>();
  const add = (entityName: PlannerEntity, id: string) => {
    const key = refKey(entityName, id);
    if (seen.has(key)) return;
    seen.add(key);
    shape.existing.push({ entity: entityName, id });
  };
  const visit = (inner: PlannerOp): void => {
    shape.kinds.add(inner.kind);
    switch (inner.kind) {
      case "batch":
        for (const child of inner.ops) visit(child);
        break;
      case "create":
        break;
      case "update":
        add(inner.entity, inner.id);
        break;
      case "complete":
        add("task", inner.id);
        break;
      case "move":
        for (const id of inner.ids) add("task", id);
        break;
      case "draft":
        shape.drafts.push({ taskId: inner.taskId, agentId: inner.draft.agentId });
        break;
      case "trash":
      case "restore":
      case "delete":
        for (const id of inner.ids) add(inner.entity, id);
        break;
      case "put":
        for (const item of inner.items) add(inner.entity, item.id);
        break;
      case "habit":
      case "habit_log":
        add("task", inner.id);
        break;
    }
  };
  visit(op);
  return shape;
}

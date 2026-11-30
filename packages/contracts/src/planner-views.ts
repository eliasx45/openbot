/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): saved views. A view is a filter, a grouping, a sort and a layout kept
 * under a name (Woday "What views are and what they remember"). `runPlannerView` is the one runner: the backend
 * (`plan_run_view`, the Views page, view blocks) and the Tasks and Calendar tabs call it on the same records, so
 * an agent sees exactly what the tab shows. Dates are relative and resolved at run time from `today`.
 */
import {
  isPlannerView,
  PLANNER_DRAFT_GROUPS,
  PLANNER_PRIORITIES,
  PLANNER_SOURCES,
  PLANNER_TASK_STATUSES,
  PLANNER_VIEW_DUE_PRESETS,
  PLANNER_VIEW_LAYOUTS,
  type PlannerEntity,
  type PlannerEvent,
  type PlannerNote,
  type PlannerPage,
  type PlannerTask,
  type PlannerView,
  type PlannerViewDuePreset,
  type PlannerViewLayout,
  type PlannerViewPatch,
  type PlannerViewQuery,
} from "./planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  PLANNER_TASK_GROUP_BYS,
  PLANNER_TASK_SORTS,
  PLANNER_USER_OWNER,
  type PlannerTaskFilter,
  type PlannerTaskGroupBy,
  type PlannerTaskSort,
  plannerAddDays,
  plannerDateGroupKey,
  plannerDraftGroup,
  plannerTaskBot,
  plannerTaskComparator,
  plannerTaskDone,
  plannerTaskGroups,
  plannerTaskIndex,
} from "./planner-task-groups";
import { isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const PLANNER_VIEW_TYPES = ["task", "event", "note"] as const;
export type PlannerViewType = (typeof PLANNER_VIEW_TYPES)[number];

/** Group by: the Tasks page's groupings plus "type" (Woday's Task / Event / Note). */
export const PLANNER_VIEW_GROUP_BYS = ["none", "type", "date", "status", "priority", "tag", "owner", "draft"] as const;
export type PlannerViewGroupBy = (typeof PLANNER_VIEW_GROUP_BYS)[number];

export const PLANNER_VIEW_SORTS = PLANNER_TASK_SORTS;
export type PlannerViewSort = PlannerTaskSort;

/** The details a view shows on rows, cards and table columns. */
export const PLANNER_VIEW_FIELDS = [
  "date",
  "priority",
  "status",
  "tags",
  "bot",
  "source",
  "location",
  "drafts",
] as const;
export type PlannerViewField = (typeof PLANNER_VIEW_FIELDS)[number];
export const DEFAULT_PLANNER_VIEW_FIELDS: readonly PlannerViewField[] = ["date", "priority", "tags", "bot"];

/** Pages that carry view tabs. */
export const PLANNER_VIEW_TAB_PAGES = ["planner-tasks", "calendar", "collections"] as const;
export type PlannerViewTabPage = (typeof PLANNER_VIEW_TAB_PAGES)[number];

export const PLANNER_VIEW_TEMPLATES = ["today", "this_week", "waiting_on_bots", "drafts_to_review", "overdue"] as const;
export type PlannerViewTemplate = (typeof PLANNER_VIEW_TEMPLATES)[number];

/** What a view remembers, without its identity: the part that edits change and Save writes back. */
export interface PlannerViewSpec {
  name: string;
  icon?: string | undefined;
  scope: PlannerView["scope"];
  page?: PlannerPage | undefined;
  layout: PlannerViewLayout;
  query: PlannerViewQuery;
  group?: string | undefined;
  sort?: string | undefined;
  sortDesc?: boolean | undefined;
  fields?: string[] | undefined;
  calendar?: PlannerView["calendar"];
  collection?: PlannerView["collection"];
}

const SPEC_KEYS = [
  "name",
  "icon",
  "scope",
  "page",
  "layout",
  "query",
  "group",
  "sort",
  "sortDesc",
  "fields",
  "calendar",
  "collection",
] as const satisfies readonly (keyof PlannerViewSpec)[];

export function plannerViewSpec(view: PlannerViewSpec): PlannerViewSpec {
  const spec: PlannerViewSpec = { name: view.name, scope: view.scope, layout: view.layout, query: view.query };
  for (const key of SPEC_KEYS) if (view[key] !== undefined) Object.assign(spec, { [key]: view[key] });
  return spec;
}

function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (!isDynamicRecord(value)) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`)
    .join(",")}}`;
}

/** Two specs that show the same thing (key order and `undefined` fields do not count). */
export function plannerViewSpecEqual(left: PlannerViewSpec, right: PlannerViewSpec): boolean {
  return sortedJson(plannerViewSpec(left)) === sortedJson(plannerViewSpec(right));
}

/** The patch that turns `saved` into `draft`: changed keys, and `null` for the ones the draft dropped. */
export function plannerViewPatch(saved: PlannerViewSpec, draft: PlannerViewSpec): PlannerViewPatch {
  const patch: PlannerViewPatch = {};
  for (const key of SPEC_KEYS) {
    const before = saved[key];
    const after = draft[key];
    if (sortedJson(before) === sortedJson(after)) continue;
    Object.assign(patch, { [key]: after === undefined ? null : after });
  }
  return patch;
}

export function plannerViewGroupBy(view: Pick<PlannerViewSpec, "group">): PlannerViewGroupBy {
  return isOneOf(PLANNER_VIEW_GROUP_BYS, view.group) ? view.group : "none";
}

export function plannerViewSort(view: Pick<PlannerViewSpec, "sort">): PlannerViewSort {
  return isOneOf(PLANNER_VIEW_SORTS, view.sort) ? view.sort : "manual";
}

export function plannerViewFields(view: Pick<PlannerViewSpec, "fields">): PlannerViewField[] {
  if (!view.fields) return [...DEFAULT_PLANNER_VIEW_FIELDS];
  return view.fields.filter((field): field is PlannerViewField => isOneOf(PLANNER_VIEW_FIELDS, field));
}

/** Filters that only tasks have: setting one leaves events and notes out (Woday's rule). */
function taskOnlyFilter(query: PlannerViewQuery): boolean {
  return Boolean(
    query.status?.length ||
      query.priority?.length ||
      query.sources?.length ||
      query.recurring ||
      query.owners?.length ||
      query.assignees?.length ||
      query.draftStates?.length ||
      query.drafts?.length,
  );
}

/** The item types a view looks at. */
export function plannerViewTypes(query: PlannerViewQuery): Set<PlannerViewType> {
  const wanted = query.entities?.filter((entity): entity is PlannerViewType => isOneOf(PLANNER_VIEW_TYPES, entity));
  const types = new Set<PlannerViewType>(wanted && wanted.length > 0 ? wanted : PLANNER_VIEW_TYPES);
  if (taskOnlyFilter(query)) {
    types.delete("event");
    types.delete("note");
  }
  return types;
}

/* ------------------------------------------------------------------ dates */

function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function weekEnd(date: string): string {
  return plannerAddDays(date, (7 - weekday(date)) % 7);
}

function monthEnd(date: string): string {
  const [year = "1970", month = "1"] = date.split("-");
  return new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10);
}

/** A due filter resolved for one day. Dates are inclusive. */
export type PlannerViewDueRange =
  | { kind: "any" }
  | { kind: "overdue" }
  | { kind: "none" }
  | { kind: "dated" }
  | { kind: "range"; from: string | null; to: string | null; dayOnly: boolean };

export function plannerViewDueRange(query: PlannerViewQuery, today: string): PlannerViewDueRange {
  const due = query.due;
  if (!due) return { kind: "any" };
  const range = (from: string | null, to: string | null, dayOnly = false): PlannerViewDueRange => ({
    kind: "range",
    from,
    to,
    dayOnly,
  });
  switch (due.preset) {
    case "overdue":
      return { kind: "overdue" };
    case "today":
      return range(today, today, true);
    case "tomorrow":
      return range(plannerAddDays(today, 1), plannerAddDays(today, 1), true);
    case "this_week":
      return range(today, weekEnd(today));
    case "next_7_days":
      return range(today, plannerAddDays(today, 6));
    case "next_30_days":
      return range(today, plannerAddDays(today, 29));
    case "this_month":
      return range(today, monthEnd(today));
    case "upcoming":
      return range(today, null);
    case "has_date":
      return { kind: "dated" };
    case "no_date":
      return { kind: "none" };
    case undefined:
      break;
  }
  if (due.overdue) return { kind: "overdue" };
  if (due.none) return { kind: "none" };
  if (due.fromDays === undefined && due.toDays === undefined) return { kind: "any" };
  return range(
    due.fromDays === undefined ? null : plannerAddDays(today, due.fromDays),
    due.toDays === undefined ? null : plannerAddDays(today, due.toDays),
  );
}

function overlaps(start: string, end: string, from: string | null, to: string | null): boolean {
  return (from === null || end >= from) && (to === null || start <= to);
}

function taskSpan(task: PlannerTask): [string, string] | null {
  const due = task.due;
  if (!due?.date || due.period === "someday") return null;
  if (due.period === "week") return [due.date, plannerAddDays(due.date, 6)];
  if (due.period === "month") return [due.date, monthEnd(due.date)];
  return [due.date, due.date];
}

function taskDueMatches(task: PlannerTask, range: PlannerViewDueRange, today: string): boolean {
  switch (range.kind) {
    case "any":
      return true;
    case "overdue":
      return !plannerTaskDone(task) && plannerDateGroupKey(task, today) === "overdue";
    case "none":
      return taskSpan(task) === null;
    case "dated":
      return taskSpan(task) !== null;
    case "range": {
      // Upcoming is the Tasks page's: dated today or later.
      if (range.to === null && range.from !== null && !range.dayOnly)
        return task.due?.date !== undefined && task.due.date >= range.from;
      const span = taskSpan(task);
      if (!span) return false;
      if (range.dayOnly) return !task.due?.period && overlaps(span[0], span[1], range.from, range.to);
      return overlaps(span[0], span[1], range.from, range.to);
    }
  }
}

function spanMatches(span: [string, string] | null, range: PlannerViewDueRange): boolean {
  switch (range.kind) {
    case "any":
      return true;
    case "overdue":
      return false;
    case "none":
      return span === null;
    case "dated":
      return span !== null;
    case "range":
      return span !== null && overlaps(span[0], span[1], range.from, range.to);
  }
}

function eventSpan(event: PlannerEvent): [string, string] {
  return [event.start.slice(0, 10), event.end.slice(0, 10)];
}

/* ------------------------------------------------------------------ matching */

export interface PlannerViewContext {
  today: string;
  /** Folder views by id, for the Folders filter. */
  folders?: ReadonlyMap<string, Pick<PlannerView, "query">> | undefined;
  /** Bot order for the owner groups (the agents list). */
  bots?: readonly string[] | undefined;
}

function lowerSet(list: readonly string[] | undefined): Set<string> | null {
  return list && list.length > 0 ? new Set(list.map((entry) => entry.toLowerCase())) : null;
}

function folderTags(query: PlannerViewQuery, context: PlannerViewContext): Set<string> | null {
  if (!query.folders?.length) return null;
  const tags = new Set<string>();
  for (const id of query.folders)
    for (const tag of context.folders?.get(id)?.query.tags ?? []) tags.add(tag.toLowerCase());
  return tags;
}

function textMatches(text: string, ...values: (string | undefined)[]): boolean {
  return values.some((value) => value?.toLowerCase().includes(text) ?? false);
}

function anyTag(tags: readonly string[], wanted: Set<string> | null): boolean {
  if (!wanted) return true;
  return tags.some((tag) => wanted.has(tag.toLowerCase()));
}

export interface PlannerViewMatchers {
  types: Set<PlannerViewType>;
  task: (task: PlannerTask) => boolean;
  event: (event: PlannerEvent) => boolean;
  note: (note: PlannerNote) => boolean;
}

export function plannerViewMatchers(query: PlannerViewQuery, context: PlannerViewContext): PlannerViewMatchers {
  const types = plannerViewTypes(query);
  const today = context.today;
  const due = plannerViewDueRange(query, today);
  const tags = lowerSet(query.tags);
  const folders = folderTags(query, context);
  const text = query.text?.trim().toLowerCase() ?? "";
  const status = query.status?.length ? new Set(query.status) : null;
  const priority = query.priority?.length ? new Set<number>(query.priority) : null;
  const sources = query.sources?.length ? new Set<string>(query.sources) : null;
  const owners = query.owners?.length ? new Set(query.owners) : null;
  const assignees = query.assignees?.length ? new Set(query.assignees) : null;
  const draftStates = query.draftStates?.length ? new Set<string>(query.draftStates) : null;
  const drafts = query.drafts?.length ? new Set<string>(query.drafts) : null;
  const hideDone = query.hideCompleted === true || query.includeDone === false;
  const common = (itemTags: readonly string[]) => anyTag(itemTags, tags) && anyTag(itemTags, folders);
  const task = (item: PlannerTask): boolean => {
    if (!types.has("task") || item.trashedAt) return false;
    if (hideDone && plannerTaskDone(item)) return false;
    if (status && !status.has(item.status)) return false;
    if (priority && !priority.has(item.priority)) return false;
    if (sources && !sources.has(item.source)) return false;
    if (query.recurring && !item.repeat) return false;
    if (owners && !owners.has(plannerTaskBot(item) ?? PLANNER_USER_OWNER)) return false;
    if (assignees) {
      const list = item.assignees.length > 0 ? item.assignees : ["none"];
      if (!list.some((id) => assignees.has(id))) return false;
    }
    if (draftStates && !item.drafts.some((draft) => draftStates.has(draft.state))) return false;
    if (drafts && !drafts.has(plannerDraftGroup(item))) return false;
    if (!taskDueMatches(item, due, today)) return false;
    if (!common(item.tags)) return false;
    return text === "" || textMatches(text, item.title, item.notes);
  };
  const event = (item: PlannerEvent): boolean => {
    if (!types.has("event") || item.trashedAt) return false;
    if (!spanMatches(eventSpan(item), due)) return false;
    if (!common([])) return false;
    return text === "" || textMatches(text, item.title, item.notes, item.location);
  };
  const note = (item: PlannerNote): boolean => {
    if (!types.has("note") || item.trashedAt) return false;
    if (!spanMatches(item.date ? [item.date, item.date] : null, due)) return false;
    if (!common(item.tags)) return false;
    return text === "" || textMatches(text, item.title, item.bodyMd);
  };
  return { types, task, event, note };
}

/* ------------------------------------------------------------------ running */

export type PlannerViewEntry =
  | { entity: "task"; item: PlannerTask }
  | { entity: "event"; item: PlannerEvent }
  | { entity: "note"; item: PlannerNote };

export interface PlannerViewGroup {
  key: string;
  items: PlannerViewEntry[];
}

export interface PlannerViewResult {
  today: string;
  total: number;
  groups: PlannerViewGroup[];
}

export interface PlannerViewData {
  tasks: readonly PlannerTask[];
  events?: readonly PlannerEvent[] | undefined;
  notes?: readonly PlannerNote[] | undefined;
}

const TASK_ONLY_FILTER: PlannerTaskFilter = { ...DEFAULT_PLANNER_TASK_FILTER, show: "all", includeDone: true };

function entryDate(entry: PlannerViewEntry): string {
  switch (entry.entity) {
    case "task":
      return `${entry.item.due?.date ?? "9999-99-99"}T${entry.item.due?.time ?? "99:99"}`;
    case "event":
      return entry.item.allDay ? `${entry.item.start.slice(0, 10)}T00:00` : entry.item.start;
    case "note":
      return `${entry.item.date ?? "9999-99-99"}T99:99`;
  }
}

function entryTitle(entry: PlannerViewEntry): string {
  return entry.item.title;
}

function entryPriority(entry: PlannerViewEntry): number {
  return entry.entity === "task" ? entry.item.priority : 0;
}

function entryComparator(sort: PlannerViewSort, descending: boolean) {
  const tasks = plannerTaskComparator(sort);
  const byId = (left: PlannerViewEntry, right: PlannerViewEntry) =>
    left.item.id < right.item.id ? -1 : left.item.id > right.item.id ? 1 : 0;
  const ascending = (left: PlannerViewEntry, right: PlannerViewEntry): number => {
    if (left.entity === "task" && right.entity === "task") return tasks(left.item, right.item);
    switch (sort) {
      case "created":
        return right.item.createdAt.localeCompare(left.item.createdAt) || byId(left, right);
      case "modified":
        return right.item.updatedAt.localeCompare(left.item.updatedAt) || byId(left, right);
      case "priority":
        return entryPriority(right) - entryPriority(left) || entryDate(left).localeCompare(entryDate(right));
      case "title":
        return entryTitle(left).localeCompare(entryTitle(right)) || byId(left, right);
      default:
        return entryDate(left).localeCompare(entryDate(right)) || byId(left, right);
    }
  };
  return descending ? (left: PlannerViewEntry, right: PlannerViewEntry) => ascending(right, left) : ascending;
}

function mixedDateKey(entry: PlannerViewEntry, today: string): string {
  if (entry.entity === "task") return plannerDateGroupKey(entry.item, today);
  const date = entry.entity === "event" ? entry.item.start.slice(0, 10) : entry.item.date;
  if (!date) return "nodate";
  if (entry.entity === "event" && entry.item.end.slice(0, 10) >= today && date < today) return `day:${today}`;
  if (date < today) return "earlier";
  if (date < plannerAddDays(today, 7)) return `day:${date}`;
  return `month:${date.slice(0, 7)}`;
}

function mixedKeys(entry: PlannerViewEntry, groupBy: PlannerViewGroupBy, today: string): string[] {
  if (groupBy === "none") return ["all"];
  if (groupBy === "type") return [`type:${entry.entity}`];
  if (groupBy === "date") return [mixedDateKey(entry, today)];
  if (groupBy === "tag") {
    const tags = entry.entity === "event" ? [] : entry.item.tags;
    return tags.length > 0 ? tags.map((tag) => `tag:${tag}`) : ["tag:"];
  }
  if (entry.entity !== "task") return [`type:${entry.entity}`];
  const task = entry.item;
  switch (groupBy) {
    case "status":
      return [`status:${task.status === "cancelled" ? "done" : task.status}`];
    case "priority":
      return [`priority:${task.priority}`];
    case "owner":
      return [`owner:${plannerTaskBot(task) ?? PLANNER_USER_OWNER}`];
    case "draft":
      return [`draft:${plannerDraftGroup(task)}`];
  }
}

const KIND_RANK: Record<string, number> = {
  earlier: 0,
  inbox: 1,
  overdue: 2,
  day: 3,
  week: 4,
  month: 5,
  waiting: 6,
  someday: 7,
  nodate: 8,
  done: 9,
  type: 10,
};
const DRAFT_RANK = new Map<string, number>(PLANNER_DRAFT_GROUPS.map((group, rank) => [group, rank]));
const STATUS_RANK = ["inbox", "todo", "in_progress", "waiting", "done"];
const TYPE_RANK = ["task", "event", "note"];

function keyRank(key: string, bots: readonly string[]): [number, string] {
  const colon = key.indexOf(":");
  const kind = colon < 0 ? key : key.slice(0, colon);
  const value = colon < 0 ? "" : key.slice(colon + 1);
  switch (kind) {
    case "status":
      return [STATUS_RANK.indexOf(value), ""];
    case "priority":
      return [3 - Number(value), ""];
    case "draft":
      return [DRAFT_RANK.get(value) ?? 0, ""];
    case "owner":
      return [value === PLANNER_USER_OWNER ? -1 : bots.includes(value) ? bots.indexOf(value) : bots.length, value];
    case "tag":
      return [value === "" ? 1 : 0, value.toLowerCase()];
    case "type":
      return [100 + TYPE_RANK.indexOf(value), ""];
    default:
      return [KIND_RANK[kind] ?? 50, value];
  }
}

function compareKeys(left: string, right: string, bots: readonly string[]): number {
  const [leftRank, leftText] = keyRank(left, bots);
  const [rightRank, rightText] = keyRank(right, bots);
  return leftRank - rightRank || (leftText < rightText ? -1 : leftText > rightText ? 1 : 0);
}

/** True when a view looks at tasks only, so the Tasks page's own grouping runs it. */
export function plannerViewTaskOnly(spec: Pick<PlannerViewSpec, "query" | "group">): boolean {
  const types = plannerViewTypes(spec.query);
  return types.size === 1 && types.has("task") && plannerViewGroupBy(spec) !== "type";
}

/**
 * Runs a view over records. A task-only view groups exactly as the Tasks page does (`plannerTaskGroups`, with
 * subtasks under a shown parent left out of the groups); a mixed view groups tasks, events and notes together.
 */
export function runPlannerView(
  spec: Pick<PlannerViewSpec, "query" | "group" | "sort" | "sortDesc">,
  data: PlannerViewData,
  context: PlannerViewContext,
): PlannerViewResult {
  const match = plannerViewMatchers(spec.query, context);
  const groupBy = plannerViewGroupBy(spec);
  const sort = plannerViewSort(spec);
  const descending = spec.sortDesc === true;
  const bots = context.bots ?? [];
  if (plannerViewTaskOnly(spec)) {
    const tasks = data.tasks.filter(match.task);
    const groups = plannerTaskGroups(
      tasks,
      TASK_ONLY_FILTER,
      {
        groupBy: groupBy === "type" ? "none" : (groupBy satisfies PlannerTaskGroupBy),
        sort,
        sortDesc: descending,
        today: context.today,
        bots,
      },
      plannerTaskIndex(data.tasks),
    );
    const result = groups.map((group) => ({
      key: group.key,
      items: group.tasks.map((task): PlannerViewEntry => ({ entity: "task", item: task })),
    }));
    return { today: context.today, total: countItems(result), groups: result };
  }
  const entries: PlannerViewEntry[] = [];
  const shownTasks = new Set<string>();
  for (const task of data.tasks)
    if (match.task(task)) {
      shownTasks.add(task.id);
      entries.push({ entity: "task", item: task });
    }
  for (const event of data.events ?? []) if (match.event(event)) entries.push({ entity: "event", item: event });
  for (const note of data.notes ?? []) if (match.note(note)) entries.push({ entity: "note", item: note });
  const buckets = new Map<string, PlannerViewEntry[]>();
  for (const entry of entries) {
    if (entry.entity === "task" && entry.item.parentId && shownTasks.has(entry.item.parentId)) continue;
    for (const key of mixedKeys(entry, groupBy, context.today)) {
      const list = buckets.get(key);
      if (list) list.push(entry);
      else buckets.set(key, [entry]);
    }
  }
  const compare = entryComparator(sort, descending);
  const groups = [...buckets.entries()]
    .sort(([left], [right]) => compareKeys(left, right, bots))
    .map(([key, items]) => ({ key, items: items.sort(compare) }));
  return { today: context.today, total: countItems(groups), groups };
}

function countItems(groups: readonly PlannerViewGroup[]): number {
  const seen = new Set<string>();
  for (const group of groups) for (const entry of group.items) seen.add(`${entry.entity}:${entry.item.id}`);
  return seen.size;
}

/** The items in view order, each once (a task with two tags is in two tag groups). */
export function plannerViewEntries(result: PlannerViewResult): PlannerViewEntry[] {
  const seen = new Set<string>();
  const list: PlannerViewEntry[] = [];
  for (const group of result.groups)
    for (const entry of group.items) {
      const key = `${entry.entity}:${entry.item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(entry);
    }
  return list;
}

/* ------------------------------------------------------------------ templates and tabs */

/** Woday's templates and the bot-aware ones (Waiting on bots, Drafts to review), ready to name and save. */
export function plannerViewTemplate(template: PlannerViewTemplate): Omit<PlannerViewSpec, "name" | "scope"> {
  switch (template) {
    case "today":
      return {
        icon: "sun",
        layout: "list",
        query: { entities: ["task", "event"], due: { preset: "today" } },
        group: "none",
        sort: "due",
      };
    case "this_week":
      return {
        icon: "calendar",
        layout: "list",
        query: { entities: ["task", "event"], due: { preset: "this_week" } },
        group: "date",
        sort: "due",
      };
    case "waiting_on_bots":
      return {
        icon: "bot",
        layout: "list",
        query: { entities: ["task"], drafts: ["running"], hideCompleted: true },
        group: "owner",
        sort: "modified",
      };
    case "drafts_to_review":
      return {
        icon: "inbox",
        layout: "list",
        query: { entities: ["task"], drafts: ["ready"], hideCompleted: true },
        group: "owner",
        sort: "modified",
      };
    case "overdue":
      return {
        icon: "alarm",
        layout: "list",
        query: { entities: ["task"], due: { preset: "overdue" }, hideCompleted: true },
        group: "none",
        sort: "due",
      };
  }
}

/** A new view's start: everything, newest first (Woday: "A blank view starts by showing everything"). */
export function plannerBlankView(page: PlannerPage | undefined): Omit<PlannerViewSpec, "name" | "scope"> {
  if (page === "planner-tasks") return { layout: "list", query: { entities: ["task"] }, group: "date", sort: "manual" };
  if (page === "calendar")
    return { layout: "calendar", query: { entities: ["task", "event"] }, calendar: { view: "week" } };
  return { layout: "list", query: {}, group: "none", sort: "created" };
}

/** The Tasks page's own filter as a view query, so "+" saves what the page shows. */
export function plannerViewQueryFromTaskFilter(filter: PlannerTaskFilter): PlannerViewQuery {
  const query: PlannerViewQuery = { entities: ["task"] };
  switch (filter.show) {
    case "upcoming":
      query.due = { preset: "upcoming" };
      query.hideCompleted = true;
      break;
    case "overdue":
      query.due = { preset: "overdue" };
      query.hideCompleted = true;
      break;
    case "waiting":
      query.status = ["waiting"];
      break;
    case "done":
      query.status = ["done", "cancelled"];
      break;
    case "all":
      if (!filter.includeDone) query.hideCompleted = true;
      break;
  }
  if (filter.priorities.length > 0) query.priority = [...filter.priorities];
  if (filter.tags.length > 0) query.tags = [...filter.tags];
  if (filter.owners.length > 0) query.owners = [...filter.owners];
  if (filter.sources.length > 0) query.sources = [...filter.sources];
  if (filter.text.trim() !== "") query.text = filter.text.trim();
  return query;
}

/** Where a view shows, in words: for the Views page and `plan_list_views`. */
export function plannerViewPlace(view: Pick<PlannerView, "scope" | "page">): string {
  if (view.scope === "page" && view.page) return `page:${view.page}`;
  return view.scope;
}

/* ------------------------------------------------------------------ guards */

export function isPlannerViewDuePreset(value: unknown): value is PlannerViewDuePreset {
  return isOneOf(PLANNER_VIEW_DUE_PRESETS, value);
}

function isList(value: unknown, guard: (entry: unknown) => boolean): boolean {
  return value === undefined || (Array.isArray(value) && value.every(guard));
}

export function isPlannerViewQuery(value: unknown): value is PlannerViewQuery {
  if (!isDynamicRecord(value)) return false;
  const due = value.due;
  return (
    isList(value.entities, (entry) => isOneOf(PLANNER_VIEW_TYPES, entry) || entry === "view") &&
    isList(value.status, (entry) => isOneOf(PLANNER_TASK_STATUSES, entry)) &&
    isList(value.priority, (entry) => isOneOf(PLANNER_PRIORITIES, entry)) &&
    isList(value.tags, isString) &&
    isList(value.owners, isString) &&
    isList(value.assignees, isString) &&
    isList(value.sources, (entry) => isOneOf(PLANNER_SOURCES, entry)) &&
    isList(value.drafts, (entry) => isOneOf(PLANNER_DRAFT_GROUPS, entry)) &&
    isList(value.folders, isString) &&
    (value.text === undefined || isString(value.text)) &&
    (due === undefined ||
      (isDynamicRecord(due) &&
        (due.preset === undefined || isPlannerViewDuePreset(due.preset)) &&
        (due.fromDays === undefined || isNumber(due.fromDays)) &&
        (due.toDays === undefined || isNumber(due.toDays))))
  );
}

export function isPlannerViewSpec(value: unknown): value is PlannerViewSpec {
  return (
    isDynamicRecord(value) &&
    isString(value.name) &&
    isOneOf(["global", "folder", "tag", "page"], value.scope) &&
    isOneOf(PLANNER_VIEW_LAYOUTS, value.layout) &&
    isPlannerViewQuery(value.query)
  );
}

/** The entities a view block or tab refreshes for. */
export function plannerViewWatches(spec: Pick<PlannerViewSpec, "query">): Set<PlannerEntity> {
  const watched = new Set<PlannerEntity>(plannerViewTypes(spec.query));
  watched.add("view");
  return watched;
}

/** The Tasks page grouping for a view (the Tasks page has no "type" grouping). */
export function plannerViewTaskGroupBy(spec: Pick<PlannerViewSpec, "group">): PlannerTaskGroupBy {
  const group = plannerViewGroupBy(spec);
  return isOneOf(PLANNER_TASK_GROUP_BYS, group) ? group : "none";
}

/* ------------------------------------------------------------------ runs over IPC */

export interface PlannerViewListQuery {
  scope?: PlannerView["scope"] | undefined;
  page?: PlannerPage | undefined;
}

export function isPlannerViewList(value: unknown): value is PlannerView[] {
  return Array.isArray(value) && value.every(isPlannerView);
}

/** How many rows one run returns at most; the Views page asks for more as it scrolls. */
export const PLANNER_VIEW_RUN_LIMIT = 2_000;

export interface PlannerViewRunInput {
  /** A saved view. */
  id?: string | undefined;
  /** An unsaved spec (a view with temporary edits); wins over `id` for what runs. */
  view?: PlannerViewSpec | undefined;
  /** The renderer's today, so the page and its runs agree around midnight. */
  today?: string | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
}

export interface PlannerViewRunRow {
  group: string;
  entry: PlannerViewEntry;
}

export interface PlannerViewRun {
  viewId: string | null;
  /** The saved view is gone (deleted or in the trash). */
  missing: boolean;
  today: string;
  total: number;
  groups: { key: string; count: number }[];
  rows: PlannerViewRunRow[];
  offset: number;
  more: boolean;
  /** Every tag on the items the view looks at (for its Tags filter), sorted. */
  tags?: string[] | undefined;
}

/** Every tag on the records, case-insensitively once, sorted. */
export function plannerViewTags(data: PlannerViewData): string[] {
  const seen = new Map<string, string>();
  for (const task of data.tasks)
    for (const tag of task.tags) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  for (const note of data.notes ?? [])
    for (const tag of note.tags) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  return [...seen.values()].sort((left, right) => left.localeCompare(right));
}

/** One page of a result as rows (group key and item), in view order. */
export function plannerViewRun(
  result: PlannerViewResult,
  options: { viewId: string | null; offset?: number | undefined; limit?: number | undefined },
): PlannerViewRun {
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.min(Math.max(options.limit ?? PLANNER_VIEW_RUN_LIMIT, 1), PLANNER_VIEW_RUN_LIMIT);
  const rows: PlannerViewRunRow[] = [];
  let index = 0;
  for (const group of result.groups)
    for (const entry of group.items) {
      if (index >= offset && rows.length < limit) rows.push({ group: group.key, entry });
      index += 1;
    }
  return {
    viewId: options.viewId,
    missing: false,
    today: result.today,
    total: result.total,
    groups: result.groups.map((group) => ({ key: group.key, count: group.items.length })),
    rows,
    offset,
    more: offset + rows.length < index,
  };
}

export function missingPlannerViewRun(viewId: string, today: string): PlannerViewRun {
  return { viewId, missing: true, today, total: 0, groups: [], rows: [], offset: 0, more: false };
}

function isEntry(value: unknown): value is PlannerViewEntry {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.item)) return false;
  const item = value.item;
  if (!isString(item.id) || !isString(item.title) || !isString(item.createdAt) || !isString(item.updatedAt))
    return false;
  if (value.entity === "task") return isOneOf(PLANNER_TASK_STATUSES, item.status) && Array.isArray(item.tags);
  if (value.entity === "event") return isString(item.start) && isString(item.end);
  return value.entity === "note" && isString(item.bodyMd);
}

export function isPlannerViewRun(value: unknown): value is PlannerViewRun {
  return (
    isDynamicRecord(value) &&
    (value.viewId === null || isString(value.viewId)) &&
    typeof value.missing === "boolean" &&
    isString(value.today) &&
    isNumber(value.total) &&
    isNumber(value.offset) &&
    typeof value.more === "boolean" &&
    Array.isArray(value.groups) &&
    value.groups.every((group) => isDynamicRecord(group) && isString(group.key) && isNumber(group.count)) &&
    Array.isArray(value.rows) &&
    value.rows.every((row) => isDynamicRecord(row) && isString(row.group) && isEntry(row.entry))
  );
}

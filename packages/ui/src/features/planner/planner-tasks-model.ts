import type {
  PlannerDue,
  PlannerOp,
  PlannerPriority,
  PlannerSource,
  PlannerTask,
  PlannerTaskPatch,
  PlannerTaskStatus,
} from "@openbot/contracts/planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  PLANNER_DRAFT_GROUPS,
  PLANNER_USER_OWNER,
  type PlannerDraftGroup,
  type PlannerTaskFilter,
  type PlannerTaskGroup,
  type PlannerTaskGroupBy,
  type PlannerTaskIndex,
  type PlannerTaskLayout,
  type PlannerTaskShow,
  type PlannerTaskSort,
  plannerAddDays,
  plannerPriorityFrom,
  plannerStatusFrom,
  plannerSubtaskCount,
} from "@openbot/contracts/planner-task-groups";
import type { AppTextKey } from "@openbot/i18n";
import type { AgentProfile } from "../../data";
import type { TextValue } from "../../text";

export interface PlannerTasksViewState {
  layout: PlannerTaskLayout;
  groupBy: PlannerTaskGroupBy;
  sort: PlannerTaskSort;
  /** Fork (WP-VIEWS): a saved view's descending sort. */
  sortDesc?: boolean | undefined;
  filter: PlannerTaskFilter;
  collapsed: string[];
  pills: boolean;
}

export const DEFAULT_PLANNER_TASKS_VIEW: PlannerTasksViewState = {
  layout: "list",
  groupBy: "date",
  sort: "manual",
  filter: DEFAULT_PLANNER_TASK_FILTER,
  collapsed: ["done", "status:done"],
  pills: false,
};

export interface PlannerTaskAgent {
  id: string;
  name: string;
  avatar?: Pick<AgentProfile, "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl"> | undefined;
}

export type PlannerTaskRunState = "running" | "waiting" | "done" | "failed" | "idle";

export interface PlannerTaskRun {
  key: string;
  kind: "run" | "chat" | "draft";
  agentId: string;
  threadId: string | null;
  title: string;
  state: PlannerTaskRunState;
}

export type PlannerTaskRow =
  | { kind: "group"; key: string; group: PlannerTaskGroup; collapsed: boolean }
  | {
      kind: "task";
      key: string;
      groupKey: string;
      task: PlannerTask;
      depth: number;
      childCount: number;
      expanded: boolean;
      subtasks: { done: number; total: number } | null;
    }
  | { kind: "add"; key: string; groupKey: string };

export const GROUP_ROW_SIZE = 44;
export const LIST_ROW_SIZE = 54;
export const TABLE_ROW_SIZE = 36;
export const BOARD_CARD_SIZE = 76;

export function plannerTaskRows(
  groups: readonly PlannerTaskGroup[],
  index: PlannerTaskIndex,
  options: { collapsed: ReadonlySet<string>; expanded?: ReadonlySet<string>; table: boolean; headers: boolean },
): PlannerTaskRow[] {
  const rows: PlannerTaskRow[] = [];
  const pushTask = (task: PlannerTask, groupKey: string, depth: number) => {
    const children = index.children.get(task.id) ?? [];
    const expanded = options.table && (options.expanded?.has(task.id) ?? false);
    rows.push({
      kind: "task",
      key: `${groupKey}|${task.id}`,
      groupKey,
      task,
      depth,
      childCount: children.length,
      expanded,
      subtasks: plannerSubtaskCount(index, task.id),
    });
    if (expanded && depth < 6) for (const child of children) pushTask(child, groupKey, depth + 1);
  };
  for (const group of groups) {
    const collapsed = options.collapsed.has(group.key);
    if (options.headers) rows.push({ kind: "group", key: `group|${group.key}`, group, collapsed });
    if (collapsed && options.headers) continue;
    for (const task of group.tasks) pushTask(task, group.key, 0);
    if (options.table && group.droppable) rows.push({ kind: "add", key: `add|${group.key}`, groupKey: group.key });
  }
  return rows;
}

export const STATUS_LABEL = {
  inbox: "app.planner.tasks.status.inbox",
  todo: "app.planner.tasks.status.todo",
  in_progress: "app.planner.tasks.status.inProgress",
  waiting: "app.planner.tasks.status.waiting",
  done: "app.planner.tasks.status.done",
  cancelled: "app.planner.tasks.status.cancelled",
} as const satisfies Record<PlannerTaskStatus, AppTextKey>;

export const PRIORITY_LABEL = {
  0: "app.planner.tasks.priority.none",
  1: "app.planner.tasks.priority.low",
  2: "app.planner.tasks.priority.medium",
  3: "app.planner.tasks.priority.high",
} as const satisfies Record<PlannerPriority, AppTextKey>;

export const LAYOUT_LABEL = {
  list: "app.planner.tasks.layout.list",
  board: "app.planner.tasks.layout.board",
  table: "app.planner.tasks.layout.table",
} as const satisfies Record<PlannerTaskLayout, AppTextKey>;

export const GROUP_BY_LABEL = {
  date: "app.planner.tasks.groupBy.date",
  status: "app.planner.tasks.groupBy.status",
  owner: "app.planner.tasks.groupBy.owner",
  priority: "app.planner.tasks.groupBy.priority",
  tag: "app.planner.tasks.groupBy.tag",
  draft: "app.planner.tasks.groupBy.draft",
  none: "app.planner.tasks.groupBy.none",
} as const satisfies Record<PlannerTaskGroupBy, AppTextKey>;

export const SORT_LABEL = {
  manual: "app.planner.tasks.sort.manual",
  due: "app.planner.tasks.sort.due",
  created: "app.planner.tasks.sort.created",
  modified: "app.planner.tasks.sort.modified",
  priority: "app.planner.tasks.sort.priority",
  title: "app.planner.tasks.sort.title",
} as const satisfies Record<PlannerTaskSort, AppTextKey>;

export const SHOW_LABEL = {
  all: "app.planner.tasks.show.all",
  upcoming: "app.planner.tasks.show.upcoming",
  overdue: "app.planner.tasks.show.overdue",
  waiting: "app.planner.tasks.show.waiting",
  done: "app.planner.tasks.show.done",
} as const satisfies Record<PlannerTaskShow, AppTextKey>;

export const SOURCE_LABEL = {
  ui: "app.planner.tasks.source.ui",
  slash: "app.planner.tasks.source.slash",
  agent: "app.planner.tasks.source.agent",
  launcher: "app.planner.tasks.source.launcher",
  "magic-line": "app.planner.tasks.source.magicLine",
  note: "app.planner.tasks.source.note",
  sync: "app.planner.tasks.source.sync",
} as const satisfies Record<PlannerSource, AppTextKey>;

const DRAFT_GROUP_LABEL = {
  none: "app.planner.tasks.draft.none",
  running: "app.planner.tasks.draft.running",
  ready: "app.planner.tasks.draft.ready",
  accepted: "app.planner.tasks.draft.accepted",
  failed: "app.planner.tasks.draft.failed",
} as const satisfies Record<PlannerDraftGroup, AppTextKey>;

export const RUN_STATE_LABEL = {
  running: "app.planner.tasks.run.running",
  waiting: "app.planner.tasks.run.waiting",
  done: "app.planner.tasks.run.done",
  failed: "app.planner.tasks.run.failed",
  idle: "app.planner.tasks.run.idle",
} as const satisfies Record<PlannerTaskRunState, AppTextKey>;

export function plannerAgentName(agents: readonly PlannerTaskAgent[], id: string | null): string | null {
  if (id === null || id === PLANNER_USER_OWNER) return null;
  return agents.find((agent) => agent.id === id)?.name ?? id;
}

function dateFrom(date: string): Date {
  const [year = "1970", month = "1", day = "1"] = date.split("-");
  return new Date(Number(year), Number(month) - 1, Number(day));
}

type DateFormat = TextValue["format"]["date"];
type Translate = TextValue["t"];

function plannerDayLabel(date: string, today: string, t: Translate, date_: DateFormat): string {
  if (date === today) return t("app.planner.tasks.day.today");
  if (date === plannerAddDays(today, 1)) return t("app.planner.tasks.day.tomorrow");
  if (date === plannerAddDays(today, -1)) return t("app.planner.tasks.day.yesterday");
  const value = dateFrom(date);
  if (date > today && date < plannerAddDays(today, 7)) return date_(value, { weekday: "long" });
  return date_(value, {
    month: "short",
    day: "numeric",
    ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  });
}

export function plannerDueLabel(task: PlannerTask, today: string, t: Translate, date_: DateFormat): string | null {
  const due = task.due;
  if (!due) return null;
  if (due.period === "someday") return t("app.planner.tasks.group.someday");
  if (due.period === "week" && due.date)
    return t("app.planner.tasks.group.weekOf", { date: dateShort(due.date, date_) });
  if (due.period === "month" && due.date) return date_(dateFrom(due.date), { month: "long", year: "numeric" });
  if (!due.date) return null;
  const day = plannerDayLabel(due.date, today, t, date_);
  return due.time ? `${day}, ${due.time}` : day;
}

function dateShort(date: string, date_: DateFormat): string {
  return date_(dateFrom(date), { month: "short", day: "numeric" });
}

export function plannerGroupTitle(
  group: Pick<PlannerTaskGroup, "kind" | "value">,
  today: string,
  agents: readonly PlannerTaskAgent[],
  t: Translate,
  date_: DateFormat,
): string {
  const value = group.value ?? "";
  switch (group.kind) {
    case "inbox":
      return t("app.planner.tasks.group.inbox");
    case "overdue":
      return t("app.planner.tasks.group.overdue");
    case "day":
      return plannerDayLabel(value, today, t, date_);
    case "week":
      return value === plannerAddDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
        ? t("app.planner.tasks.group.thisWeek")
        : t("app.planner.tasks.group.weekOf", { date: dateShort(value, date_) });
    case "month":
      return value === today.slice(0, 7)
        ? t("app.planner.tasks.group.thisMonth")
        : date_(dateFrom(`${value}-01`), {
            month: "long",
            ...(value.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
          });
    case "waiting":
      return t("app.planner.tasks.group.waiting");
    case "someday":
      return t("app.planner.tasks.group.someday");
    case "done":
      return t("app.planner.tasks.group.done");
    case "status":
      return t(STATUS_LABEL[plannerStatusFrom(value)]);
    case "owner":
      return value === PLANNER_USER_OWNER
        ? t("app.planner.tasks.group.noBot")
        : (plannerAgentName(agents, value) ?? value);
    case "priority":
      return t(PRIORITY_LABEL[plannerPriorityFrom(value)]);
    case "tag":
      return value === "" ? t("app.planner.tasks.group.noTag") : `#${value}`;
    case "draft":
      return t(DRAFT_GROUP_LABEL[PLANNER_DRAFT_GROUPS.find((group) => group === value) ?? "none"]);
    case "all":
      return t("app.planner.tasks.group.all");
  }
}

function withoutNulls(patch: PlannerTaskPatch): Partial<PlannerTask> {
  const result: Partial<PlannerTask> = {};
  for (const [key, value] of Object.entries(patch))
    if (value !== null && value !== undefined) Object.assign(result, { [key]: value });
  return result;
}

function patched(task: PlannerTask, patch: PlannerTaskPatch): PlannerTask {
  const next: PlannerTask = { ...task, ...withoutNulls(patch) };
  for (const [key, value] of Object.entries(patch)) if (value === null) Reflect.deleteProperty(next, key);
  return next;
}

export function plannerApplyLocal(tasks: Map<string, PlannerTask>, op: PlannerOp): boolean {
  let changed = false;
  const write = (task: PlannerTask) => {
    tasks.set(task.id, task);
    changed = true;
  };
  switch (op.kind) {
    case "batch":
      for (const inner of op.ops) if (plannerApplyLocal(tasks, inner)) changed = true;
      break;
    case "move":
      for (const id of op.ids) {
        const task = tasks.get(id);
        if (!task) continue;
        const { due, status, waitUntil, parentId, order } = op.to;
        const next = patched(task, { due, waitUntil, parentId, order, status });
        if (status !== undefined && status !== "done") Reflect.deleteProperty(next, "completedAt");
        write(next);
      }
      break;
    case "update":
      if (op.entity === "task") {
        const task = tasks.get(op.id);
        if (task) write(patched(task, op.patch));
      }
      break;
    case "complete": {
      const task = tasks.get(op.id);
      if (!task) break;
      const next: PlannerTask = { ...task, status: op.done ? "done" : "todo" };
      if (op.done) next.completedAt = new Date().toISOString();
      else Reflect.deleteProperty(next, "completedAt");
      write(next);
      break;
    }
    case "trash":
      if (op.entity === "task") for (const id of op.ids) if (tasks.delete(id)) changed = true;
      break;
    default:
      break;
  }
  return changed;
}

export function plannerManualOrder(neighbors: readonly PlannerTask[], index: number): number {
  const before = neighbors[index - 1];
  const after = neighbors[index];
  if (before && after) return (before.order + after.order) / 2;
  if (before) return before.order + 1;
  if (after) return after.order - 1;
  return 1;
}

export function plannerToggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

type PlannerGroupRow = Extract<PlannerTaskRow, { kind: "group" }>;
type PlannerTaskRowItem = Extract<PlannerTaskRow, { kind: "task" }>;
type PlannerAddRow = Extract<PlannerTaskRow, { kind: "add" }>;

export function groupRowOf(row: PlannerTaskRow): PlannerGroupRow | undefined {
  return row.kind === "group" ? row : undefined;
}

export function taskRowOf(row: PlannerTaskRow): PlannerTaskRowItem | undefined {
  return row.kind === "task" ? row : undefined;
}

export function addRowOf(row: PlannerTaskRow): PlannerAddRow | undefined {
  return row.kind === "add" ? row : undefined;
}

export function rowGroupKey(row: PlannerTaskRow): string {
  return row.kind === "group" ? row.group.key : row.groupKey;
}

export function plannerDueOp(task: PlannerTask, due: PlannerDue | null): PlannerOp {
  const status = due && task.status === "inbox" ? { status: "todo" as const } : {};
  return { kind: "move", ids: [task.id], to: { due, ...status } };
}

export function plannerTagsFrom(text: string): string[] {
  const tags = text
    .split(/[,\s]+/u)
    .map((tag) => tag.replace(/^#/u, "").trim())
    .filter((tag) => tag !== "");
  return [...new Set(tags)].slice(0, 50);
}

export const DURATION_CHOICES = [15, 30, 45, 60, 90, 120, 180, 240] as const;

export function plannerReminderAt(
  choice: "hour" | "threeHours" | "evening" | "morning" | "nextWeek",
  now: Date,
): string {
  const at = new Date(now);
  switch (choice) {
    case "hour":
      at.setHours(at.getHours() + 1);
      break;
    case "threeHours":
      at.setHours(at.getHours() + 3);
      break;
    case "evening":
      at.setHours(18, 0, 0, 0);
      if (at <= now) at.setDate(at.getDate() + 1);
      break;
    case "morning":
      at.setDate(at.getDate() + 1);
      at.setHours(9, 0, 0, 0);
      break;
    case "nextWeek":
      at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7));
      at.setHours(9, 0, 0, 0);
      break;
  }
  return at.toISOString();
}

export function plannerStatusOp(task: PlannerTask, status: PlannerTaskStatus, today: string): PlannerOp {
  if (status === "done") return { kind: "complete", id: task.id, done: true };
  if (status === "waiting")
    return { kind: "move", ids: [task.id], to: { status, waitUntil: plannerAddDays(today, 1) } };
  return { kind: "move", ids: [task.id], to: { status, ...(task.waitUntil ? { waitUntil: null } : {}) } };
}

export function plannerGroupDateText(groupKey: string, today: string): string {
  const [kind, value] = groupKey.split(":");
  if (kind === "day" && value) return value;
  if (kind === "overdue") return today;
  if (kind === "someday") return "someday";
  if (kind === "week") return "this week";
  if (kind === "month" && value === today.slice(0, 7)) return "this month";
  return "";
}

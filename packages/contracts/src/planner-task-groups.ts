import {
  PLANNER_DRAFT_GROUPS,
  PLANNER_PRIORITIES,
  PLANNER_TASK_STATUSES,
  type PlannerDraftGroup,
  type PlannerDue,
  type PlannerMoveTarget,
  type PlannerOp,
  type PlannerPriority,
  type PlannerSource,
  type PlannerTask,
  type PlannerTaskInput,
  type PlannerTaskPatch,
  type PlannerTaskStatus,
} from "./planner";

export const PLANNER_TASK_LAYOUTS = ["list", "board", "table"] as const;
export type PlannerTaskLayout = (typeof PLANNER_TASK_LAYOUTS)[number];

export const PLANNER_TASK_GROUP_BYS = ["date", "status", "owner", "priority", "tag", "draft", "none"] as const;
export type PlannerTaskGroupBy = (typeof PLANNER_TASK_GROUP_BYS)[number];

// Fork (WP-VIEWS): "modified" (newest change first), as Woday's views sort.
export const PLANNER_TASK_SORTS = ["manual", "due", "created", "modified", "priority", "title"] as const;
export type PlannerTaskSort = (typeof PLANNER_TASK_SORTS)[number];

export const PLANNER_TASK_SHOWS = ["all", "upcoming", "overdue", "waiting", "done"] as const;
export type PlannerTaskShow = (typeof PLANNER_TASK_SHOWS)[number];

const PLANNER_STATUS_COLUMNS = ["inbox", "todo", "in_progress", "waiting", "done"] as const;

export { PLANNER_DRAFT_GROUPS, type PlannerDraftGroup };

type PlannerTaskGroupKind =
  | "inbox"
  | "overdue"
  | "day"
  | "week"
  | "month"
  | "waiting"
  | "someday"
  | "done"
  | "status"
  | "owner"
  | "priority"
  | "tag"
  | "draft"
  | "all";

export interface PlannerTaskFilter {
  show: PlannerTaskShow;
  priorities: PlannerPriority[];
  tags: string[];
  owners: string[];
  sources: PlannerSource[];
  includeDone: boolean;
  text: string;
}

export const DEFAULT_PLANNER_TASK_FILTER: PlannerTaskFilter = {
  show: "all",
  priorities: [],
  tags: [],
  owners: [],
  sources: [],
  includeDone: true,
  text: "",
};

export interface PlannerTaskGroup {
  key: string;
  kind: PlannerTaskGroupKind;
  value: string | null;
  tasks: PlannerTask[];
  droppable: boolean;
  progress: { done: number; total: number } | null;
}

interface PlannerTaskGroupOptions {
  groupBy: PlannerTaskGroupBy;
  sort: PlannerTaskSort;
  /** Fork (WP-VIEWS): the sort runs descending (the Done groups keep newest-completed first). */
  sortDesc?: boolean | undefined;
  today: string;
  bots?: readonly string[];
  fixedColumns?: boolean;
}

export const PLANNER_USER_OWNER = "user";

export function plannerStatusFrom(value: string | null): PlannerTaskStatus {
  return PLANNER_TASK_STATUSES.find((status) => status === value) ?? "todo";
}

export function plannerPriorityFrom(value: string | null): PlannerPriority {
  return PLANNER_PRIORITIES.find((priority) => String(priority) === value) ?? 0;
}
const DAY_COLUMNS = 7;
const DONE: ReadonlySet<PlannerTaskStatus> = new Set(["done", "cancelled"]);

export function plannerAddDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function plannerLocalDate(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function plannerWeekStart(date: string): string {
  return plannerAddDays(date, -((weekday(date) + 6) % 7));
}

function monthEnd(month: string): string {
  const [year = "1970", number = "1"] = month.split("-");
  const end = new Date(Date.UTC(Number(year), Number(number), 0));
  return end.toISOString().slice(0, 10);
}

export function plannerTaskDone(task: Pick<PlannerTask, "status">): boolean {
  return DONE.has(task.status);
}

export function plannerTaskBot(task: Pick<PlannerTask, "owner" | "assignees">): string | null {
  return task.assignees[0] ?? (task.owner.kind === "agent" ? task.owner.agentId : null);
}

export function plannerDraftGroup(task: Pick<PlannerTask, "drafts">): PlannerDraftGroup {
  const states = new Set(task.drafts.map((draft) => draft.state));
  if (states.has("accepted")) return "accepted";
  if (states.has("ready")) return "ready";
  if (states.has("running") || states.has("queued")) return "running";
  if (states.size > 0) return "failed";
  return "none";
}

export function plannerDateGroupKey(task: PlannerTask, today: string): string {
  if (plannerTaskDone(task)) return "done";
  if (task.status === "waiting") return "waiting";
  const due = task.due;
  if (due?.period === "someday") return "someday";
  if (due?.period === "week") {
    const start = plannerWeekStart(due.date ?? today);
    return plannerAddDays(start, 6) < today ? "overdue" : `week:${start}`;
  }
  if (due?.period === "month") {
    const month = (due.date ?? today).slice(0, 7);
    return monthEnd(month) < today ? "overdue" : `month:${month}`;
  }
  if (due?.date) {
    if (due.date < today) return "overdue";
    if (due.date < plannerAddDays(today, DAY_COLUMNS)) return `day:${due.date}`;
    return `month:${due.date.slice(0, 7)}`;
  }
  return "inbox";
}

function plannerTaskGroupKeys(task: PlannerTask, groupBy: PlannerTaskGroupBy, today: string): string[] {
  switch (groupBy) {
    case "date":
      return [plannerDateGroupKey(task, today)];
    case "status":
      return [`status:${task.status === "cancelled" ? "done" : task.status}`];
    case "owner":
      return [`owner:${plannerTaskBot(task) ?? PLANNER_USER_OWNER}`];
    case "priority":
      return [`priority:${task.priority}`];
    case "tag":
      return task.tags.length > 0 ? task.tags.map((tag) => `tag:${tag}`) : ["tag:"];
    case "draft":
      return [`draft:${plannerDraftGroup(task)}`];
    case "none":
      return ["all"];
  }
}

export function parsePlannerGroupKey(key: string): { kind: PlannerTaskGroupKind; value: string | null } {
  const colon = key.indexOf(":");
  const head = colon < 0 ? key : key.slice(0, colon);
  const value = colon < 0 ? null : key.slice(colon + 1);
  switch (head) {
    case "inbox":
    case "overdue":
    case "waiting":
    case "someday":
    case "done":
    case "all":
      return { kind: head, value: null };
    case "day":
    case "week":
    case "month":
    case "status":
    case "owner":
    case "priority":
    case "tag":
    case "draft":
      return { kind: head, value: value ?? "" };
    default:
      return { kind: "all", value: null };
  }
}

const DATE_ORDER: Record<string, number> = { inbox: 0, overdue: 1, day: 2, week: 3, month: 4, waiting: 5, someday: 6 };
const STATUS_RANK = new Map<string, number>(PLANNER_STATUS_COLUMNS.map((status, rank) => [status, rank]));
const DRAFT_RANK = new Map<string, number>(PLANNER_DRAFT_GROUPS.map((group, rank) => [group, rank]));

function groupRank(key: string): [number, string] {
  const { kind, value } = parsePlannerGroupKey(key);
  switch (kind) {
    case "status":
      return [STATUS_RANK.get(value ?? "") ?? 0, ""];
    case "priority":
      return [3 - Number(value), ""];
    case "draft":
      return [DRAFT_RANK.get(value ?? "") ?? 0, ""];
    case "tag":
      return [value === "" ? 1 : 0, (value ?? "").toLowerCase()];
    case "done":
      return [9, ""];
    default:
      return [DATE_ORDER[kind] ?? 8, value ?? ""];
  }
}

function compareKeys(left: string, right: string, bots: readonly string[]): number {
  const leftKey = parsePlannerGroupKey(left);
  const rightKey = parsePlannerGroupKey(right);
  if (leftKey.kind === "owner" && rightKey.kind === "owner") {
    const leftValue = leftKey.value;
    const rightValue = rightKey.value;
    const rank = (value: string | null) =>
      value === PLANNER_USER_OWNER ? -1 : bots.indexOf(value ?? "") < 0 ? bots.length : bots.indexOf(value ?? "");
    return rank(leftValue) - rank(rightValue) || (leftValue ?? "").localeCompare(rightValue ?? "");
  }
  const [leftRank, leftText] = groupRank(left);
  const [rightRank, rightText] = groupRank(right);
  return leftRank - rightRank || (leftText < rightText ? -1 : leftText > rightText ? 1 : 0);
}

function fixedKeys(groupBy: PlannerTaskGroupBy, today: string, bots: readonly string[], done: boolean): string[] {
  switch (groupBy) {
    case "date":
      return [
        "inbox",
        ...Array.from({ length: DAY_COLUMNS }, (_, index) => `day:${plannerAddDays(today, index)}`),
        "waiting",
        "someday",
        ...(done ? ["done"] : []),
      ];
    case "status":
      return PLANNER_STATUS_COLUMNS.filter((status) => done || status !== "done").map((status) => `status:${status}`);
    case "owner":
      return [`owner:${PLANNER_USER_OWNER}`, ...bots.map((bot) => `owner:${bot}`)];
    case "priority":
      return [3, 2, 1, 0].map((priority) => `priority:${priority}`);
    default:
      return [];
  }
}

function plannerTaskMatches(task: PlannerTask, filter: PlannerTaskFilter, today: string): boolean {
  const done = plannerTaskDone(task);
  switch (filter.show) {
    case "upcoming":
      if (done || !task.due?.date || task.due.date < today) return false;
      break;
    case "overdue":
      if (done || plannerDateGroupKey(task, today) !== "overdue") return false;
      break;
    case "waiting":
      if (task.status !== "waiting") return false;
      break;
    case "done":
      if (!done) return false;
      break;
    case "all":
      if (done && !filter.includeDone) return false;
      break;
  }
  if (filter.priorities.length > 0 && !filter.priorities.includes(task.priority)) return false;
  if (filter.sources.length > 0 && !filter.sources.includes(task.source)) return false;
  if (filter.owners.length > 0 && !filter.owners.includes(plannerTaskBot(task) ?? PLANNER_USER_OWNER)) return false;
  if (filter.tags.length > 0) {
    const tags = new Set(task.tags.map((tag) => tag.toLowerCase()));
    if (!filter.tags.some((tag) => tags.has(tag.toLowerCase()))) return false;
  }
  const text = filter.text.trim().toLowerCase();
  if (text !== "" && !task.title.toLowerCase().includes(text) && !(task.notes ?? "").toLowerCase().includes(text))
    return false;
  return true;
}

export function plannerTaskFilterCount(filter: PlannerTaskFilter): number {
  return (
    (filter.show === "all" ? 0 : 1) +
    (filter.priorities.length > 0 ? 1 : 0) +
    (filter.tags.length > 0 ? 1 : 0) +
    (filter.owners.length > 0 ? 1 : 0) +
    (filter.sources.length > 0 ? 1 : 0) +
    (filter.includeDone ? 0 : 1) +
    (filter.text.trim() === "" ? 0 : 1)
  );
}

function dueKey(task: PlannerTask): string {
  return `${task.due?.date ?? "9999-99-99"}T${task.due?.time ?? "99:99"}`;
}

export function plannerTaskComparator(
  sort: PlannerTaskSort,
  descending = false,
): (left: PlannerTask, right: PlannerTask) => number {
  const compare = plannerTaskAscending(sort);
  return descending ? (left, right) => compare(right, left) : compare;
}

function plannerTaskAscending(sort: PlannerTaskSort): (left: PlannerTask, right: PlannerTask) => number {
  const byOrder = (left: PlannerTask, right: PlannerTask) =>
    left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  switch (sort) {
    case "manual":
      return byOrder;
    case "due":
      return (left, right) => {
        const a = dueKey(left);
        const b = dueKey(right);
        return a < b ? -1 : a > b ? 1 : byOrder(left, right);
      };
    case "created":
      return (left, right) =>
        left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : byOrder(left, right);
    case "modified":
      return (left, right) =>
        left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : byOrder(left, right);
    case "priority":
      return (left, right) => right.priority - left.priority || byOrder(left, right);
    case "title":
      return (left, right) => left.title.localeCompare(right.title) || byOrder(left, right);
  }
}

const byCompletion = (left: PlannerTask, right: PlannerTask) =>
  (right.completedAt ?? right.updatedAt).localeCompare(left.completedAt ?? left.updatedAt);

export interface PlannerTaskIndex {
  byId: Map<string, PlannerTask>;
  children: Map<string, PlannerTask[]>;
}

export function plannerTaskIndex(tasks: Iterable<PlannerTask>): PlannerTaskIndex {
  const byId = new Map<string, PlannerTask>();
  const children = new Map<string, PlannerTask[]>();
  for (const task of tasks) byId.set(task.id, task);
  for (const task of byId.values()) {
    if (!task.parentId || !byId.has(task.parentId)) continue;
    const list = children.get(task.parentId);
    if (list) list.push(task);
    else children.set(task.parentId, [task]);
  }
  for (const list of children.values()) list.sort(plannerTaskComparator("manual"));
  return { byId, children };
}

export function plannerSubtaskCount(index: PlannerTaskIndex, id: string): { done: number; total: number } | null {
  const list = index.children.get(id);
  if (!list || list.length === 0) return null;
  return { done: list.filter(plannerTaskDone).length, total: list.length };
}

function plannerDayProgress(tasks: Iterable<PlannerTask>): Map<string, { done: number; total: number }> {
  const days = new Map<string, { done: number; total: number }>();
  for (const task of tasks) {
    const date = task.due?.date;
    if (!date || task.due?.period) continue;
    const entry = days.get(date) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (plannerTaskDone(task)) entry.done += 1;
    days.set(date, entry);
  }
  return days;
}

export function plannerTaskGroups(
  tasks: readonly PlannerTask[],
  filter: PlannerTaskFilter,
  options: PlannerTaskGroupOptions,
  index: PlannerTaskIndex = plannerTaskIndex(tasks),
): PlannerTaskGroup[] {
  const bots = options.bots ?? [];
  const visible = tasks.filter((task) => plannerTaskMatches(task, filter, options.today));
  const shown = new Set(visible.map((task) => task.id));
  const buckets = new Map<string, PlannerTask[]>();
  if (options.fixedColumns)
    for (const key of fixedKeys(options.groupBy, options.today, bots, filter.includeDone || filter.show === "done"))
      buckets.set(key, []);
  for (const task of visible) {
    if (task.parentId && shown.has(task.parentId)) continue;
    for (const key of plannerTaskGroupKeys(task, options.groupBy, options.today)) {
      const list = buckets.get(key);
      if (list) list.push(task);
      else buckets.set(key, [task]);
    }
  }
  const progress = options.groupBy === "date" ? plannerDayProgress(index.byId.values()) : null;
  const compare = plannerTaskComparator(options.sort, options.sortDesc === true);
  return [...buckets.entries()]
    .sort(([left], [right]) => compareKeys(left, right, bots))
    .map(([key, list]) => {
      const { kind, value } = parsePlannerGroupKey(key);
      list.sort(kind === "done" || (kind === "status" && value === "done") ? byCompletion : compare);
      return {
        key,
        kind,
        value,
        tasks: list,
        droppable: kind !== "overdue" && kind !== "draft" && kind !== "all",
        progress: kind === "day" && value ? (progress?.get(value) ?? { done: 0, total: 0 }) : null,
      };
    });
}

function waitingCleared(task: PlannerTask): Pick<PlannerMoveTarget, "waitUntil"> {
  return task.waitUntil === undefined ? {} : { waitUntil: null };
}

function scheduledStatus(task: PlannerTask): Pick<PlannerMoveTarget, "status"> {
  return task.status === "todo" || task.status === "in_progress" ? {} : { status: "todo" };
}

function dueEqual(left: PlannerDue | undefined, right: PlannerDue | null): boolean {
  if (!left || !right) return !left && !right;
  return left.date === right.date && left.time === right.time && left.period === right.period;
}

function moveFor(task: PlannerTask, kind: PlannerTaskGroupKind, value: string | null, today: string) {
  const dated = (due: PlannerDue): PlannerMoveTarget => ({
    ...(dueEqual(task.due, due) ? {} : { due }),
    ...scheduledStatus(task),
    ...waitingCleared(task),
  });
  switch (kind) {
    case "inbox":
      return {
        ...(task.due ? { due: null } : {}),
        ...(task.status === "in_progress" || task.status === "inbox" ? {} : { status: "inbox" as const }),
        ...waitingCleared(task),
      };
    case "day": {
      const date = value ?? today;
      return dated(task.due?.time && !task.due.period ? { date, time: task.due.time } : { date });
    }
    case "week":
      return dated({ date: value ?? plannerWeekStart(today), period: "week" });
    case "month":
      return dated({ date: `${value ?? today.slice(0, 7)}-01`, period: "month" });
    case "someday":
      return dated({ period: "someday" });
    case "waiting":
      return {
        ...(task.status === "waiting" ? {} : { status: "waiting" as const }),
        waitUntil: plannerAddDays(today, 1),
      };
    case "done":
      return task.status === "done" ? {} : { status: "done" as const };
    case "status": {
      const status = plannerStatusFrom(value);
      if (status === "waiting")
        return { ...(task.status === "waiting" ? {} : { status }), waitUntil: plannerAddDays(today, 1) };
      return {
        ...(task.status === status || (status === "done" && task.status === "cancelled") ? {} : { status }),
        ...waitingCleared(task),
      };
    }
    default:
      return null;
  }
}

function patchFor(
  task: PlannerTask,
  kind: PlannerTaskGroupKind,
  value: string | null,
  sourceKey: string | undefined,
): PlannerTaskPatch | null {
  switch (kind) {
    case "owner": {
      if (value === PLANNER_USER_OWNER || value === null || value === "")
        return {
          ...(task.assignees.length > 0 ? { assignees: [] } : {}),
          ...(task.owner.kind === "agent" ? { owner: { kind: "user" } } : {}),
        };
      if (task.assignees[0] === value) return {};
      return { assignees: [value, ...task.assignees.filter((id) => id !== value)] };
    }
    case "priority": {
      const priority = plannerPriorityFrom(value);
      return task.priority === priority ? {} : { priority };
    }
    case "tag": {
      const from = sourceKey ? parsePlannerGroupKey(sourceKey) : null;
      const removed = from?.kind === "tag" && from.value ? from.value : null;
      const kept = task.tags.filter((tag) => tag !== removed);
      const tags = value && !kept.includes(value) ? [...kept, value] : kept;
      return tags.length === task.tags.length && tags.every((tag, at) => tag === task.tags[at]) ? {} : { tags };
    }
    default:
      return null;
  }
}

interface PlannerDropOptions {
  today: string;
  sourceKey?: string;
  order?: number;
}

function sameTarget(left: PlannerMoveTarget, right: PlannerMoveTarget): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function plannerDropOp(
  tasks: readonly PlannerTask[],
  targetKey: string,
  options: PlannerDropOptions,
): PlannerOp | null {
  const { kind, value } = parsePlannerGroupKey(targetKey);
  const moves: { id: string; to: PlannerMoveTarget }[] = [];
  const updates: PlannerOp[] = [];
  for (const task of tasks) {
    const order = options.order === undefined || options.order === task.order ? {} : { order: options.order };
    const move = moveFor(task, kind, value, options.today);
    if (move) {
      const to: PlannerMoveTarget = { ...move, ...order };
      if (Object.keys(to).length > 0) moves.push({ id: task.id, to });
      continue;
    }
    const patch = patchFor(task, kind, value, options.sourceKey);
    if (!patch) return null;
    const full: PlannerTaskPatch = { ...patch, ...order };
    if (Object.keys(full).length > 0) updates.push({ kind: "update", entity: "task", id: task.id, patch: full });
  }
  const ops: PlannerOp[] = [...updates];
  const first = moves[0];
  if (first && moves.every((move) => sameTarget(move.to, first.to)))
    ops.unshift({ kind: "move", ids: moves.map((move) => move.id), to: first.to });
  else for (const move of moves) ops.push({ kind: "move", ids: [move.id], to: move.to });
  const [only] = ops;
  if (!only) return null;
  return ops.length === 1 ? only : { kind: "batch", ops };
}

export function plannerSubtaskOp(tasks: readonly PlannerTask[], parentId: string | null): PlannerOp | null {
  const ids = tasks.filter((task) => (task.parentId ?? null) !== parentId && task.id !== parentId).map((t) => t.id);
  if (ids.length === 0) return null;
  return { kind: "move", ids, to: { parentId } };
}

export function plannerGroupCreateDefaults(
  groupKey: string,
  today: string,
): Omit<PlannerTaskInput, "title"> & Partial<Pick<PlannerTaskInput, "title">> {
  const { kind, value } = parsePlannerGroupKey(groupKey);
  switch (kind) {
    case "inbox":
      return { status: "inbox" };
    case "overdue":
      return { status: "todo", due: { date: today } };
    case "day":
      return { status: "todo", due: { date: value ?? today } };
    case "week":
      return { status: "todo", due: { date: value ?? plannerWeekStart(today), period: "week" } };
    case "month":
      return { status: "todo", due: { date: `${value ?? today.slice(0, 7)}-01`, period: "month" } };
    case "someday":
      return { status: "todo", due: { period: "someday" } };
    case "waiting":
      return { status: "waiting", waitUntil: plannerAddDays(today, 1) };
    case "done":
      return { status: "done" };
    case "status":
      return value === "waiting"
        ? { status: "waiting", waitUntil: plannerAddDays(today, 1) }
        : { status: plannerStatusFrom(value) };
    case "owner":
      return value && value !== PLANNER_USER_OWNER ? { assignees: [value] } : { assignees: [] };
    case "priority":
      return { priority: plannerPriorityFrom(value) };
    case "tag":
      return value ? { tags: [value] } : {};
    default:
      return {};
  }
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function plannerParseDateWord(text: string, today: string): PlannerDue | null | undefined {
  const word = text.trim().toLowerCase();
  if (word === "" || word === "none" || word === "-") return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(word)) return { date: word };
  const timed = /^(\d{4}-\d{2}-\d{2})[ t](\d{1,2}):(\d{2})$/u.exec(word);
  if (timed?.[1] && timed[2] && timed[3] && Number(timed[2]) < 24 && Number(timed[3]) < 60)
    return { date: timed[1], time: `${timed[2].padStart(2, "0")}:${timed[3]}` };
  if (word === "today" || word === "tod") return { date: today };
  if (word === "tomorrow" || word === "tom" || word === "tmr") return { date: plannerAddDays(today, 1) };
  if (word === "someday" || word === "later") return { period: "someday" };
  if (word === "this week" || word === "week") return { date: plannerWeekStart(today), period: "week" };
  if (word === "next week") return { date: plannerAddDays(plannerWeekStart(today), 7) };
  if (word === "this month" || word === "month") return { date: `${today.slice(0, 7)}-01`, period: "month" };
  const offset = /^(?:\+|in )?(\d{1,3}) ?(?:d|days?)?$/u.exec(word);
  if (offset?.[1] && (word.startsWith("+") || word.startsWith("in ") || /d/u.test(word)))
    return { date: plannerAddDays(today, Number(offset[1])) };
  const day = WEEKDAYS.findIndex((name) => word.startsWith(name));
  if (day >= 0 && word.length >= 3) {
    const ahead = (day - weekday(today) + 7) % 7 || 7;
    return { date: plannerAddDays(today, ahead) };
  }
  return undefined;
}

const STATUS_WORDS: Record<string, string> = {
  inbox: "inbox",
  todo: "status:todo",
  "to do": "status:todo",
  in_progress: "status:in_progress",
  "in progress": "status:in_progress",
  doing: "status:in_progress",
  waiting: "waiting",
  done: "done",
  someday: "someday",
};

export function plannerGroupKeyFromWords(text: string, today: string): string | null {
  const word = text.trim();
  const lower = word.toLowerCase();
  const known = parsePlannerGroupKey(word);
  if (word.includes(":") && known.kind !== "all") return word;
  const status = STATUS_WORDS[lower];
  if (status) return status;
  if (lower.startsWith("bot:")) return `owner:${word.slice(4)}`;
  const due = plannerParseDateWord(word, today);
  if (!due) return null;
  if (due.period === "someday") return "someday";
  if (due.period === "week" && due.date) return `week:${due.date}`;
  if (due.period === "month" && due.date) return `month:${due.date.slice(0, 7)}`;
  if (due.date) return `day:${due.date}`;
  return null;
}

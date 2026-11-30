/**
 * Fork (docs/fork/FEATURES.md #146, "Planner core"): the planner's item model, its one write op type, the
 * change journal, approvals and settings. Every surface (pages, `/task`, agent tools, sync) writes through
 * `PlannerStore.apply(op, actor)` with these shapes.
 *
 * Times: `createdAt`/`updatedAt` are ISO 8601. Dates are `YYYY-MM-DD`, times `HH:MM`, and event start and end
 * are local wall-clock `YYYY-MM-DDTHH:MM` (a sync adapter converts).
 */

import { isIdentifier } from "./ipc-bounded-values";
import {
  isMagicLinesSettings,
  isPlannerNoteMagic,
  type MagicLinesSettings,
  type PlannerNoteMagic,
} from "./planner-magic-lines";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const PLANNER_PAGES = [
  "today",
  "planner-tasks",
  "calendar",
  "habits",
  "analytics",
  "notes",
  "collections",
  "views",
] as const;
export type PlannerPage = (typeof PLANNER_PAGES)[number];

export const PLANNER_ENTITIES = ["task", "event", "note", "view"] as const;
export type PlannerEntity = (typeof PLANNER_ENTITIES)[number];

export const PLANNER_TASK_STATUSES = ["inbox", "todo", "in_progress", "waiting", "done", "cancelled"] as const;
export type PlannerTaskStatus = (typeof PLANNER_TASK_STATUSES)[number];

export const PLANNER_PRIORITIES = [0, 1, 2, 3] as const;
export type PlannerPriority = (typeof PLANNER_PRIORITIES)[number];

export const PLANNER_DUE_PERIODS = ["day", "week", "month", "someday"] as const;
export type PlannerDuePeriod = (typeof PLANNER_DUE_PERIODS)[number];

/**
 * How much the assigned bot does alone (Elias, 29 Nov 2026: "analyze auto, act on click").
 * - `draft_only`: nothing until asked.
 * - `analyze_auto`: a new task is analyzed at once (read-only: a plan and an estimate on the task); real
 *   work waits for the user's click.
 * - `owner_may_complete`: the owner bot may also accept its draft and complete the task.
 * - `owner_may_delegate`: the owner bot may also delegate and create subtasks.
 */
export const PLANNER_AUTONOMY_LEVELS = [
  "draft_only",
  "analyze_auto",
  "owner_may_complete",
  "owner_may_delegate",
] as const;
export type PlannerAutonomy = (typeof PLANNER_AUTONOMY_LEVELS)[number];

export const PLANNER_SOURCES = ["ui", "slash", "agent", "launcher", "magic-line", "note", "sync"] as const;
export type PlannerSource = (typeof PLANNER_SOURCES)[number];

export const PLANNER_DRAFT_KINDS = ["analysis", "draft"] as const;
export type PlannerDraftKind = (typeof PLANNER_DRAFT_KINDS)[number];

export const PLANNER_DRAFT_STATES = ["queued", "running", "ready", "failed", "accepted", "discarded"] as const;
export type PlannerDraftState = (typeof PLANNER_DRAFT_STATES)[number];

export const PLANNER_VIEW_LAYOUTS = ["list", "board", "table", "calendar", "cards"] as const;
export type PlannerViewLayout = (typeof PLANNER_VIEW_LAYOUTS)[number];

export const PLANNER_VIEW_SCOPES = ["global", "folder", "tag", "page"] as const;
export type PlannerViewScope = (typeof PLANNER_VIEW_SCOPES)[number];

export const PLANNER_LIMITS = {
  title: 500,
  text: 100_000,
  /** Fork (WP-NOTES): a note body; a 2,000-block note is about 120 KB. */
  noteBody: 2_000_000,
  tag: 60,
  tags: 50,
  links: 50,
  assignees: 20,
  drafts: 20,
  ids: 500,
  batch: 500,
  page: 200,
  history: 200,
  search: 100,
  contextSnapshot: 20_000,
  reason: 1_000,
  eventIds: 200,
} as const;

export type PlannerActor =
  | { kind: "user"; personId?: string | undefined }
  | { kind: "agent"; agentId: string; threadId?: string | undefined; turnId?: string | undefined }
  | { kind: "sync"; source: string };
export type Actor = PlannerActor;

export type PlannerOwner = { kind: "user" } | { kind: "agent"; agentId: string };

export interface PlannerDue {
  date?: string | undefined;
  time?: string | undefined;
  period?: PlannerDuePeriod | undefined;
}

/**
 * How a task repeats (a repeating task is a habit). Fork (WP-HABITS, docs/fork/FEATURES.md "Habits and
 * Analytics"): `weekdays` are 0 (Sunday) to 6; with `every: "day"` they replace the every-N rhythm, with
 * `every: "week"` they are the days of every N-th week (Monday starts a week). `monthDay` is the day of a
 * monthly rule (a shorter month uses its last day; default the anchor's day). `start` is the day the habit
 * began: history, rates and the every-N rhythm count from it. `count` ends the habit after that many
 * completions, `until` after that day. `habit.target` is a completion goal ("12/100"), `habit.remindAt` a
 * daily `HH:MM` notification on the days it is due, and `habit.agentCanComplete` lets agents tick it without
 * asking.
 */
export interface PlannerRepeatRule {
  every: "day" | "week" | "month" | "year";
  interval: number;
  weekdays?: number[] | undefined;
  monthDay?: number | undefined;
  start?: string | undefined;
  until?: string | undefined;
  count?: number | undefined;
  habit?: PlannerHabitOptions | undefined;
  /** Fork (WP-CALENDAR): occurrences left out, by their start date (`YYYY-MM-DD`): "this one" was moved or deleted. */
  exceptDates?: string[] | undefined;
}

function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dayNumber(day: string): number {
  return Math.round(Date.parse(`${day}T12:00:00Z`) / 86_400_000);
}

/**
 * Fork (WP-CALENDAR): the start dates of a repeating item's occurrences that touch `from..to` (dates, inclusive),
 * for an item that starts on `start` and lasts `spanDays` more days. Follows `every`/`interval`, `weekdays` (week
 * rules), `until`, `count` (counted from the first occurrence) and `exceptDates`. At most `limit` dates.
 */
export function plannerOccurrences(
  start: string,
  rule: PlannerRepeatRule,
  from: string,
  to: string,
  options: { spanDays?: number; limit?: number } = {},
): string[] {
  const first = start.slice(0, 10);
  const span = Math.max(0, options.spanDays ?? 0);
  const limit = options.limit ?? 1_000;
  const interval = Math.max(1, rule.interval);
  const except = new Set(rule.exceptDates ?? []);
  const last = rule.until !== undefined && rule.until < to ? rule.until : to;
  const firstDay = dayNumber(first);
  const firstDate = new Date(`${first}T12:00:00Z`);
  const weekdays = rule.every === "week" && rule.weekdays?.length ? new Set(rule.weekdays) : null;
  const matches = (day: string): boolean => {
    const date = new Date(`${day}T12:00:00Z`);
    const diff = dayNumber(day) - firstDay;
    switch (rule.every) {
      case "day":
        return diff % interval === 0;
      case "week": {
        const weekOf = (value: number, weekday: number) => Math.floor((value - ((weekday + 6) % 7)) / 7);
        const weeks = weekOf(dayNumber(day), date.getUTCDay()) - weekOf(firstDay, firstDate.getUTCDay());
        return (
          weeks % interval === 0 &&
          (weekdays ? weekdays.has(date.getUTCDay()) : date.getUTCDay() === firstDate.getUTCDay())
        );
      }
      case "month": {
        const months =
          (date.getUTCFullYear() - firstDate.getUTCFullYear()) * 12 + date.getUTCMonth() - firstDate.getUTCMonth();
        return months % interval === 0 && date.getUTCDate() === firstDate.getUTCDate();
      }
      case "year":
        return (
          (date.getUTCFullYear() - firstDate.getUTCFullYear()) % interval === 0 &&
          date.getUTCMonth() === firstDate.getUTCMonth() &&
          date.getUTCDate() === firstDate.getUTCDate()
        );
    }
  };
  const out: string[] = [];
  // With a count, occurrences are numbered from the first one; without, start just before the range.
  let day = rule.count === undefined ? shiftDay(from, -span) : first;
  if (day < first) day = first;
  let seen = 0;
  for (let steps = 0; day <= last && out.length < limit && steps < 40_000; steps++, day = shiftDay(day, 1)) {
    if (!matches(day)) continue;
    seen += 1;
    if (rule.count !== undefined && seen > rule.count) break;
    if (except.has(day) || shiftDay(day, span) < from) continue;
    out.push(day);
  }
  return out;
}

export interface PlannerHabitOptions {
  target?: number | undefined;
  agentCanComplete?: boolean | undefined;
  remindAt?: string | undefined;
}

/** Fork (WP-HABITS): one day of a habit's history. `late`: checked off after its day (starts a new streak). */
export interface PlannerHabitEntry {
  date: string;
  at: string;
  late?: boolean | undefined;
  /** The agent that ticked it, if one did. */
  agentId?: string | undefined;
}

export type PlannerLink =
  | {
      kind: "chat";
      agentId: string;
      threadId?: string | undefined;
      messageId?: string | undefined;
      messageIds?: string[] | undefined;
      contextSnapshot?: string | undefined;
    }
  | { kind: "run"; agentId: string; threadId: string; agentTaskId?: string | undefined }
  | { kind: "task" | "event" | "note" | "view"; id: string }
  | { kind: "record"; table: string; rowId: string }
  | { kind: "url"; url: string; title?: string | undefined };

/** Who OpenBot picked to work a task, and why (Elias: auto-assign by matching agent titles and descriptions). */
export interface PlannerAssignment {
  agentId: string;
  method: "auto" | "manual" | "chat";
  reason: string;
  score?: number | undefined;
  candidates?: { agentId: string; score: number }[];
  at: string;
}

export interface TaskDraft {
  id: string;
  taskId: string;
  kind: PlannerDraftKind;
  agentId: string;
  threadId?: string | undefined;
  /** Fork #150: the AgentTasks side thread (task id) that works this draft. */
  agentTaskId?: string | undefined;
  state: PlannerDraftState;
  summary?: string | undefined;
  contentMd?: string | undefined;
  files?: string[] | undefined;
  confidence?: number | undefined;
  estimateMin?: number | undefined;
  brief?: string | undefined;
  startedAt: string;
  finishedAt?: string | undefined;
}

export interface PlannerExternal {
  source: string;
  id: string;
  readOnly?: boolean | undefined;
  etag?: string | undefined;
}

interface PlannerItemBase {
  id: string;
  owner: PlannerOwner;
  links: PlannerLink[];
  source: PlannerSource;
  external?: PlannerExternal | undefined;
  createdBy: PlannerActor;
  createdAt: string;
  updatedAt: string;
  trashedAt?: string | undefined;
}

export interface PlannerTask extends PlannerItemBase {
  title: string;
  notes?: string | undefined;
  noteId?: string | undefined;
  status: PlannerTaskStatus;
  priority: PlannerPriority;
  due?: PlannerDue | undefined;
  waitUntil?: string | undefined;
  durationMin?: number | undefined;
  reminderAt?: string | undefined;
  repeat?: PlannerRepeatRule | undefined;
  parentId?: string | undefined;
  tags: string[];
  order: number;
  assignees: string[];
  assignment?: PlannerAssignment | undefined;
  drafts: TaskDraft[];
  autonomy?: PlannerAutonomy | undefined;
  completedAt?: string | undefined;
}

export interface PlannerEvent extends PlannerItemBase {
  title: string;
  notes?: string | undefined;
  start: string;
  end: string;
  allDay: boolean;
  timezone?: string | undefined;
  location?: string | undefined;
  calendarId?: string | undefined;
  repeat?: PlannerRepeatRule | undefined;
  attendees: string[];
}

/** Fork (WP-CALENDAR): one occurrence of a repeating event, as the calendar and `plan_calendar` show it. */
export interface PlannerOccurrence {
  /** The occurrence's own start date (`YYYY-MM-DD`): the key "this one" uses. */
  date: string;
  start: string;
  end: string;
}

/** Every occurrence of `event` that touches `from..to`; a non-repeating event is its own only occurrence. */
export function plannerEventOccurrences(
  event: Pick<PlannerEvent, "start" | "end" | "repeat">,
  from: string,
  to: string,
  limit = 1_000,
): PlannerOccurrence[] {
  if (!event.repeat) return [{ date: event.start.slice(0, 10), start: event.start, end: event.end }];
  const startMs = Date.parse(`${event.start}:00Z`);
  const lengthMs = Math.max(0, Date.parse(`${event.end}:00Z`) - startMs);
  const spanDays = Math.max(
    0,
    Math.round(
      (Date.parse(`${event.end.slice(0, 10)}T12:00Z`) - Date.parse(`${event.start.slice(0, 10)}T12:00Z`)) / 86_400_000,
    ),
  );
  return plannerOccurrences(event.start, event.repeat, from, to, { spanDays, limit }).map((date) => {
    const start = `${date}${event.start.slice(10)}`;
    return { date, start, end: new Date(Date.parse(`${start}:00Z`) + lengthMs).toISOString().slice(0, 16) };
  });
}

/**
 * Fork (WP-CALENDAR): the op for changing one occurrence of a repeating event, or all of them.
 * - "one": the occurrence is left out of the series (`repeat.exceptDates`) and, unless it is deleted, a plain copy
 *   takes its new time (linked back to the series). One batch, so one undo step.
 * - "all": the series moves by the same amount (and takes the new length); deleting trashes the series.
 */
export function plannerOccurrenceOp(
  series: PlannerEvent,
  occurrence: string,
  change: { start: string; end: string; allDay: boolean } | "delete",
  scope: "one" | "all",
): PlannerOp {
  const repeat = series.repeat;
  if (scope === "all" || !repeat) {
    if (change === "delete") return { kind: "trash", entity: "event", ids: [series.id] };
    const minutes = (from: string, to: string) =>
      Math.round((Date.parse(`${to}:00Z`) - Date.parse(`${from}:00Z`)) / 60_000);
    const occurrenceStart = `${occurrence}${series.start.slice(10)}`;
    const shiftMin = minutes(occurrenceStart, change.start.length === 10 ? `${change.start}T00:00` : change.start);
    const start = new Date(Date.parse(`${series.start}:00Z`) + shiftMin * 60_000).toISOString().slice(0, 16);
    const lengthMin = change.allDay
      ? minutes(`${change.start.slice(0, 10)}T00:00`, `${change.end.slice(0, 10)}T23:59`)
      : minutes(change.start, change.end);
    const end = new Date(Date.parse(`${start}:00Z`) + lengthMin * 60_000).toISOString().slice(0, 16);
    return {
      kind: "update",
      entity: "event",
      id: series.id,
      patch: change.allDay
        ? { start: `${start.slice(0, 10)}T00:00`, end: `${end.slice(0, 10)}T23:59`, allDay: true }
        : { start, end, allDay: false },
    };
  }
  const except = [...new Set([...(repeat.exceptDates ?? []), occurrence])].sort();
  const leaveOut: PlannerOp = {
    kind: "update",
    entity: "event",
    id: series.id,
    patch: { repeat: { ...repeat, exceptDates: except } },
  };
  if (change === "delete") return leaveOut;
  const copy: PlannerEventInput = {
    title: series.title,
    start: change.allDay ? `${change.start.slice(0, 10)}T00:00` : change.start,
    end: change.allDay ? `${change.end.slice(0, 10)}T23:59` : change.end,
    allDay: change.allDay,
    attendees: series.attendees,
    links: [...series.links.filter((link) => link.kind !== "event"), { kind: "event", id: series.id }],
    ...(series.notes ? { notes: series.notes } : {}),
    ...(series.location ? { location: series.location } : {}),
    ...(series.calendarId ? { calendarId: series.calendarId } : {}),
  };
  return { kind: "batch", ops: [leaveOut, { kind: "create", entity: "event", item: copy }] };
}

export interface PlannerNote extends PlannerItemBase {
  title: string;
  bodyMd: string;
  date?: string | undefined;
  parentId?: string | undefined;
  icon?: string | undefined;
  cover?: string | undefined;
  tags: string[];
  /** Fork (WP-MAGIC): the note's Magic Lines setup (instructions, level, bot). */
  magic?: PlannerNoteMagic | undefined;
}

/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): a saved view's due filter, resolved when the view runs, never when it
 * is saved: a "today" view saved yesterday shows today. `upcoming` is the Tasks page's "Upcoming" (dated today or
 * later); `this_week` runs from today to the end of the calendar week (Monday first), `this_month` to the month's end.
 */
export const PLANNER_VIEW_DUE_PRESETS = [
  "overdue",
  "today",
  "tomorrow",
  "this_week",
  "next_7_days",
  "next_30_days",
  "this_month",
  "upcoming",
  "has_date",
  "no_date",
] as const;
export type PlannerViewDuePreset = (typeof PLANNER_VIEW_DUE_PRESETS)[number];

/** Fork (WP-VIEWS, also WP-TASKS' "Draft" grouping): a task's draft state, the newest that counts. */
export const PLANNER_DRAFT_GROUPS = ["none", "running", "ready", "accepted", "failed"] as const;
export type PlannerDraftGroup = (typeof PLANNER_DRAFT_GROUPS)[number];

export interface PlannerRelativeDue {
  /** Fork (WP-VIEWS): a named range; wins over the fields below. */
  preset?: PlannerViewDuePreset | undefined;
  overdue?: boolean | undefined;
  none?: boolean | undefined;
  fromDays?: number | undefined;
  toDays?: number | undefined;
}

/**
 * A saved view's filters (fork WP-VIEWS). Every filter that is set must match. Status, priority, source,
 * recurring, owners, assignees and draft state apply to tasks only, so setting one leaves events and notes out.
 * - `owners`: the bot on the task (its first assignee, else its owner bot), or `"user"` for none, as the Tasks
 *   page's Bots filter and owner grouping. `assignees`: any of the task's assignees, `"none"` for none.
 * - `tags`: any of them (case-insensitive). `folders`: folder view ids; an item is in a folder when it carries
 *   one of that folder view's tags.
 */
export interface PlannerViewQuery {
  entities?: PlannerEntity[] | undefined;
  status?: PlannerTaskStatus[] | undefined;
  due?: PlannerRelativeDue | undefined;
  priority?: PlannerPriority[] | undefined;
  tags?: string[] | undefined;
  owners?: string[] | undefined;
  assignees?: string[] | undefined;
  draftStates?: PlannerDraftState[] | undefined;
  text?: string | undefined;
  includeDone?: boolean | undefined;
  /** Fork (WP-VIEWS): where the task came from (`/task`, an agent, sync…). */
  sources?: PlannerSource[] | undefined;
  /** Fork (WP-VIEWS): only repeating tasks and habits (Woday's "Recurring" source). */
  recurring?: boolean | undefined;
  /** Fork (WP-VIEWS): folder view ids. */
  folders?: string[] | undefined;
  /** Fork (WP-VIEWS): the task's draft state (`none`: no drafts). */
  drafts?: PlannerDraftGroup[] | undefined;
  /** Fork (WP-VIEWS): leave done and cancelled tasks out. */
  hideCompleted?: boolean | undefined;
}

/** Fork (WP-VIEWS): a Calendar page tab's own settings. */
export interface PlannerViewCalendar {
  view: "day" | "days" | "week" | "month";
  daysCount?: number | undefined;
  /** Calendar sources this tab hides: "event", "task", "run", "record". */
  hidden?: string[] | undefined;
}

export interface PlannerView extends PlannerItemBase {
  name: string;
  scope: PlannerViewScope;
  page?: PlannerPage | undefined;
  layout: PlannerViewLayout;
  query: PlannerViewQuery;
  group?: string | undefined;
  sort?: string | undefined;
  fields?: string[] | undefined;
  order: number;
  /** Fork (WP-VIEWS): an emoji or icon name. */
  icon?: string | undefined;
  /** Fork (WP-VIEWS): the sort runs descending. */
  sortDesc?: boolean | undefined;
  /** Fork (WP-VIEWS): a Calendar page tab's calendar settings. */
  calendar?: PlannerViewCalendar | undefined;
  /**
   * Fork (WP-VIEWS): a Collections page tab: a saved copy of one table's view settings (`CollectionViews` as
   * JSON; the Collections page parses it with its own guard). The planner runner does not run these.
   */
  collection?: { table: string; viewsJson: string } | undefined;
}

export interface PlannerItems {
  task: PlannerTask;
  event: PlannerEvent;
  note: PlannerNote;
  view: PlannerView;
}
export type PlannerItem = PlannerItems[PlannerEntity];

type ItemManaged = "id" | "createdBy" | "createdAt" | "updatedAt" | "trashedAt";
type Clearable<T> = { [Key in keyof T]?: T[Key] | null | undefined };
type Optional<T> = { [Key in keyof T]?: T[Key] | undefined };

export type PlannerTaskInput = Optional<Omit<PlannerTask, ItemManaged | "drafts" | "completedAt">> & {
  id?: string | undefined;
  title: string;
};
export type PlannerEventInput = Optional<Omit<PlannerEvent, ItemManaged>> & {
  id?: string | undefined;
  title: string;
  start: string;
  end: string;
};
export type PlannerNoteInput = Optional<Omit<PlannerNote, ItemManaged>> & { id?: string | undefined; title: string };
export type PlannerViewInput = Optional<Omit<PlannerView, ItemManaged>> & { id?: string | undefined; name: string };

export type PlannerTaskPatch = Clearable<Omit<PlannerTask, ItemManaged | "drafts" | "completedAt" | "source">>;
export type PlannerEventPatch = Clearable<Omit<PlannerEvent, ItemManaged | "source">>;
export type PlannerNotePatch = Clearable<Omit<PlannerNote, ItemManaged | "source">>;
export type PlannerViewPatch = Clearable<Omit<PlannerView, ItemManaged | "source">>;

export interface PlannerMoveTarget {
  due?: PlannerDue | null | undefined;
  status?: PlannerTaskStatus | undefined;
  waitUntil?: string | null | undefined;
  parentId?: string | null | undefined;
  order?: number | undefined;
}

export type TaskDraftInput = Omit<TaskDraft, "id" | "taskId" | "startedAt"> & {
  id?: string | undefined;
  startedAt?: string | undefined;
};

/**
 * The one write type. `put` and `delete` are what the journal stores as inverses (a full record back, or a
 * created item gone); people and agents normally use the others.
 */
export type PlannerOp =
  | { kind: "create"; entity: "task"; item: PlannerTaskInput }
  | { kind: "create"; entity: "event"; item: PlannerEventInput }
  | { kind: "create"; entity: "note"; item: PlannerNoteInput }
  | { kind: "create"; entity: "view"; item: PlannerViewInput }
  | { kind: "update"; entity: "task"; id: string; patch: PlannerTaskPatch }
  | { kind: "update"; entity: "event"; id: string; patch: PlannerEventPatch }
  | { kind: "update"; entity: "note"; id: string; patch: PlannerNotePatch }
  | { kind: "update"; entity: "view"; id: string; patch: PlannerViewPatch }
  | { kind: "complete"; id: string; done: boolean }
  | { kind: "move"; ids: string[]; to: PlannerMoveTarget }
  | { kind: "draft"; taskId: string; draft: TaskDraftInput }
  | { kind: "trash"; entity: PlannerEntity; ids: string[] }
  | { kind: "restore"; entity: PlannerEntity; ids: string[] }
  | { kind: "delete"; entity: PlannerEntity; ids: string[] }
  | { kind: "put"; entity: "task"; items: PlannerTask[] }
  | { kind: "put"; entity: "event"; items: PlannerEvent[] }
  | { kind: "put"; entity: "note"; items: PlannerNote[] }
  | { kind: "put"; entity: "view"; items: PlannerView[] }
  | { kind: "batch"; ops: PlannerOp[] }
  /**
   * Fork (WP-HABITS): tick or untick one day of a habit (back-fill a missed day, or fix a wrong one). Ticking
   * the day the habit is due on (or a later one, up to today) also moves it to its next day.
   */
  | { kind: "habit"; id: string; date: string; done: boolean }
  /** Fork (WP-HABITS): a habit's history rows as they were (the journal's inverse of a tick); no rules run. */
  | { kind: "habit_log"; id: string; set: PlannerHabitEntry[]; unset: string[] };
export type PlannerOpKind = PlannerOp["kind"];

export interface PlannerItemRef {
  entity: PlannerEntity;
  id: string;
}

export interface PlannerChange {
  id: string;
  seq: number;
  at: string;
  actor: PlannerActor;
  groupId: string;
  op: PlannerOp;
  inverse: PlannerOp;
  summary: string;
  refs: PlannerItemRef[];
  undoable: boolean;
  undoes?: string | undefined;
  undoneBy?: string | undefined;
  proposalId?: string | undefined;
  approvedBy?: PlannerActor | undefined;
}

export const PLANNER_PROPOSAL_STATES = ["pending", "approved", "rejected"] as const;
export type PlannerProposalState = (typeof PLANNER_PROPOSAL_STATES)[number];

export interface PlannerProposal {
  id: string;
  agentId: string;
  threadId?: string | undefined;
  turnId?: string | undefined;
  groupId: string;
  op: PlannerOp;
  reason: string;
  summary: string;
  state: PlannerProposalState;
  createdAt: string;
  decidedAt?: string | undefined;
  changeId?: string | undefined;
}

export type PlannerApplyResult =
  | { status: "applied"; change: PlannerChange; refs: PlannerItemRef[] }
  | { status: "pending"; proposal: PlannerProposal };

export type PlannerApprovalKind = "update" | "complete" | "move" | "trash" | "delete" | "bulk";

export interface PlannerSettings {
  version: 1;
  capture: {
    chatLink: boolean;
    selectedMessages: boolean;
    inlineTokens: boolean;
    recentMessages: number;
  };
  drafts: { mode: "auto_assign" | "side_by_side"; sideBySideMax: number };
  autonomy: { default: PlannerAutonomy; perAgent: Record<string, PlannerAutonomy> };
  defaultOwner: "user" | "chat_agent";
  defaultAssignee: "auto" | "chat_agent" | "none";
  approvals: {
    askBeforeChanges: Record<string, boolean>;
    alwaysAllow: Record<string, PlannerApprovalKind[]>;
  };
  naming: "tasks-and-runs" | "plan-group";
  /** Fork #151 (WP-TODAY): when the user's day starts and ends, local `HH:MM`. Unset: `DEFAULT_PLANNER_DAY`. */
  day?: PlannerDayHours | undefined;
  /** Fork (docs/fork/FEATURES.md, WP-CALENDAR): the calendar's weekend tint. */
  calendar?: PlannerCalendarSettings | undefined;
  /** Fork (WP-MAGIC): Magic Lines everywhere, the default bot and the per-note AI budget. */
  magicLines?: MagicLinesSettings | undefined;
}

/** Fork #151 (WP-TODAY): the user's day. The "Still on your plate" card shows from 2 h before `end`. */
export interface PlannerDayHours {
  start: string;
  end: string;
}

export const DEFAULT_PLANNER_DAY: PlannerDayHours = { start: "08:00", end: "22:00" };

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/u;

export function isPlannerDayHours(value: unknown): value is PlannerDayHours {
  return (
    isDynamicRecord(value) &&
    isString(value.start) &&
    CLOCK.test(value.start) &&
    isString(value.end) &&
    CLOCK.test(value.end) &&
    value.start < value.end
  );
}

export function plannerDayHours(settings: Pick<PlannerSettings, "day">): PlannerDayHours {
  return settings.day && isPlannerDayHours(settings.day) ? settings.day : DEFAULT_PLANNER_DAY;
}

/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): the calendar's weekend tint. Its working hours are the user's day
 * (`plannerDayHours`, Woday's "Day starts at" / "Day ends at"), which `plan_find_free_time` also searches in.
 */
export interface PlannerCalendarSettings {
  tintWeekends: boolean;
}

export const DEFAULT_PLANNER_CALENDAR_SETTINGS: PlannerCalendarSettings = { tintWeekends: true };

export function plannerCalendarSettings(settings: Pick<PlannerSettings, "calendar">): PlannerCalendarSettings {
  return settings.calendar && isPlannerCalendarSettings(settings.calendar)
    ? settings.calendar
    : DEFAULT_PLANNER_CALENDAR_SETTINGS;
}

/** Elias's answers of 29 Nov 2026; Q4 (owner) and Q5 (naming) are defaults until he answers. */
export const DEFAULT_PLANNER_SETTINGS: PlannerSettings = {
  version: 1,
  capture: { chatLink: true, selectedMessages: true, inlineTokens: true, recentMessages: 0 },
  drafts: { mode: "auto_assign", sideBySideMax: 3 },
  autonomy: { default: "analyze_auto", perAgent: {} },
  defaultOwner: "user",
  defaultAssignee: "auto",
  approvals: { askBeforeChanges: {}, alwaysAllow: {} },
  naming: "tasks-and-runs",
};

export function effectivePlannerAutonomy(
  task: Pick<PlannerTask, "autonomy" | "owner" | "assignees">,
  settings: PlannerSettings,
): PlannerAutonomy {
  if (task.autonomy) return task.autonomy;
  const agentId = task.owner.kind === "agent" ? task.owner.agentId : task.assignees[0];
  return (agentId === undefined ? undefined : settings.autonomy.perAgent[agentId]) ?? settings.autonomy.default;
}

export interface PlannerTaskQuery {
  ids?: string[] | undefined;
  status?: PlannerTaskStatus[] | undefined;
  includeDone?: boolean | undefined;
  dueFrom?: string | undefined;
  dueTo?: string | undefined;
  overdueOn?: string | undefined;
  noDue?: boolean | undefined;
  /** Fork #151: only tasks whose due period is this (for example "week" without a date). */
  period?: PlannerDuePeriod | undefined;
  /** Fork #151: only tasks with a draft or analysis in this state (for example "ready": waiting for a click). */
  draftState?: PlannerDraftState | undefined;
  owner?: string | undefined;
  assignee?: string | undefined;
  tag?: string | undefined;
  parentId?: string | null | undefined;
  text?: string | undefined;
  includeTrashed?: boolean | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface PlannerTaskPage {
  tasks: PlannerTask[];
  next: string | null;
}

export interface PlannerRangeQuery {
  from: string;
  to: string;
}

/** Everything the calendar grid shows from the planner for a range of days (both inclusive). */
export interface PlannerCalendarRange {
  from: string;
  to: string;
  events: PlannerEvent[];
  /** Dated tasks, done ones included, from a month before `from` (week and month tasks start earlier) to `to`. */
  tasks: PlannerTask[];
  truncated: boolean;
}

export const PLANNER_CALENDAR_LIMIT = 10_000;

export interface PlannerAgendaQuery {
  date?: string | undefined;
  days?: number | undefined;
}

/** A task of this priority is "important" in the Today summary (fork #151). */
export const PLANNER_IMPORTANT_PRIORITY = 3;

/**
 * Fork #151 (WP-TODAY): exact counts for the agenda's days, from the store (not from the capped lists), so the
 * Today summary and `plan_agenda` say the same. Open tasks only, except `done`.
 * - `due`: open tasks due in the range; split into `habits` (they repeat), `important` (priority 3, not a
 *   habit) and `tasks` (the rest), so `habits + important + tasks = due`.
 * - `overdue`: open tasks due before the range; `overdueImportant` of them are priority 3.
 * - `events`: events that overlap the range. `done`: tasks due in the range that are done.
 */
export interface PlannerAgendaCounts {
  due: number;
  tasks: number;
  habits: number;
  important: number;
  overdue: number;
  overdueImportant: number;
  events: number;
  done: number;
}

export interface PlannerAgenda {
  from: string;
  to: string;
  overdue: PlannerTask[];
  due: PlannerTask[];
  undated: number;
  inbox: number;
  events: PlannerEvent[];
  counts: PlannerAgendaCounts;
}

const AGENDA_COUNT_KEYS = [
  "due",
  "tasks",
  "habits",
  "important",
  "overdue",
  "overdueImportant",
  "events",
  "done",
] as const satisfies readonly (keyof PlannerAgendaCounts)[];

export function isPlannerAgendaCounts(value: unknown): value is PlannerAgendaCounts {
  return (
    isDynamicRecord(value) &&
    AGENDA_COUNT_KEYS.every((key) => {
      const count = value[key];
      return isNumber(count) && Number.isInteger(count) && count >= 0;
    })
  );
}

export interface PlannerSearchQuery {
  text: string;
  entities?: PlannerEntity[] | undefined;
  limit?: number | undefined;
}

export interface PlannerSearchHit {
  entity: PlannerEntity;
  id: string;
  title: string;
  snippet: string;
}

export interface PlannerHistoryQuery {
  limit?: number | undefined;
  itemId?: string | undefined;
  agentId?: string | undefined;
  beforeSeq?: number | undefined;
}

export interface PlannerUndoInput {
  changeId?: string | undefined;
  groupId?: string | undefined;
}

export interface PlannerApplyInput {
  op: PlannerOp;
  groupId?: string | undefined;
  /** Fork (WP-NOTES): fold a note save into its typing session's journal entry. */
  coalesce?: boolean | undefined;
}

export interface PlannerDecideInput {
  proposalId: string;
  approve: boolean;
  alwaysAllow?: boolean | undefined;
}

export interface PlannerSnapshot {
  revision: number;
  pendingProposals: number;
}

export type PlannerChangedEvent = {
  type: "planner-changed";
  revision: number;
  changeId: string | null;
  proposalId: string | null;
  groupId: string | null;
  refs: PlannerItemRef[];
};

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function isOptional(value: unknown, guard: (value: unknown) => boolean): boolean {
  return value === undefined || guard(value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

export function isPlannerActor(value: unknown): value is PlannerActor {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "user") return isOptional(value.personId, isString);
  if (value.kind === "agent")
    return isIdentifier(value.agentId) && isOptional(value.threadId, isString) && isOptional(value.turnId, isString);
  return value.kind === "sync" && isString(value.source);
}

function isOwner(value: unknown): value is PlannerOwner {
  if (!isDynamicRecord(value)) return false;
  return value.kind === "user" || (value.kind === "agent" && isIdentifier(value.agentId));
}

function isItemBase(value: unknown): value is PlannerItemBase {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isOwner(value.owner) &&
    Array.isArray(value.links) &&
    value.links.every(isDynamicRecord) &&
    isOneOf(PLANNER_SOURCES, value.source) &&
    isPlannerActor(value.createdBy) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptional(value.trashedAt, isString)
  );
}

export function isPlannerTask(value: unknown): value is PlannerTask {
  return (
    isItemBase(value) &&
    isDynamicRecord(value) &&
    isString(value.title) &&
    isOneOf(PLANNER_TASK_STATUSES, value.status) &&
    isOneOf(PLANNER_PRIORITIES, value.priority) &&
    isStringList(value.tags) &&
    isNumber(value.order) &&
    isStringList(value.assignees) &&
    Array.isArray(value.drafts) &&
    isOptional(value.autonomy, (autonomy) => isOneOf(PLANNER_AUTONOMY_LEVELS, autonomy))
  );
}

export function isPlannerEvent(value: unknown): value is PlannerEvent {
  return (
    isItemBase(value) &&
    isDynamicRecord(value) &&
    isString(value.title) &&
    isString(value.start) &&
    isString(value.end) &&
    isBoolean(value.allDay) &&
    isStringList(value.attendees)
  );
}

export function isPlannerNote(value: unknown): value is PlannerNote {
  return (
    isItemBase(value) &&
    isDynamicRecord(value) &&
    isString(value.title) &&
    isString(value.bodyMd) &&
    isOptional(value.magic, isPlannerNoteMagic)
  );
}

export function isPlannerView(value: unknown): value is PlannerView {
  return (
    isItemBase(value) &&
    isDynamicRecord(value) &&
    isString(value.name) &&
    isOneOf(PLANNER_VIEW_LAYOUTS, value.layout) &&
    isDynamicRecord(value.query)
  );
}

export function isPlannerItemRef(value: unknown): value is PlannerItemRef {
  return isDynamicRecord(value) && isOneOf(PLANNER_ENTITIES, value.entity) && isIdentifier(value.id);
}

function isPlannerOpShape(value: unknown): value is PlannerOp {
  return isDynamicRecord(value) && isString(value.kind);
}

export function isPlannerChange(value: unknown): value is PlannerChange {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isNumber(value.seq) &&
    isString(value.at) &&
    isPlannerActor(value.actor) &&
    isString(value.groupId) &&
    isPlannerOpShape(value.op) &&
    isPlannerOpShape(value.inverse) &&
    isString(value.summary) &&
    Array.isArray(value.refs) &&
    value.refs.every(isPlannerItemRef) &&
    isBoolean(value.undoable)
  );
}

export function isPlannerProposal(value: unknown): value is PlannerProposal {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isIdentifier(value.agentId) &&
    isString(value.groupId) &&
    isPlannerOpShape(value.op) &&
    isString(value.reason) &&
    isString(value.summary) &&
    isOneOf(PLANNER_PROPOSAL_STATES, value.state) &&
    isString(value.createdAt)
  );
}

export function isPlannerApplyResult(value: unknown): value is PlannerApplyResult {
  if (!isDynamicRecord(value)) return false;
  if (value.status === "applied")
    return isPlannerChange(value.change) && Array.isArray(value.refs) && value.refs.every(isPlannerItemRef);
  return value.status === "pending" && isPlannerProposal(value.proposal);
}

export function isPlannerTaskPage(value: unknown): value is PlannerTaskPage {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isPlannerTask) &&
    (value.next === null || isString(value.next))
  );
}

export function isPlannerEventList(value: unknown): value is PlannerEvent[] {
  return Array.isArray(value) && value.every(isPlannerEvent);
}

export function isPlannerAgenda(value: unknown): value is PlannerAgenda {
  return (
    isDynamicRecord(value) &&
    isString(value.from) &&
    DATE.test(value.from) &&
    isString(value.to) &&
    Array.isArray(value.overdue) &&
    value.overdue.every(isPlannerTask) &&
    Array.isArray(value.due) &&
    value.due.every(isPlannerTask) &&
    isNumber(value.undated) &&
    isNumber(value.inbox) &&
    isPlannerEventList(value.events) &&
    isPlannerAgendaCounts(value.counts)
  );
}

export function isPlannerSearchHits(value: unknown): value is PlannerSearchHit[] {
  return (
    Array.isArray(value) &&
    value.every(
      (hit) =>
        isDynamicRecord(hit) &&
        isOneOf(PLANNER_ENTITIES, hit.entity) &&
        isIdentifier(hit.id) &&
        isString(hit.title) &&
        isString(hit.snippet),
    )
  );
}

export function isPlannerItem(value: unknown): value is PlannerItem {
  return isPlannerTask(value) || isPlannerEvent(value) || isPlannerNote(value) || isPlannerView(value);
}

export function isPlannerChangeList(value: unknown): value is PlannerChange[] {
  return Array.isArray(value) && value.every(isPlannerChange);
}

export function isPlannerProposalList(value: unknown): value is PlannerProposal[] {
  return Array.isArray(value) && value.every(isPlannerProposal);
}

function isRecordOf<T>(value: unknown, guard: (entry: unknown) => entry is T): value is Record<string, T> {
  return isDynamicRecord(value) && Object.values(value).every(guard);
}

export function isPlannerSettings(value: unknown): value is PlannerSettings {
  if (!isDynamicRecord(value) || value.version !== 1) return false;
  const { capture, drafts, autonomy, approvals } = value;
  return (
    isDynamicRecord(capture) &&
    isBoolean(capture.chatLink) &&
    isBoolean(capture.selectedMessages) &&
    isBoolean(capture.inlineTokens) &&
    isNumber(capture.recentMessages) &&
    Number.isInteger(capture.recentMessages) &&
    capture.recentMessages >= 0 &&
    capture.recentMessages <= 50 &&
    isDynamicRecord(drafts) &&
    isOneOf(["auto_assign", "side_by_side"], drafts.mode) &&
    isNumber(drafts.sideBySideMax) &&
    Number.isInteger(drafts.sideBySideMax) &&
    drafts.sideBySideMax >= 1 &&
    drafts.sideBySideMax <= 8 &&
    isDynamicRecord(autonomy) &&
    isOneOf(PLANNER_AUTONOMY_LEVELS, autonomy.default) &&
    isRecordOf(autonomy.perAgent, (level): level is PlannerAutonomy => isOneOf(PLANNER_AUTONOMY_LEVELS, level)) &&
    isOneOf(["user", "chat_agent"], value.defaultOwner) &&
    isOneOf(["auto", "chat_agent", "none"], value.defaultAssignee) &&
    isDynamicRecord(approvals) &&
    isRecordOf(approvals.askBeforeChanges, isBoolean) &&
    isRecordOf(
      approvals.alwaysAllow,
      (kinds): kinds is PlannerApprovalKind[] =>
        isStringList(kinds) && kinds.every((kind) => isOneOf(PLANNER_APPROVAL_KINDS, kind)),
    ) &&
    isOneOf(["tasks-and-runs", "plan-group"], value.naming) &&
    (value.day === undefined || isPlannerDayHours(value.day)) &&
    (value.calendar === undefined || isPlannerCalendarSettings(value.calendar)) &&
    (value.magicLines === undefined || isMagicLinesSettings(value.magicLines))
  );
}

export function isPlannerCalendarSettings(value: unknown): value is PlannerCalendarSettings {
  return isDynamicRecord(value) && isBoolean(value.tintWeekends);
}

export function isPlannerCalendarRange(value: unknown): value is PlannerCalendarRange {
  return (
    isDynamicRecord(value) &&
    isPlannerDate(value.from) &&
    isPlannerDate(value.to) &&
    isPlannerEventList(value.events) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isPlannerTask) &&
    isBoolean(value.truncated)
  );
}

export const PLANNER_APPROVAL_KINDS: readonly PlannerApprovalKind[] = [
  "update",
  "complete",
  "move",
  "trash",
  "delete",
  "bulk",
];

export function isPlannerSnapshot(value: unknown): value is PlannerSnapshot {
  return isDynamicRecord(value) && isNumber(value.revision) && isNumber(value.pendingProposals);
}

export function isPlannerChangedEvent(value: unknown): value is PlannerChangedEvent {
  return (
    isDynamicRecord(value) &&
    value.type === "planner-changed" &&
    isNumber(value.revision) &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    (value.changeId === null || isIdentifier(value.changeId)) &&
    (value.proposalId === null || isIdentifier(value.proposalId)) &&
    (value.groupId === null || isString(value.groupId)) &&
    Array.isArray(value.refs) &&
    value.refs.length <= PLANNER_LIMITS.eventIds &&
    value.refs.every(isPlannerItemRef)
  );
}

export function isPlannerDate(value: unknown): value is string {
  return isString(value) && DATE.test(value);
}

// Fork (docs/fork/FEATURES.md #155, WP-NOTES): the notes list, one note, and items by reference.

export interface PlannerNoteQuery {
  text?: string | undefined;
  tag?: string | undefined;
  /** Notes pinned to this day. */
  date?: string | undefined;
  /** Only notes pinned to a day (true) or only undated ones (false). */
  dated?: boolean | undefined;
  /** A task's notes (`parentId` = the task) are left out unless asked for. */
  parentId?: string | undefined;
  sort?: "edited" | "created" | "title" | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface PlannerNoteSummary {
  id: string;
  title: string;
  icon?: string;
  cover?: string;
  date?: string;
  parentId?: string;
  tags: string[];
  snippet: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerNotePage {
  notes: PlannerNoteSummary[];
  next: string | null;
  /** Every tag on a note (not on a task note), with how many notes carry it. */
  tags: { tag: string; count: number }[];
}

export interface PlannerNoteLookup {
  id?: string | undefined;
  /** The day note of this date: the first undeleted, task-less note pinned to it. */
  date?: string | undefined;
}

export function isPlannerNoteSummary(value: unknown): value is PlannerNoteSummary {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isString(value.title) &&
    isStringList(value.tags) &&
    isString(value.snippet) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptional(value.date, isString) &&
    isOptional(value.icon, isString) &&
    isOptional(value.cover, isString)
  );
}

export function isPlannerNotePage(value: unknown): value is PlannerNotePage {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.notes) &&
    value.notes.every(isPlannerNoteSummary) &&
    (value.next === null || isString(value.next)) &&
    Array.isArray(value.tags) &&
    value.tags.every((entry) => isDynamicRecord(entry) && isString(entry.tag) && isNumber(entry.count))
  );
}

export function isPlannerNoteOrNull(value: unknown): value is PlannerNote | null {
  return value === null || isPlannerNote(value);
}

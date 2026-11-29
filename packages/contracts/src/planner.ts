/**
 * Fork (docs/fork/FEATURES.md #146, "Planner core"): the planner's item model, its one write op type, the
 * change journal, approvals and settings. Every surface (pages, `/task`, agent tools, sync) writes through
 * `PlannerStore.apply(op, actor)` with these shapes.
 *
 * Times: `createdAt`/`updatedAt` are ISO 8601. Dates are `YYYY-MM-DD`, times `HH:MM`, and event start and end
 * are local wall-clock `YYYY-MM-DDTHH:MM` (a sync adapter converts).
 */

import { isIdentifier } from "./ipc-bounded-values";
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
  | { kind: "user"; personId?: string }
  | { kind: "agent"; agentId: string; threadId?: string; turnId?: string }
  | { kind: "sync"; source: string };
export type Actor = PlannerActor;

export type PlannerOwner = { kind: "user" } | { kind: "agent"; agentId: string };

export interface PlannerDue {
  date?: string;
  time?: string;
  period?: PlannerDuePeriod;
}

export interface PlannerRepeatRule {
  every: "day" | "week" | "month" | "year";
  interval: number;
  weekdays?: number[];
  until?: string;
  count?: number;
  habit?: { target?: number; agentCanComplete?: boolean };
}

export type PlannerLink =
  | {
      kind: "chat";
      agentId: string;
      threadId?: string;
      messageId?: string;
      messageIds?: string[];
      contextSnapshot?: string;
    }
  | { kind: "run"; agentId: string; threadId: string; agentTaskId?: string }
  | { kind: "task" | "event" | "note" | "view"; id: string }
  | { kind: "record"; table: string; rowId: string }
  | { kind: "url"; url: string; title?: string };

/** Who OpenBot picked to work a task, and why (Elias: auto-assign by matching agent titles and descriptions). */
export interface PlannerAssignment {
  agentId: string;
  method: "auto" | "manual" | "chat";
  reason: string;
  score?: number;
  candidates?: { agentId: string; score: number }[];
  at: string;
}

export interface TaskDraft {
  id: string;
  taskId: string;
  kind: PlannerDraftKind;
  agentId: string;
  threadId?: string;
  state: PlannerDraftState;
  summary?: string;
  contentMd?: string;
  files?: string[];
  confidence?: number;
  estimateMin?: number;
  brief?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface PlannerExternal {
  source: string;
  id: string;
  readOnly?: boolean;
  etag?: string;
}

interface PlannerItemBase {
  id: string;
  owner: PlannerOwner;
  links: PlannerLink[];
  source: PlannerSource;
  external?: PlannerExternal;
  createdBy: PlannerActor;
  createdAt: string;
  updatedAt: string;
  trashedAt?: string;
}

export interface PlannerTask extends PlannerItemBase {
  title: string;
  notes?: string;
  noteId?: string;
  status: PlannerTaskStatus;
  priority: PlannerPriority;
  due?: PlannerDue;
  waitUntil?: string;
  durationMin?: number;
  reminderAt?: string;
  repeat?: PlannerRepeatRule;
  parentId?: string;
  tags: string[];
  order: number;
  assignees: string[];
  assignment?: PlannerAssignment;
  drafts: TaskDraft[];
  autonomy?: PlannerAutonomy;
  completedAt?: string;
}

export interface PlannerEvent extends PlannerItemBase {
  title: string;
  notes?: string;
  start: string;
  end: string;
  allDay: boolean;
  timezone?: string;
  location?: string;
  calendarId?: string;
  repeat?: PlannerRepeatRule;
  attendees: string[];
}

export interface PlannerNote extends PlannerItemBase {
  title: string;
  bodyMd: string;
  date?: string;
  parentId?: string;
  icon?: string;
  cover?: string;
  tags: string[];
}

export interface PlannerRelativeDue {
  overdue?: boolean;
  none?: boolean;
  fromDays?: number;
  toDays?: number;
}

export interface PlannerViewQuery {
  entities?: PlannerEntity[];
  status?: PlannerTaskStatus[];
  due?: PlannerRelativeDue;
  priority?: PlannerPriority[];
  tags?: string[];
  owners?: string[];
  assignees?: string[];
  draftStates?: PlannerDraftState[];
  text?: string;
  includeDone?: boolean;
}

export interface PlannerView extends PlannerItemBase {
  name: string;
  scope: PlannerViewScope;
  page?: PlannerPage;
  layout: PlannerViewLayout;
  query: PlannerViewQuery;
  group?: string;
  sort?: string;
  fields?: string[];
  order: number;
}

export interface PlannerItems {
  task: PlannerTask;
  event: PlannerEvent;
  note: PlannerNote;
  view: PlannerView;
}
export type PlannerItem = PlannerItems[PlannerEntity];

type ItemManaged = "id" | "createdBy" | "createdAt" | "updatedAt" | "trashedAt";
type Clearable<T> = { [Key in keyof T]?: T[Key] | null };

export type PlannerTaskInput = Partial<Omit<PlannerTask, ItemManaged | "drafts" | "completedAt">> & {
  id?: string;
  title: string;
};
export type PlannerEventInput = Partial<Omit<PlannerEvent, ItemManaged>> & {
  id?: string;
  title: string;
  start: string;
  end: string;
};
export type PlannerNoteInput = Partial<Omit<PlannerNote, ItemManaged>> & { id?: string; title: string };
export type PlannerViewInput = Partial<Omit<PlannerView, ItemManaged>> & { id?: string; name: string };

export type PlannerTaskPatch = Clearable<Omit<PlannerTask, ItemManaged | "drafts" | "completedAt" | "source">>;
export type PlannerEventPatch = Clearable<Omit<PlannerEvent, ItemManaged | "source">>;
export type PlannerNotePatch = Clearable<Omit<PlannerNote, ItemManaged | "source">>;
export type PlannerViewPatch = Clearable<Omit<PlannerView, ItemManaged | "source">>;

export interface PlannerMoveTarget {
  due?: PlannerDue | null;
  status?: PlannerTaskStatus;
  parentId?: string | null;
  order?: number;
}

export type TaskDraftInput = Omit<TaskDraft, "id" | "taskId" | "startedAt"> & { id?: string; startedAt?: string };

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
  | { kind: "batch"; ops: PlannerOp[] };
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
  undoes?: string;
  undoneBy?: string;
  proposalId?: string;
  approvedBy?: PlannerActor;
}

export const PLANNER_PROPOSAL_STATES = ["pending", "approved", "rejected"] as const;
export type PlannerProposalState = (typeof PLANNER_PROPOSAL_STATES)[number];

export interface PlannerProposal {
  id: string;
  agentId: string;
  threadId?: string;
  turnId?: string;
  groupId: string;
  op: PlannerOp;
  reason: string;
  summary: string;
  state: PlannerProposalState;
  createdAt: string;
  decidedAt?: string;
  changeId?: string;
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
  status?: PlannerTaskStatus[];
  includeDone?: boolean;
  dueFrom?: string;
  dueTo?: string;
  overdueOn?: string;
  noDue?: boolean;
  owner?: string;
  assignee?: string;
  tag?: string;
  parentId?: string | null;
  text?: string;
  includeTrashed?: boolean;
  limit?: number;
  cursor?: string;
}

export interface PlannerTaskPage {
  tasks: PlannerTask[];
  next: string | null;
}

export interface PlannerRangeQuery {
  from: string;
  to: string;
}

export interface PlannerAgendaQuery {
  date?: string;
  days?: number;
}

export interface PlannerAgenda {
  from: string;
  to: string;
  overdue: PlannerTask[];
  due: PlannerTask[];
  undated: number;
  inbox: number;
  events: PlannerEvent[];
}

export interface PlannerSearchQuery {
  text: string;
  entities?: PlannerEntity[];
  limit?: number;
}

export interface PlannerSearchHit {
  entity: PlannerEntity;
  id: string;
  title: string;
  snippet: string;
}

export interface PlannerHistoryQuery {
  limit?: number;
  itemId?: string;
  agentId?: string;
  beforeSeq?: number;
}

export interface PlannerUndoInput {
  changeId?: string;
  groupId?: string;
}

export interface PlannerApplyInput {
  op: PlannerOp;
  groupId?: string;
}

export interface PlannerDecideInput {
  proposalId: string;
  approve: boolean;
  alwaysAllow?: boolean;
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
  return isItemBase(value) && isDynamicRecord(value) && isString(value.title) && isString(value.bodyMd);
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
    isPlannerEventList(value.events)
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
    isOneOf(["tasks-and-runs", "plan-group"], value.naming)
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

// Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): the planner journal read as an undo stack.
//
// A step is one change group: a user action, one agent turn (`turn:<agent>:<turn>`, every change of one reply),
// or one applied approval card (it keeps its turn's group). Undoing step S writes the inverses as group
// `undo:S`; redoing it undoes that undo as `redo:S`. So the newest change of a step says its state, and the
// journal alone is the stack: ⌘Z works for changes made before a restart and for bots' changes.
// Synced changes (actor `sync`) are steps that are never undone.

import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { PlannerTrashItem, UndoLabel, UndoNoun, UndoStep, UndoVerb } from "@openbot/contracts/app-undo";
import {
  isPlannerChange,
  type PlannerActor,
  type PlannerChange,
  type PlannerEntity,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerOp,
} from "@openbot/contracts/planner";
import { isString } from "@openbot/contracts/runtime-values";
import { readPlannerItem } from "./planner-ops";

export type PlannerStepKind = "do" | "undo" | "redo";

/** The step a change group belongs to, and whether the group did, undid or redid it. */
export function plannerStepOf(groupId: string): { step: string; kind: PlannerStepKind } {
  let rest = groupId;
  let undos = 0;
  let prefixed = false;
  for (;;) {
    if (rest.startsWith("undo:")) undos += 1;
    else if (!rest.startsWith("redo:")) break;
    prefixed = true;
    rest = rest.slice(5);
  }
  // `undo:undo:S` is how the page-local stacks before WP-UNDO wrote a redo.
  return { step: rest, kind: undos % 2 === 1 ? "undo" : prefixed ? "redo" : "do" };
}

/**
 * A draft run's own bookkeeping (`run:<draft>`: queued, running, ready, as WP-SLASH-TASK's side threads report)
 * is the bot's working state, not an edit: ⌘Z passes over it and History does not list it.
 */
function isBackgroundStep(step: string): boolean {
  return step.startsWith("run:");
}

export function plannerUndoGroup(step: string): string {
  return `undo:${step}`;
}

export function plannerRedoGroup(step: string): string {
  return `redo:${step}`;
}

interface JournalRow {
  seq: number;
  changeId: string;
  groupId: string;
  at: string;
  actorKind: PlannerActor["kind"];
  agentId: string | null;
  undoable: boolean;
  undoneBy: string | null;
  step: string;
  kind: PlannerStepKind;
}

const PAGE = 500;
/** How far back ⌘Z looks. The journal keeps everything; this bounds one key press. */
const MAX_SCAN = 20_000;

function* journalRows(db: DatabaseSync): Generator<JournalRow> {
  let before = Number.MAX_SAFE_INTEGER;
  let scanned = 0;
  const page = db.prepare(
    `SELECT seq, change_id, group_id, at, actor_kind, agent_id, undoable, undone_by FROM planner_changes
     WHERE seq < ? ORDER BY seq DESC LIMIT ${PAGE}`,
  );
  while (scanned < MAX_SCAN) {
    const rows = page.all(before);
    if (rows.length === 0) return;
    for (const row of rows) {
      const groupId = String(row.group_id);
      const { step, kind } = plannerStepOf(groupId);
      const actorKind = row.actor_kind === "agent" ? "agent" : row.actor_kind === "sync" ? "sync" : "user";
      before = Number(row.seq);
      scanned += 1;
      yield {
        seq: before,
        changeId: String(row.change_id),
        groupId,
        at: String(row.at),
        actorKind,
        agentId: isString(row.agent_id) ? row.agent_id : null,
        undoable: row.undoable === 1,
        undoneBy: isString(row.undone_by) ? row.undone_by : null,
        step,
        kind,
      };
    }
    if (rows.length < PAGE) return;
  }
}

function changeOf(value: unknown): PlannerChange | null {
  if (!isString(value)) return null;
  const change = JSON.parse(value);
  return isPlannerChange(change) ? change : null;
}

function changesWhere(db: DatabaseSync, where: string, values: SQLInputValue[]): PlannerChange[] {
  return db
    .prepare(`SELECT change_json FROM planner_changes WHERE ${where} ORDER BY seq DESC`)
    .all(...values)
    .flatMap((row) => {
      const change = changeOf(row.change_json);
      return change ? [change] : [];
    });
}

/** The changes ⌘Z (state `done`) or ⇧⌘Z (state `undone`) would take back for a step, newest first. */
export function plannerStepTargets(db: DatabaseSync, step: string, state: "done" | "undone"): PlannerChange[] {
  const groups = state === "done" ? [step, plannerRedoGroup(step), `undo:undo:${step}`] : [plannerUndoGroup(step)];
  return changesWhere(db, `undone_by IS NULL AND group_id IN (${groups.map(() => "?").join(", ")})`, groups);
}

/** Every change that did the step (undone ones too): what it was, for its label and actor. */
export function plannerStepChanges(db: DatabaseSync, step: string): PlannerChange[] {
  return changesWhere(db, "group_id = ?", [step]);
}

export interface PlannerJournalFilter {
  /** Only this agent's own steps (an agent's plan_undo and plan_redo). */
  agentId?: string | undefined;
}

export interface PlannerJournalState {
  /** The step ⌘Z undoes, and when it was last done or redone. */
  undo: { step: string; at: string } | null;
  /** The step ⇧⌘Z redoes, and when it was undone. */
  redo: { step: string; at: string } | null;
  /** The user's newest fresh change. */
  lastChangeAt: string | null;
  /** Synced changes newer than the undo step, by source: kept, never undone. */
  keptSync: string[];
}

const mine = (row: JournalRow, filter: PlannerJournalFilter) =>
  filter.agentId === undefined || (row.actorKind === "agent" && row.agentId === filter.agentId);

/**
 * One walk from the newest change back: the undo step is the newest step whose newest change did or redid it
 * (not a sync); the redo step is the newest undone step, unless the user made a fresh change after it.
 */
export function plannerJournalState(db: DatabaseSync, filter: PlannerJournalFilter = {}): PlannerJournalState {
  const seen = new Set<string>();
  const state: PlannerJournalState = { undo: null, redo: null, lastChangeAt: null, keptSync: [] };
  let redoClosed = false;
  for (const row of journalRows(db)) {
    if (row.kind === "do" && row.actorKind === "user" && state.lastChangeAt === null) state.lastChangeAt = row.at;
    if (seen.has(row.step) || isBackgroundStep(row.step)) {
      if (state.undo && state.lastChangeAt !== null && (state.redo || redoClosed)) break;
      continue;
    }
    seen.add(row.step);
    if (row.kind === "undo") {
      if (!state.redo && !redoClosed && row.undoneBy === null && mine(row, filter))
        state.redo = { step: row.step, at: row.at };
    } else if (row.actorKind === "sync" || !row.undoable) {
      if (!state.undo && row.kind === "do") state.keptSync.push(row.changeId);
    } else {
      // A fresh change by the user after an undo clears the redo list, as in any editor.
      if (row.kind === "do" && row.actorKind === "user") redoClosed = true;
      const live = row.undoneBy === null || plannerStepTargets(db, row.step, "done").length > 0;
      if (!state.undo && mine(row, filter) && live) state.undo = { step: row.step, at: row.at };
    }
    if (state.undo && state.lastChangeAt !== null && (state.redo || redoClosed)) break;
  }
  state.keptSync = syncSources(db, state.keptSync);
  return state;
}

function syncSources(db: DatabaseSync, changeIds: readonly string[]): string[] {
  const sources = new Set<string>();
  for (const id of changeIds.slice(0, 200)) {
    const row = db.prepare("SELECT change_json FROM planner_changes WHERE change_id = ?").get(id);
    const change = row ? changeOf(row.change_json) : null;
    if (change?.actor.kind === "sync") sources.add(change.actor.source);
  }
  return [...sources];
}

/**
 * Newer changes still in effect on the items the targets touched. An undo of a step that came after the
 * targets is no conflict (that step's effect is gone); every other live change is, synced ones included.
 */
export function plannerConflicts(db: DatabaseSync, targets: readonly PlannerChange[]): PlannerChange[] {
  if (targets.length === 0) return [];
  const ids = new Set(targets.map((change) => change.id));
  const firstSeq = Math.min(...targets.map((change) => change.seq));
  const items = [...new Set(targets.flatMap((change) => change.refs.map((ref) => ref.id)))];
  if (items.length === 0) return [];
  const conflicts: PlannerChange[] = [];
  for (let start = 0; start < items.length; start += 400) {
    const chunk = items.slice(start, start + 400);
    const rows = db
      .prepare(
        `SELECT DISTINCT c.change_json AS change_json, c.group_id AS group_id,
           (SELECT u.seq FROM planner_changes u WHERE u.change_id = c.undoes) AS undoes_seq
         FROM planner_change_refs r JOIN planner_changes c ON c.seq = r.seq
         WHERE r.item_id IN (${chunk.map(() => "?").join(", ")}) AND c.seq > ? AND c.undone_by IS NULL`,
      )
      .all(...chunk, firstSeq);
    for (const row of rows) {
      const change = changeOf(row.change_json);
      if (!change || ids.has(change.id) || conflicts.some((entry) => entry.id === change.id)) continue;
      const kind = plannerStepOf(String(row.group_id)).kind;
      if (kind === "undo" && typeof row.undoes_seq === "number" && row.undoes_seq > firstSeq) continue;
      conflicts.push(change);
    }
  }
  return conflicts.sort((left, right) => right.seq - left.seq);
}

/** The newest steps, in the order they were first done, each with its state now. */
export function plannerHistorySteps(db: DatabaseSync, limit: number): UndoStep[] {
  const latest = new Map<string, JournalRow>();
  const order: JournalRow[] = [];
  for (const row of journalRows(db)) {
    if (isBackgroundStep(row.step)) continue;
    if (!latest.has(row.step)) latest.set(row.step, row);
    if (row.kind === "do" && !order.some((entry) => entry.step === row.step)) {
      order.push(row);
      if (order.length >= limit) break;
    }
  }
  return order.flatMap((row) => {
    const changes = plannerStepChanges(db, row.step);
    if (changes.length === 0) return [];
    const newest = latest.get(row.step);
    return [plannerStepView(db, row.step, changes, newest?.kind === "undo" ? "undone" : "done")];
  });
}

/** A step as the History popover and the toasts show it. */
export function plannerStepView(
  db: DatabaseSync,
  step: string,
  changes: readonly PlannerChange[],
  state: "done" | "undone",
): UndoStep {
  const first = changes.at(-1) ?? changes[0];
  const refs = uniqueRefs(changes.flatMap((change) => change.refs));
  return {
    source: "planner",
    id: step,
    at: first?.at ?? "",
    actor: first?.actor ?? { kind: "user" },
    state,
    undoable: changes.every((change) => change.undoable),
    label: plannerStepLabel(db, changes, refs),
    refs: refs.slice(0, 20),
    ...(changes.some((change) => change.approvedBy !== undefined) ? { approved: true } : {}),
  };
}

function uniqueRefs(refs: readonly PlannerItemRef[]): PlannerItemRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.entity}:${ref.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function opVerbs(op: PlannerOp, into: Set<UndoVerb>): void {
  switch (op.kind) {
    case "batch":
      for (const inner of op.ops) opVerbs(inner, into);
      return;
    case "complete":
      into.add(op.done ? "complete" : "reopen");
      return;
    case "put":
    case "habit_log": // Fork (WP-HABITS)
      into.add("restore");
      return;
    case "habit": // Fork (WP-HABITS): a habit day ticked or unticked.
      into.add(op.done ? "complete" : "reopen");
      return;
    case "update":
      // Ticking a box in a table is an update of the status: say what the user did.
      if ("status" in op.patch && op.patch.status === "done") into.add("complete");
      else into.add("update");
      return;
    default:
      into.add(op.kind);
  }
}

const NOUNS: Record<PlannerEntity, UndoNoun> = { task: "task", event: "event", note: "note", view: "view" };

function titleOf(item: PlannerItem): string {
  return "name" in item ? item.name : item.title;
}

function inverseTitle(op: PlannerOp, id: string): string | undefined {
  if (op.kind === "batch") {
    for (const inner of op.ops) {
      const found = inverseTitle(inner, id);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (op.kind !== "put") return undefined;
  for (const item of op.items) if (item.id === id) return titleOf(item);
  return undefined;
}

function opTitle(op: PlannerOp): string | undefined {
  if (op.kind === "create") return "name" in op.item ? op.item.name : op.item.title;
  if (op.kind === "batch" && op.ops.length === 1 && op.ops[0]) return opTitle(op.ops[0]);
  return undefined;
}

/** "Completed “Buy milk”", "Moved 3 tasks", "Changed 4 items": the parts of a step's label. */
function plannerStepLabel(
  db: DatabaseSync,
  changes: readonly PlannerChange[],
  refs: readonly PlannerItemRef[],
): UndoLabel {
  const verbs = new Set<UndoVerb>();
  for (const change of changes) opVerbs(change.op, verbs);
  const [onlyVerb] = verbs;
  const verb: UndoVerb = verbs.size === 1 && onlyVerb ? onlyVerb : "change";
  const entities = new Set(refs.map((ref) => ref.entity));
  const [onlyEntity] = entities;
  const noun: UndoNoun = entities.size === 1 && onlyEntity ? NOUNS[onlyEntity] : "item";
  const label: UndoLabel = { verb, noun, count: Math.max(refs.length, 1) };
  const [only] = refs;
  if (refs.length === 1 && only) {
    const item = readPlannerItem(db, only.entity, only.id);
    const title =
      (item ? titleOf(item) : undefined) ??
      changes.map((change) => inverseTitle(change.inverse, only.id) ?? opTitle(change.op)).find(Boolean);
    if (title) label.title = title.length > 80 ? `${title.slice(0, 79)}…` : title;
  }
  return label;
}

/** Trashed tasks, events and notes, newest first: History › Trash restores them. */
export function plannerTrash(db: DatabaseSync, limit: number): PlannerTrashItem[] {
  return db
    .prepare(
      `SELECT entity, id, title, trashed_at FROM (
         SELECT 'task' AS entity, task_id AS id, title, trashed_at FROM planner_tasks WHERE trashed_at IS NOT NULL
         UNION ALL SELECT 'event', event_id, title, trashed_at FROM planner_events WHERE trashed_at IS NOT NULL
         UNION ALL SELECT 'note', note_id, title, trashed_at FROM planner_notes WHERE trashed_at IS NOT NULL
       ) ORDER BY trashed_at DESC LIMIT ?`,
    )
    .all(limit)
    .flatMap((row): PlannerTrashItem[] => {
      const entity = row.entity === "event" ? "event" : row.entity === "note" ? "note" : "task";
      return isString(row.id) && isString(row.trashed_at)
        ? [{ entity, id: row.id, title: String(row.title ?? ""), trashedAt: row.trashed_at }]
        : [];
    });
}

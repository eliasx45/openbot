/**
 * Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): one app-wide undo over the planner journal and the
 * user's own Collections edits. A step is what one ⌘Z undoes: one user action, one agent turn (all of a bot's
 * changes in one reply), or one applied approval card. Synced changes are steps too, but never undoable.
 */

import { isPlannerActor, isPlannerItemRef, type PlannerActor, type PlannerItemRef } from "./planner";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const UNDO_SOURCES = ["planner", "collections"] as const;
export type UndoSource = (typeof UNDO_SOURCES)[number];

export const UNDO_VERBS = [
  "create",
  "update",
  "complete",
  "reopen",
  "move",
  "draft",
  "trash",
  "restore",
  "delete",
  "change",
  "editCell",
  "addRow",
  "removeRows",
  "setProperty",
  "addProperty",
  "setLayout",
  "setNote",
  "setIcon",
] as const;
export type UndoVerb = (typeof UNDO_VERBS)[number];

export const UNDO_NOUNS = ["task", "event", "note", "view", "item", "row", "cell", "property", "collection"] as const;
export type UndoNoun = (typeof UNDO_NOUNS)[number];

/** What a step did, in parts the renderer words per language: "Completed “Buy milk”", "Moved 3 tasks". */
export interface UndoLabel {
  verb: UndoVerb;
  noun: UndoNoun;
  count: number;
  /** The one item's title (or the column's name), when the step touched one. */
  title?: string | undefined;
  /** Where: the collection's name. */
  place?: string | undefined;
}

export interface UndoStep {
  source: UndoSource;
  /** The step's id within its source: the planner's base change group, or the collections step id. */
  id: string;
  /** When it was done (its first change). */
  at: string;
  actor: PlannerActor;
  /** `undone`: ⌘Z took it back, and ⇧⌘Z can bring it back. */
  state: "done" | "undone";
  /** False for synced changes: they are never undone. */
  undoable: boolean;
  label: UndoLabel;
  /** Planner items it touched (the first few), for Open. */
  refs: PlannerItemRef[];
  /** The collection it touched, for Open. */
  table?: string | undefined;
  /** When the user approved it from an approval card. */
  approved?: boolean | undefined;
}

/** What ⌘Z and ⇧⌘Z would do next in one source. */
export interface UndoState {
  undo: UndoStep | null;
  /** When the undo step was last done or redone (⌘Z takes the newest across sources). */
  undoAt: string | null;
  redo: UndoStep | null;
  /** When the redo step was undone (⇧⌘Z brings back the newest undo first). */
  redoAt: string | null;
  /** The user's newest fresh change in this source: a new change clears the redo list of every source. */
  lastChangeAt: string | null;
  /** Sync sources with changes newer than the undo step: they stay (synced changes are never undone). */
  keptSync: string[];
}

export type UndoRefusal = "nothing" | "sync" | "conflict" | "forbidden" | "failed";

export type UndoOutcome =
  | { status: "undone" | "redone"; step: UndoStep; keptSync: string[] }
  | {
      status: "refused";
      reason: UndoRefusal;
      message: string;
      step?: UndoStep | undefined;
      /** For `sync`: the sources whose changes are kept; for `conflict`: who changed the items since. */
      by?: PlannerActor[] | undefined;
      keptSync: string[];
    };

export interface UndoStepInput {
  /** Omit for the next step (⌘Z / ⇧⌘Z). */
  id?: string | undefined;
}

export interface UndoHistoryQuery {
  limit?: number | undefined;
}

/** A trashed task, event or note, restorable from the History popover. */
export interface PlannerTrashItem {
  entity: "task" | "event" | "note";
  id: string;
  title: string;
  trashedAt: string;
}

export const UNDO_HISTORY_LIMIT = 100;

export function isUndoLabel(value: unknown): value is UndoLabel {
  return (
    isDynamicRecord(value) &&
    isOneOf(UNDO_VERBS, value.verb) &&
    isOneOf(UNDO_NOUNS, value.noun) &&
    isNumber(value.count) &&
    (value.title === undefined || isString(value.title)) &&
    (value.place === undefined || isString(value.place))
  );
}

export function isUndoStep(value: unknown): value is UndoStep {
  return (
    isDynamicRecord(value) &&
    isOneOf(UNDO_SOURCES, value.source) &&
    isString(value.id) &&
    isString(value.at) &&
    isPlannerActor(value.actor) &&
    isOneOf(["done", "undone"], value.state) &&
    isBoolean(value.undoable) &&
    isUndoLabel(value.label) &&
    Array.isArray(value.refs) &&
    value.refs.every(isPlannerItemRef) &&
    (value.table === undefined || isString(value.table))
  );
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

export function isUndoState(value: unknown): value is UndoState {
  return (
    isDynamicRecord(value) &&
    (value.undo === null || isUndoStep(value.undo)) &&
    (value.undoAt === null || isString(value.undoAt)) &&
    (value.redo === null || isUndoStep(value.redo)) &&
    (value.redoAt === null || isString(value.redoAt)) &&
    (value.lastChangeAt === null || isString(value.lastChangeAt)) &&
    isStringList(value.keptSync)
  );
}

export function isUndoOutcome(value: unknown): value is UndoOutcome {
  if (!isDynamicRecord(value) || !isStringList(value.keptSync)) return false;
  if (value.status === "undone" || value.status === "redone") return isUndoStep(value.step);
  return (
    value.status === "refused" &&
    isOneOf(["nothing", "sync", "conflict", "forbidden", "failed"], value.reason) &&
    isString(value.message) &&
    (value.step === undefined || isUndoStep(value.step)) &&
    (value.by === undefined || (Array.isArray(value.by) && value.by.every(isPlannerActor)))
  );
}

export function isUndoStepList(value: unknown): value is UndoStep[] {
  return Array.isArray(value) && value.every(isUndoStep);
}

export function isPlannerTrashList(value: unknown): value is PlannerTrashItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        isDynamicRecord(item) &&
        isOneOf(["task", "event", "note"], item.entity) &&
        isString(item.id) &&
        isString(item.title) &&
        isString(item.trashedAt),
    )
  );
}

export function isUndoStepInput(value: unknown): value is UndoStepInput {
  return (
    value === undefined ||
    (isDynamicRecord(value) && (value.id === undefined || (isString(value.id) && value.id.length <= 300)))
  );
}

/** Which of two sources' steps ⌘Z (newest done step) or ⇧⌘Z (newest undone, not overtaken) takes. */
export function pickUndoSource(
  states: Partial<Record<UndoSource, UndoState>>,
  direction: "undo" | "redo",
): UndoSource | null {
  let best: { source: UndoSource; at: string } | null = null;
  let lastChange = "";
  for (const source of UNDO_SOURCES) {
    const at = states[source]?.lastChangeAt;
    if (at && at > lastChange) lastChange = at;
  }
  for (const source of UNDO_SOURCES) {
    const state = states[source];
    if (!state) continue;
    if (direction === "undo") {
      const at = state.undoAt ?? state.undo?.at;
      if (state.undo && at && (!best || at > best.at)) best = { source, at };
      continue;
    }
    if (!state.redo || !state.redoAt || state.redoAt < lastChange) continue;
    if (!best || state.redoAt > best.at) best = { source, at: state.redoAt };
  }
  return best?.source ?? null;
}

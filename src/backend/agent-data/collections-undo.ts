// Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): ⌘Z for the user's own Collections edits.
//
// Collections live in the shared agent database, outside the planner journal, so each user edit through the
// Collections page keeps a snapshot of what it touched: the cell, row, property, layout or entry note before
// and after. Undo writes "before" back, redo writes "after", and either refuses when the data no longer
// matches (a bot's execute_data changed it since): a bot's own writes are never undone by the user.
// The stack lives with this app run (like a text editor's); planner changes have the persistent journal.
import { randomUUID } from "node:crypto";
import type { UndoLabel, UndoStep } from "@openbot/contracts/app-undo";
import type { CollectionCell } from "@openbot/contracts/collections";

export interface CollectionsRowSnapshot {
  key: number;
  values: CollectionCell[];
}

export interface CollectionsNoteSnapshot {
  key: number;
  body: string;
  updatedAt: string;
  updatedBy: string;
}

export type CollectionsChange =
  | { kind: "cell"; table: string; key: number; column: string; before: CollectionCell; after: CollectionCell }
  | { kind: "insert"; table: string; columns: string[]; row: CollectionsRowSnapshot }
  | {
      kind: "remove";
      table: string;
      columns: string[];
      rows: CollectionsRowSnapshot[];
      notes: CollectionsNoteSnapshot[];
    }
  | { kind: "meta"; table: string; column: string; before: string | null; after: string | null }
  | { kind: "addColumn"; table: string; column: string; meta: string }
  | { kind: "views"; table: string; before: string | null; after: string | null }
  | { kind: "icon"; table: string; before: string | null; after: string | null }
  | { kind: "note"; table: string; key: number; before: string | null; after: string | null };

export interface CollectionsUndoEntry {
  id: string;
  at: string;
  undoneAt: string | null;
  change: CollectionsChange;
}

const LIMIT = 200;
/** Saves of one entry note, or of one table's layout, this close together are one step (typing, dragging). */
const MERGE_MS = 2_000;

function collectionsChangeLabel(change: CollectionsChange): UndoLabel {
  const place = change.table;
  switch (change.kind) {
    case "cell":
      return { verb: "editCell", noun: "cell", count: 1, title: change.column, place };
    case "insert":
      return { verb: "addRow", noun: "row", count: 1, place };
    case "remove":
      return { verb: "removeRows", noun: "row", count: change.rows.length, place };
    case "meta":
      return { verb: "setProperty", noun: "property", count: 1, title: change.column, place };
    case "addColumn":
      return { verb: "addProperty", noun: "property", count: 1, title: change.column, place };
    case "views":
      return { verb: "setLayout", noun: "collection", count: 1, place };
    case "icon":
      return { verb: "setIcon", noun: "collection", count: 1, place };
    case "note":
      return { verb: "setNote", noun: "row", count: 1, place };
  }
}

function mergeable(previous: CollectionsChange, next: CollectionsChange): boolean {
  if (previous.table !== next.table) return false;
  if (previous.kind === "note" && next.kind === "note") return previous.key === next.key;
  if (previous.kind === "views" && next.kind === "views") return true;
  return false;
}

/** The user's Collections edits, newest last, with the undone ones on their own stack (cleared by a new edit). */
export class CollectionsUndoStack {
  readonly #done: CollectionsUndoEntry[] = [];
  readonly #undone: CollectionsUndoEntry[] = [];
  readonly #now: () => Date;
  #lastChangeAt: string | null = null;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  record(change: CollectionsChange): CollectionsUndoEntry {
    const at = this.#now().toISOString();
    this.#undone.length = 0;
    this.#lastChangeAt = at;
    const top = this.#done.at(-1);
    if (top && mergeable(top.change, change) && Date.parse(at) - Date.parse(top.at) < MERGE_MS) {
      const merged = { ...top, at, change: mergeChange(top.change, change) };
      this.#done[this.#done.length - 1] = merged;
      return merged;
    }
    const entry: CollectionsUndoEntry = { id: `collections:${randomUUID()}`, at, undoneAt: null, change };
    this.#done.push(entry);
    if (this.#done.length > LIMIT) this.#done.shift();
    return entry;
  }

  /** The step ⌘Z takes (the newest, or the given one if it is done). */
  undoTarget(id?: string): CollectionsUndoEntry | null {
    if (id === undefined) return this.#done.at(-1) ?? null;
    return this.#done.find((entry) => entry.id === id) ?? null;
  }

  redoTarget(id?: string): CollectionsUndoEntry | null {
    if (id === undefined) return this.#undone.at(-1) ?? null;
    return this.#undone.find((entry) => entry.id === id) ?? null;
  }

  markUndone(entry: CollectionsUndoEntry): void {
    const index = this.#done.findIndex((candidate) => candidate.id === entry.id);
    if (index >= 0) this.#done.splice(index, 1);
    this.#undone.push({ ...entry, undoneAt: this.#now().toISOString() });
  }

  markRedone(entry: CollectionsUndoEntry): void {
    const index = this.#undone.findIndex((candidate) => candidate.id === entry.id);
    if (index >= 0) this.#undone.splice(index, 1);
    this.#done.push({ ...entry, undoneAt: null, at: this.#now().toISOString() });
  }

  get lastChangeAt(): string | null {
    return this.#lastChangeAt;
  }

  /** Newest first: done steps and undone ones, as the History popover lists them. */
  steps(limit: number): UndoStep[] {
    return [...this.#done, ...this.#undone]
      .sort((left, right) => (left.at < right.at ? 1 : -1))
      .slice(0, limit)
      .map((entry) => collectionsStep(entry, this.#undone.includes(entry) ? "undone" : "done"));
  }
}

function mergeChange(previous: CollectionsChange, next: CollectionsChange): CollectionsChange {
  if (previous.kind === "note" && next.kind === "note") return { ...next, before: previous.before };
  if (previous.kind === "views" && next.kind === "views") return { ...next, before: previous.before };
  return next;
}

export function collectionsStep(entry: CollectionsUndoEntry, state: "done" | "undone"): UndoStep {
  return {
    source: "collections",
    id: entry.id,
    at: entry.at,
    actor: { kind: "user" },
    state,
    undoable: true,
    label: collectionsChangeLabel(entry.change),
    refs: [],
    table: entry.change.table,
  };
}

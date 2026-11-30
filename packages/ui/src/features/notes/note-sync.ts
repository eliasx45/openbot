/**
 * Fork (WP-NOTES): keeps a note's lines and the planner in step.
 * - A to-do, event or note line with text gets its item (`[] Buy milk` makes a real task), in one batch a short
 *   pause after typing; an indented to-do is a subtask of the to-do above (of the task itself in a task's note).
 * - Editing a bound line renames its item and re-tags it from its `#tags`.
 * - A bound line that leaves the note (deleted, merged, turned into another kind, undone) trashes its task or
 *   event; when it comes back (redo, paste) the item is restored. A note line only unlinks its note.
 * - The body is saved a short pause after typing, as one journal entry per typing session (`coalesce`).
 * Per keystroke this only looks at the changed ranges; whole-note passes run once per pause.
 */
import {
  isPlannerEvent,
  isPlannerNote,
  isPlannerTask,
  type PlannerApplyResult,
  type PlannerItem,
  type PlannerNote,
  type PlannerOp,
  type PlannerTaskPatch,
} from "@openbot/contracts/planner";
import {
  noteBodyTags,
  noteHashtags,
  noteInlineText,
  noteLineTitle,
  parseNoteMarkdown,
} from "@openbot/contracts/planner-note-markdown";
import type { Node as PMNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { AttrStep } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";
import { docToMarkdown, markdownToDoc, nodesToInline } from "./note-doc";
import type { NoteItems } from "./note-items";
import { noteSchema } from "./note-schema";
import type { NotesHost } from "./notes-host";

export const SYNC_META = "note-sync";
const ITEM_PAUSE_MS = 600;
const SAVE_PAUSE_MS = 700;
const SESSION_IDLE_MS = 30_000;

type ItemKind = "task" | "event" | "note";

function itemKind(node: PMNode): ItemKind | null {
  if (node.type === noteSchema.nodes.task) return "task";
  if (node.type === noteSchema.nodes.event) return "event";
  if (node.type === noteSchema.nodes.note_link) return "note";
  return null;
}

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface NoteSyncContext {
  host: NotesHost;
  items: NoteItems;
  view: () => EditorView | null;
  /** The note's id, or null while it does not exist yet (a day note or task note made on first edit). */
  noteId: () => string | null;
  ensureNote: () => Promise<string>;
  date?: string | undefined;
  taskId?: string | undefined;
  onSaved?: (markdown: string) => void;
  onError?: (message: string) => void;
}

export class NoteSync {
  readonly #context: NoteSyncContext;
  #itemTimer: ReturnType<typeof setTimeout> | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #touched = new Set<string>();
  #removed = new Map<string, ItemKind>();
  #added = new Set<string>();
  #trashedByUs = new Map<string, ItemKind>();
  #lastSaved: string;
  #manualTags: string[];
  #session = newId();
  #sessionAt = 0;
  #dirty = false;
  #saving: Promise<void> = Promise.resolve();
  #disposed = false;

  constructor(context: NoteSyncContext, savedMarkdown: string, tags: readonly string[]) {
    this.#context = context;
    this.#lastSaved = savedMarkdown;
    const bodyTags = new Set(noteBodyTags(parseNoteMarkdown(savedMarkdown)));
    this.#manualTags = tags.filter((tag) => !bodyTags.has(tag.toLowerCase()));
  }

  get dirty(): boolean {
    return this.#dirty || this.#itemTimer !== null;
  }

  get lastSaved(): string {
    return this.#lastSaved;
  }

  setManualTags(tags: readonly string[]): void {
    const bodyTags = new Set(noteBodyTags(parseNoteMarkdown(this.#lastSaved)));
    this.#manualTags = tags.filter((tag) => !bodyTags.has(tag.toLowerCase()));
  }

  /** Called for every transaction that changed the document. */
  changed(tr: Transaction): void {
    if (tr.getMeta(SYNC_META) === "external") return;
    const internal = tr.getMeta(SYNC_META) === "internal";
    tr.steps.forEach((step, index) => {
      const before = tr.docs[index] ?? tr.before;
      const after = tr.docs[index + 1] ?? tr.doc;
      if (step instanceof AttrStep) {
        this.#collect(after, step.pos, step.pos + 1, "new");
        return;
      }
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        this.#collect(before, oldStart, oldEnd, "old");
        this.#collect(after, newStart, newEnd, "new");
      });
    });
    this.#dirty = true;
    if (!internal || this.#removed.size > 0 || this.#added.size > 0) this.#schedule();
    this.#scheduleSave();
  }

  #collect(doc: PMNode, from: number, to: number, side: "old" | "new"): void {
    const start = Math.max(0, Math.min(from, doc.content.size));
    const end = Math.max(start, Math.min(to, doc.content.size));
    doc.nodesBetween(start, end, (node) => {
      const kind = itemKind(node);
      if (kind) {
        const id = node.attrs.live ? String(node.attrs.id) : null;
        if (side === "old") {
          if (id) this.#removed.set(id, kind);
        } else {
          if (id) this.#added.add(id);
          this.#touched.add(id ?? "");
        }
      }
      return false;
    });
  }

  #schedule(): void {
    if (this.#itemTimer) clearTimeout(this.#itemTimer);
    this.#itemTimer = setTimeout(() => void this.flushItems(), ITEM_PAUSE_MS);
  }

  #scheduleSave(): void {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => void this.save(), SAVE_PAUSE_MS);
  }

  /** Creates, renames, re-parents, trashes and restores items for the lines touched since the last pass. */
  async flushItems(): Promise<void> {
    if (this.#itemTimer) clearTimeout(this.#itemTimer);
    this.#itemTimer = null;
    const view = this.#context.view();
    if (!view || this.#disposed) return;
    const touched = this.#touched;
    const removed = this.#removed;
    const added = this.#added;
    this.#touched = new Set();
    this.#removed = new Map();
    this.#added = new Set();
    const ops: PlannerOp[] = [];
    const bind: { pos: number; id: string }[] = [];
    const present = new Set<string>();
    const { items } = this.#context;
    let noteId = this.#context.noteId();
    if (noteId === null) noteId = await this.#context.ensureNote().catch(() => null);
    if (this.#disposed) return;
    const state = view.state;
    const parents: { indent: number; id: string }[] = [];
    state.doc.forEach((node, pos) => {
      const kind = itemKind(node);
      if (kind !== "task") {
        if (node.type !== noteSchema.nodes.paragraph || node.attrs.indent === 0) parents.length = 0;
      }
      if (!kind) return;
      const live = node.attrs.live ? String(node.attrs.id) : null;
      if (live) present.add(live);
      let parentId: string | undefined;
      if (kind === "task") {
        while (parents.length > 0 && (parents.at(-1)?.indent ?? 0) >= node.attrs.indent) parents.pop();
        parentId = parents.at(-1)?.id ?? this.#context.taskId;
      }
      const title = noteLineTitle(nodesToInline(node));
      const tags = noteHashtags(noteInlineText(nodesToInline(node)));
      if (!live) {
        if (title === "" || noteId === null) return;
        const id = newId();
        bind.push({ pos, id });
        ops.push(this.#createOp(kind, id, title, tags, noteId, parentId, Boolean(node.attrs.done)));
        if (kind === "task") parents.push({ indent: node.attrs.indent, id });
        return;
      }
      if (kind === "task") parents.push({ indent: node.attrs.indent, id: live });
      if (!touched.has(live)) return;
      const item = items.peek(kind, live);
      if (!item) return;
      if (kind === "task") {
        if (!isPlannerTask(item)) return;
        const task = item;
        const patch: PlannerTaskPatch = {};
        if (title !== "" && title !== task.title) patch.title = title;
        if (tags.join(" ") !== task.tags.join(" ") && (tags.length > 0 || task.tags.length > 0)) patch.tags = tags;
        const wantParent = parentId && present.has(parentId) ? parentId : (this.#context.taskId ?? null);
        if ((task.parentId ?? null) !== wantParent && wantParent !== live) patch.parentId = wantParent;
        if (Object.keys(patch).length > 0) ops.push({ kind: "update", entity: "task", id: live, patch });
      } else if (kind === "event") {
        if (!isPlannerEvent(item)) return;
        const event = item;
        if (title !== "" && title !== event.title)
          ops.push({ kind: "update", entity: "event", id: live, patch: { title } });
      } else {
        if (!isPlannerNote(item)) return;
        const note = item;
        if (title !== "" && title !== note.title)
          ops.push({ kind: "update", entity: "note", id: live, patch: { title } });
      }
    });
    const trash: Record<"task" | "event", string[]> = { task: [], event: [] };
    for (const [id, kind] of removed) {
      if (present.has(id) || kind === "note") continue;
      if (this.#trashedByUs.has(id)) continue;
      trash[kind].push(id);
      this.#trashedByUs.set(id, kind);
    }
    const restore: Record<"task" | "event", string[]> = { task: [], event: [] };
    for (const id of added) {
      const kind = this.#trashedByUs.get(id);
      if (!kind || !present.has(id) || kind === "note") continue;
      this.#trashedByUs.delete(id);
      restore[kind].push(id);
    }
    for (const entity of ["task", "event"] as const) {
      if (trash[entity].length > 0) ops.push({ kind: "trash", entity, ids: trash[entity] });
      if (restore[entity].length > 0) ops.push({ kind: "restore", entity, ids: restore[entity] });
    }
    if (bind.length > 0) {
      const tr = view.state.tr;
      for (const { pos, id } of bind) {
        tr.setNodeAttribute(pos, "id", id);
        tr.setNodeAttribute(pos, "live", true);
      }
      view.dispatch(tr.setMeta("addToHistory", false).setMeta(SYNC_META, "internal"));
    }
    if (ops.length === 0) return;
    const op: PlannerOp = ops.length === 1 && ops[0] ? ops[0] : { kind: "batch", ops };
    try {
      const result = await this.#context.host.apply(op);
      if (result.status === "applied") for (const ref of result.refs) items.refresh(ref.entity, ref.id);
    } catch (error) {
      this.#unbind(bind.map((entry) => entry.id));
      this.#context.onError?.(error instanceof Error ? error.message : String(error));
    }
  }

  #createOp(
    kind: ItemKind,
    id: string,
    title: string,
    tags: string[],
    noteId: string,
    parentId: string | undefined,
    done: boolean,
  ): PlannerOp {
    const link = { kind: "note" as const, id: noteId };
    const day = this.#context.date ?? this.#context.host.today();
    if (kind === "task")
      return {
        kind: "create",
        entity: "task",
        item: {
          id,
          title,
          source: "note",
          links: [link],
          ...(tags.length > 0 ? { tags } : {}),
          ...(parentId ? { parentId } : {}),
          ...(done ? { status: "done" } : {}),
          ...(this.#context.date ? { due: { date: this.#context.date } } : {}),
        },
      };
    if (kind === "event")
      return {
        kind: "create",
        entity: "event",
        item: { id, title, start: `${day}T00:00`, end: `${day}T23:59`, allDay: true, source: "note", links: [link] },
      };
    return {
      kind: "create",
      entity: "note",
      item: { id, title, source: "note", links: [link], ...(this.#context.date ? { date: this.#context.date } : {}) },
    };
  }

  #unbind(ids: string[]): void {
    const view = this.#context.view();
    if (!view || ids.length === 0) return;
    const wanted = new Set(ids);
    const tr = view.state.tr;
    view.state.doc.forEach((node, pos) => {
      if (itemKind(node) && wanted.has(String(node.attrs.id))) {
        tr.setNodeAttribute(pos, "id", null);
        tr.setNodeAttribute(pos, "live", false);
      }
    });
    view.dispatch(tr.setMeta("addToHistory", false).setMeta(SYNC_META, "internal"));
  }

  /** Writes the body (and the note's tags) when it changed. One journal entry per typing session. */
  save(): Promise<void> {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    this.#saving = this.#saving.then(() => this.#save());
    return this.#saving;
  }

  async #save(): Promise<void> {
    const view = this.#context.view();
    if (!view || !this.#dirty) return;
    this.#dirty = false;
    const markdown = docToMarkdown(view.state.doc);
    if (markdown === this.#lastSaved) return;
    let noteId = this.#context.noteId();
    if (noteId === null) noteId = await this.#context.ensureNote().catch(() => null);
    if (noteId === null) {
      this.#dirty = true;
      return;
    }
    const now = Date.now();
    if (now - this.#sessionAt > SESSION_IDLE_MS) this.#session = newId();
    this.#sessionAt = now;
    const tags = [...this.#manualTags];
    for (const tag of noteBodyTags(parseNoteMarkdown(markdown))) if (!tags.includes(tag)) tags.push(tag);
    const previous = this.#lastSaved;
    this.#lastSaved = markdown;
    try {
      await this.#context.host.apply(
        { kind: "update", entity: "note", id: noteId, patch: { bodyMd: markdown, tags } },
        { groupId: `note-edit:${noteId}:${this.#session}`, coalesce: true },
      );
      this.#context.onSaved?.(markdown);
    } catch (error) {
      this.#lastSaved = previous;
      this.#dirty = true;
      this.#context.onError?.(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * WP-MAGIC: saves the body now together with other planner ops (a Magic Lines chip's task or event) as one
   * change, so one planner undo takes both back. Later typing starts a new journal entry.
   */
  async saveWith(extra: readonly PlannerOp[]): Promise<PlannerApplyResult | null> {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    await this.#saving;
    const view = this.#context.view();
    if (!view || this.#disposed) return null;
    let noteId = this.#context.noteId();
    if (noteId === null) noteId = await this.#context.ensureNote().catch(() => null);
    if (noteId === null) return null;
    const markdown = docToMarkdown(view.state.doc);
    const ops: PlannerOp[] = [...extra];
    const previous = this.#lastSaved;
    if (markdown !== previous) {
      const tags = [...this.#manualTags];
      for (const tag of noteBodyTags(parseNoteMarkdown(markdown))) if (!tags.includes(tag)) tags.push(tag);
      ops.push({ kind: "update", entity: "note", id: noteId, patch: { bodyMd: markdown, tags } });
    }
    if (ops.length === 0) return null;
    this.#dirty = false;
    this.#lastSaved = markdown;
    this.#session = newId();
    const run = this.#context.host.apply(ops.length === 1 && ops[0] ? ops[0] : { kind: "batch", ops }, {
      groupId: `note-edit:${noteId}:${newId()}`,
    });
    this.#saving = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      const result = await run;
      this.#context.onSaved?.(markdown);
      return result;
    } catch (error) {
      this.#lastSaved = previous;
      this.#dirty = true;
      this.#context.onError?.(error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /** Starts a new journal entry for the next save (after a planner undo, or when the note is left). */
  newSession(): void {
    this.#session = newId();
  }

  /** Puts a body written elsewhere (an agent, another window, a planner undo) into the editor. */
  external(note: PlannerNote): void {
    const view = this.#context.view();
    if (!view || note.bodyMd === this.#lastSaved || this.dirty) return;
    this.#lastSaved = note.bodyMd;
    this.setManualTags(note.tags);
    const doc = markdownToDoc(note.bodyMd);
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content);
    view.dispatch(tr.setMeta("addToHistory", false).setMeta(SYNC_META, "external"));
  }

  /** Lines whose item changed elsewhere follow it: a task ticked in a list, renamed on the Tasks page. */
  itemChanged(item: PlannerItem, state: EditorState): Transaction | null {
    const kind: ItemKind | null = isPlannerTask(item)
      ? "task"
      : isPlannerEvent(item)
        ? "event"
        : isPlannerNote(item)
          ? "note"
          : null;
    if (!kind) return null;
    const id = item.id;
    const title = "title" in item ? item.title : "";
    const tr = state.tr;
    state.doc.forEach((node, pos) => {
      if (itemKind(node) !== kind || !node.attrs.live || node.attrs.id !== id) return;
      if (kind === "task") {
        const done = isPlannerTask(item) && item.status === "done";
        if (Boolean(node.attrs.done) !== done) tr.setNodeAttribute(pos, "done", done);
      }
      const line = noteLineTitle(nodesToInline(node));
      const selected = state.selection.from >= pos && state.selection.from <= pos + node.nodeSize;
      if (!selected && line !== "" && title !== "" && line !== title) {
        const tags = noteHashtags(noteInlineText(nodesToInline(node)));
        const text = [title, ...tags.map((tag) => `#${tag}`)].join(" ");
        tr.replaceWith(pos + 1, pos + node.nodeSize - 1, noteSchema.text(text));
      }
    });
    if (!tr.docChanged) return null;
    return tr.setMeta("addToHistory", false).setMeta(SYNC_META, "internal");
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#itemTimer) clearTimeout(this.#itemTimer);
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
  }

  /** Finishes pending work now (leaving the note, before a planner undo). */
  async flush(): Promise<void> {
    if (this.#itemTimer) await this.flushItems();
    await this.save();
  }
}

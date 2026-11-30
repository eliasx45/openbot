/**
 * Fork (WP-NOTES): the Magic Lines hook for WP-MAGIC. A decorator is told which lines changed (after a short
 * pause, never per keystroke) and draws per-line decorations: a widget at the end of a line (an answer in the
 * right gutter, a ghost result) and/or a class on the line (struck, stale). Decorations follow edits through
 * ProseMirror's mapping, so they stay on their lines while the user types.
 *
 *   const decorator: NoteLineDecorator = {
 *     id: "magic-lines",
 *     attach(api) {
 *       return api.onLinesChanged((lines) => api.set(lines.map((line) => ({ pos: line.pos, key: line.text,
 *         widget: (host) => render(() => <Answer line={line} />, host) }))));
 *     },
 *   };
 *   <NoteEditor decorators={[decorator]} … />
 */
import type { PlannerApplyResult, PlannerOp } from "@openbot/contracts/planner";
import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

export interface NoteLine {
  /** Position of the line's block in the current document. */
  pos: number;
  type: string;
  text: string;
  /** The bound item id for task, event and note lines. */
  id: string | null;
}

export interface NoteLineDecoration {
  /** The line's block position (from `NoteLine.pos`). */
  pos: number;
  /** Identity for redraws: a widget with the same key is reused. */
  key: string;
  className?: string;
  /** Draws into `host` at the end of the line; returns its disposer. */
  widget?: (host: HTMLElement) => () => void;
}

export interface NoteLineDecoratorApi {
  /** Every line now. One pass over the note: call it when attaching, not per change. */
  lines(): NoteLine[];
  /** Lines changed since the last call, 300 ms after typing pauses. */
  onLinesChanged(listener: (lines: NoteLine[]) => void): () => void;
  /** Replaces this decorator's decorations on the given lines (others keep theirs). */
  set(decorations: NoteLineDecoration[], lines?: readonly number[]): void;
  /** Removes all of this decorator's decorations. */
  clear(): void;
  /** The editor (WP-MAGIC: a decorator that edits lines, such as Tab writing a result). */
  view(): EditorView | null;
  /** The note's id, or null while a day or task note does not exist yet. */
  noteId(): string | null;
  /**
   * Saves the note's body now together with these planner ops, as one change and one undo step (a line turned
   * into a task and the task made). The editor does not reload its own change.
   */
  commit(ops: readonly PlannerOp[]): Promise<PlannerApplyResult | null>;
}

export interface NoteLineDecorator {
  id: string;
  attach(api: NoteLineDecoratorApi): () => void;
  /** ProseMirror plugins that run before the editor's keymaps (Tab, Escape on a decorated line). */
  plugins?: readonly Plugin[] | undefined;
}

/** What the editor gives the decorators beyond the document. */
export interface NoteLineEditorHooks {
  noteId: () => string | null;
  commit: (ops: readonly PlannerOp[]) => Promise<PlannerApplyResult | null>;
}

const key = new PluginKey<DecorationSet>("note-line-decorations");

type Meta = { decorator: string; set: Decoration[]; clearAt: readonly number[] | "all" };

function isMeta(value: unknown): value is Meta {
  return typeof value === "object" && value !== null && "decorator" in value && "set" in value && "clearAt" in value;
}

function lineStart(doc: PMNode, pos: number): number {
  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  return $pos.depth === 0 ? pos : $pos.before(1);
}

function lineOf(node: PMNode, pos: number): NoteLine {
  return {
    pos,
    type: node.type.name,
    text: node.textContent,
    id: node.attrs.live && node.attrs.id ? String(node.attrs.id) : null,
  };
}

/** The plugin and the API each decorator gets. */
export function noteLineDecorationsPlugin(
  decorators: readonly NoteLineDecorator[],
  view: () => EditorView | null,
  hooks: NoteLineEditorHooks = { noteId: () => null, commit: async () => null },
) {
  const listeners = new Map<string, Set<(lines: NoteLine[]) => void>>();
  const changed = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    timer = null;
    const current = view();
    if (!current) return;
    const lines: NoteLine[] = [];
    const doc = current.state.doc;
    for (const pos of changed) {
      if (pos >= doc.content.size) continue;
      const $pos = doc.resolve(pos);
      const node = $pos.depth === 0 ? doc.nodeAt(pos) : $pos.node(1);
      const start = $pos.depth === 0 ? pos : $pos.before(1);
      if (node && !lines.some((line) => line.pos === start)) lines.push(lineOf(node, start));
    }
    changed.clear();
    for (const set of listeners.values()) for (const listener of set) listener(lines);
  };
  const note = (tr: Transaction) => {
    if (!tr.docChanged || decorators.length === 0) return;
    const mapped = [...changed].map((pos) => tr.mapping.map(pos));
    changed.clear();
    for (const pos of mapped) changed.add(pos);
    for (const map of tr.mapping.maps)
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        for (let pos = newStart; pos <= newEnd; pos = pos + Math.max(1, newEnd - newStart)) changed.add(pos);
      });
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, 300);
  };
  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        note(tr);
        let next = set.map(tr.mapping, tr.doc);
        const meta = tr.getMeta(key);
        if (isMeta(meta)) {
          // A decoration's line is where it is now (it moved with the edits since it was set), not where it began.
          const clearAt = meta.clearAt === "all" ? null : new Set(meta.clearAt);
          const stale = next
            .find(undefined, undefined, (spec) => spec.decorator === meta.decorator)
            .filter((decoration) => clearAt === null || clearAt.has(lineStart(tr.doc, decoration.from)));
          next = next.remove(stale).add(tr.doc, meta.set);
        }
        return next;
      },
    },
    props: { decorations: (state) => key.getState(state) },
  });
  const apiFor = (decorator: NoteLineDecorator): NoteLineDecoratorApi => ({
    lines: () => {
      const current = view();
      const lines: NoteLine[] = [];
      current?.state.doc.forEach((node, pos) => {
        lines.push(lineOf(node, pos));
      });
      return lines;
    },
    onLinesChanged(listener) {
      const set = listeners.get(decorator.id) ?? new Set();
      set.add(listener);
      listeners.set(decorator.id, set);
      return () => set.delete(listener);
    },
    set(decorations, lines) {
      const current = view();
      if (!current) return;
      const doc = current.state.doc;
      const built: Decoration[] = [];
      for (const entry of decorations) {
        const node = doc.nodeAt(entry.pos);
        if (!node) continue;
        const spec = { decorator: decorator.id, line: entry.pos, key: `${decorator.id}:${entry.key}` };
        if (entry.className)
          built.push(Decoration.node(entry.pos, entry.pos + node.nodeSize, { class: entry.className }, spec));
        const draw = entry.widget;
        if (draw) {
          const end = node.isTextblock ? entry.pos + node.nodeSize - 1 : entry.pos + node.nodeSize;
          let dispose: (() => void) | null = null;
          built.push(
            Decoration.widget(
              end,
              () => {
                const host = document.createElement("span");
                host.className = "nb-line-widget";
                host.contentEditable = "false";
                dispose = draw(host);
                return host;
              },
              { ...spec, side: 1, ignoreSelection: true, destroy: () => dispose?.() },
            ),
          );
        }
      }
      const clearAt = lines ?? decorations.map((entry) => entry.pos);
      current.dispatch(current.state.tr.setMeta(key, { decorator: decorator.id, set: built, clearAt } satisfies Meta));
    },
    clear() {
      const current = view();
      current?.dispatch(
        current.state.tr.setMeta(key, { decorator: decorator.id, set: [], clearAt: "all" } satisfies Meta),
      );
    },
    view,
    noteId: hooks.noteId,
    commit: hooks.commit,
  });
  return {
    plugin,
    /** The decorators' own plugins: placed before the editor's keymaps. */
    plugins: decorators.flatMap((decorator) => decorator.plugins ?? []),
    attach: () => {
      const stops = decorators.map((decorator) => decorator.attach(apiFor(decorator)));
      return () => {
        for (const stop of stops) stop();
        if (timer) clearTimeout(timer);
      };
    },
  };
}

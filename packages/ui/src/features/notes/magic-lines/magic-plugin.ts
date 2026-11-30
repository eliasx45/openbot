/**
 * Fork (WP-MAGIC, "Magic Lines ✦"): the answer gutter as ProseMirror decorations.
 *
 * Every answerable line has one widget at its end carrying its record (a stable id, the calculator's result,
 * the last AI or user answer and the text it was for); it is empty while nothing shows. Per keystroke only the touched lines are rebuilt, inside the same transaction (no second
 * dispatch), so a calculator result, a struck-through stale answer and the `=` ghost change with the keystroke.
 * AI answers arrive as a transaction meta, by line id; the anchors follow every edit through the mapping.
 * A widget that ends a line makes ProseMirror add an `img.ProseMirror-separator` after it (styled inline in
 * magic-lines.css).
 */
import type { MagicCalcContext, MagicCalcOutcome, MagicCalcResult } from "@openbot/contracts/planner-magic-calc";
import { magicCalculate, magicGhostInsert } from "@openbot/contracts/planner-magic-calc";
import { type MagicAnswer, magicCounts, magicLineRole, magicSectionName } from "@openbot/contracts/planner-magic-lines";
import type { Node as PMNode } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Selection, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

export interface MagicAiState {
  answer: MagicAnswer | null;
  /** The line text the answer is for: a different text makes it stale (struck through). */
  text: string;
  hash: string;
}

export interface MagicRec {
  id: string;
  role: "text" | "heading";
  text: string;
  calc: MagicCalcOutcome;
  /** The last good calculator result, kept (struck) while the expression is unfinished (`12*`). */
  lastCalc: MagicCalcResult | null;
  ai: MagicAiState | null;
  pending: boolean;
  /** Esc on a suggestion, chip or ghost: hidden until the line changes. */
  dismissed: boolean;
  /** The caret sits at the end of a line that ends with `=`: the result shows after it. */
  ghost: boolean;
}

export type MagicDisplay =
  | { type: "none" }
  | { type: "heading" }
  | { type: "ghost"; text: string }
  | { type: "calc"; text: string; stale: boolean }
  | { type: "answer"; answer: MagicAnswer; stale: boolean }
  | { type: "pending" };

/** What the gutter shows for a line. Pure: the same record always shows the same thing. */
export function magicDisplay(rec: MagicRec): MagicDisplay {
  if (rec.role === "heading") return { type: "heading" };
  const calc = rec.calc;
  if (calc?.kind === "ghost")
    return rec.ghost && !rec.dismissed ? { type: "ghost", text: calc.text } : { type: "none" };
  if (calc?.kind === "done") return { type: "none" };
  if (calc?.kind === "result") return { type: "calc", text: `= ${calc.estimate ? "~" : ""}${calc.text}`, stale: false };
  if (calc?.kind === "partial" && rec.lastCalc)
    return { type: "calc", text: `= ${rec.lastCalc.estimate ? "~" : ""}${rec.lastCalc.text}`, stale: true };
  const answer = rec.ai?.answer;
  if (answer && !(rec.dismissed && answer.kind !== "value")) {
    const stale = answer.source !== "user" && rec.ai?.text !== rec.text;
    return { type: "answer", answer, stale };
  }
  if (rec.pending && !rec.ai) return { type: "pending" };
  return { type: "none" };
}

/** The value a line adds to the totals (a stale value still counts until its new answer swaps in). */
export function magicRecValue(rec: MagicRec): { value: number; unit?: string | undefined } | null {
  if (rec.role !== "text") return null;
  const calc = rec.calc?.kind === "result" ? rec.calc : rec.calc?.kind === "partial" ? rec.lastCalc : null;
  // Arithmetic adds up (Woday's `Σ`); a conversion or a date is a lookup, not an entry of the log.
  if (calc) return calc.value === undefined || calc.unit ? null : { value: calc.value };
  if (rec.calc) return null;
  const answer = rec.ai?.answer;
  return magicCounts(answer) ? { value: answer.value, unit: answer.unit } : null;
}

function valueKey(rec: MagicRec | null): string {
  const value = rec ? magicRecValue(rec) : null;
  return value ? `${value.value}|${value.unit ?? ""}` : "";
}

export type MagicMeta =
  | { type: "answers"; entries: { id: string; ai: MagicAiState | null }[] }
  | { type: "pending"; ids: string[]; on: boolean }
  | { type: "dismiss"; id: string }
  /** The setup changed: AI answers are for the old instructions. */
  | { type: "clear-ai" }
  /** Rates or the day changed: the calculator runs again on every line. */
  | { type: "recalc" };

export interface MagicPluginState {
  set: DecorationSet;
  /** Bumps when a counted value may have changed (the totals are computed again, in the same frame). */
  valuesRev: number;
  /** Bumps on any change of what the gutter shows (for tests and the story). */
  rev: number;
}

export interface MagicPluginOptions {
  ctx: () => MagicCalcContext;
  /** Draws a line's widget into `host`; returns its disposer. */
  render: (rec: MagicRec, display: MagicDisplay, host: HTMLElement) => () => void;
  newId: () => string;
  onTab?: ((rec: MagicRec, view: EditorView) => boolean) | undefined;
  onToggle?: ((view: EditorView) => void) | undefined;
  /** After a transaction that may have changed the totals. */
  onValues?: ((state: EditorState) => void) | undefined;
}

export const magicKey = new PluginKey<MagicPluginState>("magic-lines");

/** Every record this plugin made (so a decoration's spec can be read back without a cast). */
const RECS = new WeakSet<object>();

function isRec(value: unknown): value is MagicRec {
  return typeof value === "object" && value !== null && RECS.has(value);
}

function made(rec: MagicRec): MagicRec {
  RECS.add(rec);
  return rec;
}

/** The record a line's widget carries (every answerable line has exactly one widget, visible or not). */
function specRec(spec: unknown): MagicRec | null {
  if (typeof spec !== "object" || spec === null || !("magicRec" in spec)) return null;
  return isRec(spec.magicRec) ? spec.magicRec : null;
}

function hasRec(spec: unknown): boolean {
  return specRec(spec) !== null;
}

function isMeta(value: unknown): value is MagicMeta {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

function blockAt(doc: PMNode, pos: number): number | null {
  const at = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(at);
  if ($pos.depth >= 1) return $pos.before(1);
  if ($pos.nodeAfter) return at;
  if ($pos.nodeBefore) return at - $pos.nodeBefore.nodeSize;
  return null;
}

/** The top-level blocks a transaction touched, in the new document. */
export function touchedBlocks(tr: Transaction): number[] {
  const doc = tr.doc;
  const found = new Set<number>();
  const add = (pos: number) => {
    const block = blockAt(doc, pos);
    if (block !== null) found.add(block);
  };
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = rest.map(newStart, -1);
      const to = rest.map(newEnd, 1);
      add(from);
      add(to);
      if (to > from)
        doc.nodesBetween(Math.max(0, from), Math.min(to, doc.content.size), (_node, pos) => {
          found.add(pos);
          return false;
        });
    });
  });
  // An attribute step (a line turned into a task) has no ranges: its node changed in place.
  for (const step of tr.steps) {
    if ("pos" in step && typeof step.pos === "number") add(tr.mapping.map(step.pos));
  }
  return [...found];
}

function textEnd(node: PMNode, pos: number): number {
  return node.isTextblock ? pos + node.nodeSize - 1 : pos + node.nodeSize;
}

function caretAtEnd(selection: Selection, node: PMNode, pos: number): boolean {
  return selection.empty && selection.head === textEnd(node, pos);
}

/** The line's answerable record now, or null (labels, empty lines, code, media). */
function recFor(
  node: PMNode,
  pos: number,
  previous: MagicRec | null,
  selection: Selection,
  options: MagicPluginOptions,
): MagicRec | null {
  const text = node.textContent;
  const role = magicLineRole(node.type.name, text);
  if (role === "heading")
    return made({
      id: previous?.id ?? options.newId(),
      role: "heading",
      text,
      calc: null,
      lastCalc: null,
      ai: null,
      pending: false,
      dismissed: false,
      ghost: false,
    });
  if (role !== "text") return null;
  const same = previous?.role === "text" && previous.text === text;
  const calc = same && previous ? previous.calc : magicCalculate(text, options.ctx());
  const lastCalc = calc?.kind === "result" ? calc : calc?.kind === "partial" ? (previous?.lastCalc ?? null) : null;
  return made({
    id: previous?.id ?? options.newId(),
    role: "text",
    text,
    calc,
    lastCalc,
    ai: previous?.ai ?? null,
    pending: previous?.pending ?? false,
    dismissed: same ? (previous?.dismissed ?? false) : false,
    ghost: calc?.kind === "ghost" && caretAtEnd(selection, node, pos),
  });
}

function signature(rec: MagicRec, display: MagicDisplay): string {
  switch (display.type) {
    case "none":
      return "none";
    case "heading":
      return "heading";
    case "pending":
      return "pending";
    case "ghost":
      return `ghost:${display.text}`;
    case "calc":
      return `calc:${display.stale}:${display.text}`;
    case "answer":
      return `answer:${display.stale}:${rec.dismissed}:${JSON.stringify(display.answer)}`;
  }
}

/**
 * A line's one widget, at its text end. It carries the line's record (so an answer finds its line by id) and is
 * empty while nothing shows. Widgets live inside their line's block, so ProseMirror maps only the edited line's
 * decorations per keystroke (top-level node decorations would be remapped for every line of the note).
 */
function decorationsFor(node: PMNode, pos: number, rec: MagicRec, options: MagicPluginOptions): Decoration[] {
  const display = magicDisplay(rec);
  let dispose: (() => void) | null = null;
  const widget = Decoration.widget(
    textEnd(node, pos),
    () => {
      const host = document.createElement("span");
      host.className =
        display.type === "none"
          ? "ml-widget ml-widget-none"
          : display.type === "ghost"
            ? "ml-widget ml-widget-ghost"
            : "ml-widget";
      host.contentEditable = "false";
      host.dataset.line = rec.id;
      host.dataset.kind = display.type === "answer" ? display.answer.kind : display.type;
      if (display.type !== "none") dispose = options.render(rec, display, host);
      return host;
    },
    {
      key: `ml:${rec.id}:${signature(rec, display)}`,
      side: 1,
      ignoreSelection: true,
      marks: [],
      destroy: () => dispose?.(),
      magicRec: rec,
    },
  );
  return [widget];
}

interface Rebuild {
  set: DecorationSet;
  valuesChanged: boolean;
  changed: boolean;
}

/** Rebuilds the given blocks; `update` changes a block's record first (an answer arrived). */
function rebuild(
  set: DecorationSet,
  doc: PMNode,
  blocks: Iterable<number>,
  selection: Selection,
  options: MagicPluginOptions,
  update?: (rec: MagicRec) => MagicRec,
): Rebuild {
  let next = set;
  let valuesChanged = false;
  let changed = false;
  const remove: Decoration[] = [];
  const add: Decoration[] = [];
  for (const pos of blocks) {
    const node = doc.nodeAt(pos);
    if (!node) continue;
    const end = pos + node.nodeSize;
    const inside = next.find(pos, end).filter((decoration) => decoration.from >= pos && decoration.from < end);
    let previous: MagicRec | null = null;
    for (const decoration of inside) {
      previous ??= specRec(decoration.spec);
      remove.push(decoration);
    }
    let rec = recFor(node, pos, previous, selection, options);
    if (rec && update) rec = made(update(rec));
    if (valueKey(previous) !== valueKey(rec)) valuesChanged = true;
    if (rec) add.push(...decorationsFor(node, pos, rec, options));
    changed = true;
  }
  if (remove.length > 0) next = next.remove(remove);
  if (add.length > 0) next = next.add(doc, add);
  return { set: next, valuesChanged, changed };
}

/** Every line record with its line position, top to bottom. */
export function magicRecs(state: EditorState): { pos: number; rec: MagicRec }[] {
  const plugin = magicKey.getState(state);
  if (!plugin) return [];
  return plugin.set
    .find(0, state.doc.content.size, hasRec)
    .flatMap((decoration) => {
      const rec = specRec(decoration.spec);
      const pos = blockAt(state.doc, decoration.from);
      return rec && pos !== null ? [{ pos, rec }] : [];
    })
    .sort((a, b) => a.pos - b.pos);
}

function recInBlock(set: DecorationSet, doc: PMNode, block: number): MagicRec | null {
  const node = doc.nodeAt(block);
  if (!node) return null;
  const end = block + node.nodeSize;
  for (const decoration of set.find(block, end, hasRec))
    if (decoration.from > block && decoration.from < end) return specRec(decoration.spec);
  return null;
}

/** The record of the line at `pos` (a line's start, or any position inside it). */
export function magicRecAt(state: EditorState, pos: number): { pos: number; rec: MagicRec } | null {
  const plugin = magicKey.getState(state);
  const block = blockAt(state.doc, pos);
  if (!plugin || block === null) return null;
  const rec = recInBlock(plugin.set, state.doc, block);
  return rec ? { pos: block, rec } : null;
}

export function magicRecById(state: EditorState, id: string): { pos: number; rec: MagicRec } | null {
  const plugin = magicKey.getState(state);
  if (!plugin) return null;
  const found = plugin.set.find(undefined, undefined, (spec) => specRec(spec)?.id === id)[0];
  const rec = found ? specRec(found.spec) : null;
  const pos = found ? blockAt(state.doc, found.from) : null;
  return rec && pos !== null ? { pos, rec } : null;
}

/** The label or heading a line belongs to (Woday: a label runs to the next blank line, a heading to the next). */
export function magicSectionAt(doc: PMNode, pos: number): string {
  const index = doc.resolve(Math.min(pos, doc.content.size)).index(0);
  let blank = false;
  for (let at = index - 1, seen = 0; at >= 0 && seen < 500; at--, seen++) {
    const node = doc.child(at);
    const role = magicLineRole(node.type.name, node.textContent);
    if (role === "heading") return magicSectionName(node.textContent);
    if (role === "label" && !blank) return magicSectionName(node.textContent);
    if (role === "empty") blank = true;
  }
  return "";
}

function initialSet(state: EditorState, options: MagicPluginOptions): DecorationSet {
  const decorations: Decoration[] = [];
  state.doc.forEach((node, pos) => {
    const rec = recFor(node, pos, null, state.selection, options);
    if (rec) decorations.push(...decorationsFor(node, pos, rec, options));
  });
  return DecorationSet.create(state.doc, decorations);
}

export function magicLinesPlugin(options: MagicPluginOptions): Plugin<MagicPluginState> {
  return new Plugin<MagicPluginState>({
    key: magicKey,
    state: {
      init: (_config, state) => ({ set: initialSet(state, options), valuesRev: 0, rev: 0 }),
      apply(tr, value, oldState, newState) {
        const raw = tr.getMeta(magicKey);
        const meta = isMeta(raw) ? raw : undefined;
        if (!tr.docChanged && !meta && !tr.selectionSet) return value;
        let set = tr.docChanged ? value.set.map(tr.mapping, tr.doc) : value.set;
        let valuesChanged = false;
        let changed = tr.docChanged;
        const blocks = new Set<number>(tr.docChanged ? touchedBlocks(tr) : []);
        if (tr.docChanged && tr.doc.childCount !== tr.before.childCount) valuesChanged = true;
        // The ghost follows the caret: the line it leaves and the line it enters.
        if (tr.selectionSet || tr.docChanged) {
          for (const selection of [oldState.selection, newState.selection]) {
            const head =
              tr.docChanged && selection === oldState.selection ? tr.mapping.map(selection.head) : selection.head;
            const found = blockAt(tr.doc, head);
            if (found === null) continue;
            const node = tr.doc.nodeAt(found);
            if (!node) continue;
            const rec = recInBlock(set, tr.doc, found);
            if (rec?.calc?.kind === "ghost" && rec.ghost !== caretAtEnd(newState.selection, node, found))
              blocks.add(found);
          }
        }
        if (blocks.size > 0) {
          const result = rebuild(set, tr.doc, blocks, newState.selection, options);
          set = result.set;
          valuesChanged ||= result.valuesChanged;
          changed ||= result.changed;
        }
        if (meta) {
          const updates = new Map<string, (rec: MagicRec) => MagicRec>();
          if (meta.type === "answers")
            for (const entry of meta.entries)
              updates.set(entry.id, (rec) => ({ ...rec, ai: entry.ai, pending: false, dismissed: false }));
          else if (meta.type === "pending")
            for (const id of meta.ids) updates.set(id, (rec) => ({ ...rec, pending: meta.on }));
          else if (meta.type === "dismiss") updates.set(meta.id, (rec) => ({ ...rec, dismissed: true }));
          const targets = new Set<number>();
          let transform: ((rec: MagicRec) => MagicRec) | undefined;
          if (meta.type === "clear-ai" || meta.type === "recalc") {
            for (const decoration of set.find(undefined, undefined, hasRec)) {
              const block = blockAt(tr.doc, decoration.from);
              if (block !== null) targets.add(block);
            }
            transform =
              meta.type === "clear-ai"
                ? (rec) => ({ ...rec, ai: rec.ai?.answer?.source === "user" ? rec.ai : null, pending: false })
                : (rec) => ({ ...rec, calc: magicCalculate(rec.text, options.ctx()) });
          } else {
            for (const decoration of set.find(undefined, undefined, (spec) => updates.has(specRec(spec)?.id ?? ""))) {
              const block = blockAt(tr.doc, decoration.from);
              if (block !== null) targets.add(block);
            }
          }
          if (targets.size > 0) {
            const byId = (rec: MagicRec) => (transform ? transform(rec) : (updates.get(rec.id)?.(rec) ?? rec));
            const result = rebuild(set, tr.doc, targets, newState.selection, options, byId);
            set = result.set;
            valuesChanged ||= result.valuesChanged;
            changed ||= result.changed;
          }
        }
        if (!changed && set === value.set) return value;
        return {
          set,
          valuesRev: value.valuesRev + (valuesChanged ? 1 : 0),
          rev: value.rev + 1,
        };
      },
    },
    props: {
      decorations: (state) => magicKey.getState(state)?.set,
      handleKeyDown(view, event) {
        if (event.isComposing) return false;
        // ⌥⌘K (Woday): on macOS Option changes `key` ("˚"), so the physical key is checked.
        if (event.code === "KeyK" && event.altKey && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
          options.onToggle?.(view);
          return true;
        }
        if (event.key !== "Tab" && event.key !== "Escape") return false;
        if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
        const selection = view.state.selection;
        if (!selection.empty) return false;
        const found = magicRecAt(view.state, selection.head);
        if (!found) return false;
        const { rec } = found;
        if (event.key === "Tab") {
          if (rec.ghost && rec.calc?.kind === "ghost" && !rec.dismissed) {
            const node = view.state.doc.nodeAt(found.pos);
            if (!node) return false;
            const insert = magicGhostInsert(rec.text, rec.calc);
            view.dispatch(view.state.tr.insertText(insert, textEnd(node, found.pos)).scrollIntoView());
            return true;
          }
          return options.onTab?.(rec, view) ?? false;
        }
        // Esc hides the ghost, a suggestion, a note, a fix or a chip on this line until the line changes.
        const display = magicDisplay(rec);
        const hideable = display.type === "ghost" || (display.type === "answer" && display.answer.kind !== "value");
        if (!hideable || rec.dismissed) return false;
        view.dispatch(view.state.tr.setMeta(magicKey, { type: "dismiss", id: rec.id } satisfies MagicMeta));
        return true;
      },
    },
    view: () => {
      let seen = -1;
      return {
        update(view) {
          const state = magicKey.getState(view.state);
          if (!state || state.valuesRev === seen) return;
          seen = state.valuesRev;
          options.onValues?.(view.state);
        },
      };
    },
  });
}

/** Dispatches a Magic Lines meta on the view. */
export function dispatchMagic(view: EditorView, meta: MagicMeta): void {
  view.dispatch(view.state.tr.setMeta(magicKey, meta).setMeta("addToHistory", false));
}

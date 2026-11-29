/**
 * Fork (WP-NOTES): block commands, Markdown shortcuts and keys of the note editor (Woday's
 * "Block editor keyboard shortcuts"): Return splits into the same kind of line and ends an empty list,
 * Backspace at the start steps a line back to text, Tab and ⇧Tab indent, `# `, `- `, `1. `, `[] `, `> `,
 * ``` and `---` convert the line.
 */
import { chainCommands, deleteSelection, joinBackward, selectNodeBackward, toggleMark } from "prosemirror-commands";
import { InputRule, inputRules, undoInputRule } from "prosemirror-inputrules";
import type { Attrs, MarkType, NodeType, Node as PMNode } from "prosemirror-model";
import { type Command, type EditorState, NodeSelection, Selection, TextSelection } from "prosemirror-state";
import { INDENTABLE, LIST_LIKE, noteSchema, type TextBlockName } from "./note-schema";

const s = noteSchema;
const VIDEO_URL = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?\S+|youtu\.be\/\S+|vimeo\.com\/\d+\S*)$/iu;
const ANY_URL = /^https?:\/\/\S+$/iu;

/** The top-level block around the selection head: its node, start position and index. */
export function currentBlock(state: EditorState): { node: PMNode; pos: number; index: number } | null {
  const { $head } = state.selection;
  if (state.selection instanceof NodeSelection && state.selection.$from.depth === 0) {
    const pos = state.selection.from;
    return { node: state.selection.node, pos, index: state.doc.resolve(pos).index(0) };
  }
  if ($head.depth < 1) return null;
  return { node: $head.node(1), pos: $head.before(1), index: $head.index(0) };
}

function freshAttrs(type: NodeType, from: PMNode | null, extra: Attrs = {}): Attrs {
  if (!type.spec.attrs || !("indent" in type.spec.attrs)) return extra;
  return { indent: from && INDENTABLE.has(from.type.name) ? from.attrs.indent : 0, ...extra };
}

/** Turns the block at `pos` into another text block, keeping its text. A task, event or note gets a new id. */
export function turnInto(pos: number, name: TextBlockName, extra: Attrs = {}): Command {
  return (state, dispatch) => {
    const node = state.doc.nodeAt(pos);
    if (!node?.isTextblock) return false;
    const type = s.nodes[name];
    if (node.type === type && (name !== "heading" || node.attrs.level === (extra.level ?? 1))) return true;
    const attrs = freshAttrs(type, node, type === s.nodes.heading ? { level: extra.level ?? 1 } : extra);
    if (dispatch) dispatch(state.tr.setBlockType(pos + 1, pos + 1, type, attrs).scrollIntoView());
    return true;
  };
}

/** Inserts an atom block (divider, image, table, view …) below the block at the selection, or in place of an empty paragraph. */
export function insertBlockBelow(node: PMNode, select = true): Command {
  return (state, dispatch) => {
    const block = currentBlock(state);
    if (!dispatch) return true;
    const tr = state.tr;
    let at: number;
    if (block && block.node.type === s.nodes.paragraph && block.node.content.size === 0) {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, node);
      at = block.pos;
    } else {
      at = block ? block.pos + block.node.nodeSize : state.doc.content.size;
      tr.insert(at, node);
    }
    const after = at + node.nodeSize;
    if (after >= tr.doc.content.size || !tr.doc.nodeAt(after)?.isTextblock)
      tr.insert(after, s.nodes.paragraph.create());
    if (select) {
      if (node.isAtom) tr.setSelection(NodeSelection.create(tr.doc, at));
      else tr.setSelection(TextSelection.create(tr.doc, at + 1));
    } else tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

function shiftIndent(delta: number): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    const tr = state.tr;
    let changed = false;
    let previousIndent = -1;
    state.doc.forEach((node, pos, index) => {
      const inside = pos + node.nodeSize > from && pos <= to;
      if (!inside) {
        if (pos < from) previousIndent = INDENTABLE.has(node.type.name) ? node.attrs.indent : 0;
        return;
      }
      if (!INDENTABLE.has(node.type.name)) return;
      const limit = index === 0 ? 0 : Math.min(6, previousIndent + 1);
      const indent = Math.max(0, Math.min(limit, node.attrs.indent + delta));
      if (indent !== node.attrs.indent) {
        tr.setNodeAttribute(pos, "indent", indent);
        changed = true;
      }
      previousIndent = indent;
    });
    if (changed && dispatch) dispatch(tr);
    return changed || delta > 0;
  };
}

const indentBlock = shiftIndent(1);
const outdentBlock = shiftIndent(-1);

function splitInto(type: NodeType, attrs: Attrs): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection;
    if ($from.depth !== 1 || !$from.sameParent($to)) return false;
    if (dispatch) {
      const tr = state.tr.deleteSelection();
      const pos = tr.selection.from;
      tr.split(pos, 1, [{ type, attrs }]);
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** Return: a list line continues the list; an empty list line ends it; a line holding only a link becomes a card. */
const enter: Command = (state, dispatch) => {
  const block = currentBlock(state);
  if (!block || !(state.selection instanceof TextSelection)) return false;
  const { node, pos } = block;
  const name = node.type.name;
  if (name === "code_block") return false;
  const text = node.textContent;
  if (name === "paragraph" && state.selection.empty && ANY_URL.test(text.trim()) && node.childCount === 1) {
    const url = text.trim();
    const card = VIDEO_URL.test(url) ? s.nodes.video.create({ src: url }) : s.nodes.bookmark.create({ url });
    if (dispatch) {
      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, [card, s.nodes.paragraph.create()]);
      tr.setSelection(TextSelection.create(tr.doc, pos + card.nodeSize + 1));
      dispatch(tr.scrollIntoView());
    }
    return true;
  }
  if (LIST_LIKE.has(name) && node.content.size === 0) {
    if (node.attrs.indent > 0) return outdentBlock(state, dispatch);
    return turnInto(pos, "paragraph")(state, dispatch);
  }
  if (name === "bullet" || name === "ordered")
    return splitInto(node.type, { indent: node.attrs.indent })(state, dispatch);
  if (name === "task") return splitInto(node.type, { indent: node.attrs.indent, done: false })(state, dispatch);
  return splitInto(s.nodes.paragraph, { indent: INDENTABLE.has(name) ? node.attrs.indent : 0 })(state, dispatch);
};

/** Backspace at the start of a line: a list, task, heading or quote line goes back to text; an indented line outdents. */
const backspaceAtStart: Command = (state, dispatch) => {
  const $cursor = state.selection instanceof TextSelection ? state.selection.$cursor : null;
  if (!$cursor || $cursor.parentOffset > 0 || $cursor.depth !== 1) return false;
  const node = $cursor.parent;
  if (node.type === s.nodes.paragraph) {
    if (node.attrs.indent > 0) return outdentBlock(state, dispatch);
    return false;
  }
  if (node.type === s.nodes.code_block && node.content.size > 0) return false;
  return turnInto($cursor.before(1), "paragraph")(state, dispatch);
};

const codeTab: Command = (state, dispatch) => {
  const block = currentBlock(state);
  if (block?.node.type !== s.nodes.code_block) return false;
  if (dispatch) dispatch(state.tr.insertText("  "));
  return true;
};

/** Leaves a code block with ↓ at its end, as Woday's "↑ ↓ at block edges". */
const exitCodeDown: Command = (state, dispatch) => {
  const block = currentBlock(state);
  if (block?.node.type !== s.nodes.code_block) return false;
  const { $head } = state.selection;
  if ($head.parentOffset < block.node.content.size) return false;
  const after = block.pos + block.node.nodeSize;
  if (after < state.doc.content.size) return false;
  if (dispatch) {
    const tr = state.tr.insert(after, s.nodes.paragraph.create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)));
  }
  return true;
};

function markCommand(type: MarkType): Command {
  return toggleMark(type);
}

export function noteKeymap(): Record<string, Command> {
  return {
    Enter: enter,
    "Shift-Enter": (state, dispatch) => {
      if (dispatch) dispatch(state.tr.replaceSelectionWith(s.nodes.hard_break.create()).scrollIntoView());
      return true;
    },
    Backspace: chainCommands(undoInputRule, deleteSelection, backspaceAtStart, joinBackward, selectNodeBackward),
    Tab: chainCommands(codeTab, indentBlock),
    "Shift-Tab": outdentBlock,
    ArrowDown: exitCodeDown,
    "Mod-b": markCommand(s.marks.bold),
    "Mod-i": markCommand(s.marks.italic),
    "Mod-u": markCommand(s.marks.underline),
    "Shift-Mod-x": markCommand(s.marks.strike),
    "Mod-e": markCommand(s.marks.code),
    "Mod-a": (state, dispatch) => {
      // ⌘A selects the line's text first, then every block (Woday).
      const block = currentBlock(state);
      if (!block?.node.isTextblock) return false;
      const from = block.pos + 1;
      const to = block.pos + block.node.nodeSize - 1;
      if (state.selection.from === from && state.selection.to === to) return false;
      if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
      return true;
    },
  };
}

function blockRule(pattern: RegExp, name: TextBlockName, attrs: (match: RegExpMatchArray) => Attrs = () => ({})) {
  return new InputRule(pattern, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    const node = $start.parent;
    if ($start.depth !== 1) return null;
    const allowed = node.type === s.nodes.paragraph || (name === "task" && node.type === s.nodes.bullet);
    if (!allowed) return null;
    const pos = $start.before(1);
    const type = s.nodes[name];
    const tr = state.tr.delete(start, end);
    tr.setBlockType(pos + 1, pos + 1, type, freshAttrs(type, node, attrs(match)));
    return tr;
  });
}

function markRule(pattern: RegExp, type: MarkType) {
  return new InputRule(pattern, (state, match, start, end) => {
    const inner = match[2] ?? "";
    if (inner.trim() === "") return null;
    const lead = match[1] ?? "";
    const tr = state.tr.replaceWith(start + lead.length, end, s.text(inner, [type.create()]));
    tr.removeStoredMark(type);
    return tr;
  });
}

/** Markdown shortcuts at the start of an empty-prefix line, plus inline `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`. */
export function noteInputRules() {
  return inputRules({
    rules: [
      blockRule(/^(#{1,3})\s$/u, "heading", (match) => ({ level: match[1]?.length ?? 1 })),
      blockRule(/^\[\s?\]\s$/u, "task"),
      blockRule(/^-\s?\[\s?\]\s$/u, "task"),
      blockRule(/^[-*+]\s$/u, "bullet"),
      blockRule(/^\d+[.)]\s$/u, "ordered"),
      blockRule(/^>\s$/u, "quote"),
      blockRule(/^```$/u, "code_block"),
      new InputRule(/^---$/u, (state, _match, start) => {
        const $start = state.doc.resolve(start);
        if ($start.depth !== 1 || $start.parent.type !== s.nodes.paragraph) return null;
        const pos = $start.before(1);
        const tr = state.tr.replaceWith(pos, pos + $start.parent.nodeSize, [
          s.nodes.divider.create(),
          s.nodes.paragraph.create(),
        ]);
        return tr.setSelection(Selection.near(tr.doc.resolve(pos + 2)));
      }),
      markRule(/(^|[^*])\*\*([^*]+)\*\*$/u, s.marks.bold),
      markRule(/(^|[^*])\*([^*\s][^*]*)\*$/u, s.marks.italic),
      markRule(/(^|[^`])`([^`]+)`$/u, s.marks.code),
      markRule(/(^|[^~])~~([^~]+)~~$/u, s.marks.strike),
    ],
  });
}

/**
 * Fork (WP-NOTES): the note editor's ProseMirror schema. The document is a flat list of blocks (Woday-style:
 * one block per line, nesting by an `indent` attribute), so moving, converting and serialising a block never
 * touches its neighbours. Task, event and note lines keep their item id in `id`; `live` says the item exists.
 */
import { type DOMOutputSpec, type Node as PMNode, Schema } from "prosemirror-model";

const indentAttr = { indent: { default: 0 } };
const itemAttrs = { id: { default: null }, live: { default: false } };

function block(tag: string, className: string, node: PMNode): DOMOutputSpec {
  return [tag, { class: className, "data-indent": String(node.attrs.indent ?? 0) }, 0];
}

/** Atom blocks draw through their Solid node views; this plain DOM is for the clipboard and views without one. */
function atomBlock(kind: string, attrs: Record<string, { default: unknown }>) {
  return {
    group: "block",
    atom: true,
    attrs,
    toDOM: (): DOMOutputSpec => ["div", { class: "nb nb-atom", "data-type": kind, "data-indent": "0" }],
  };
}

export const noteSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: indentAttr,
      parseDOM: [{ tag: "p" }],
      toDOM: (node) => block("p", "nb nb-p", node),
    },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1 } },
      defining: true,
      parseDOM: [1, 2, 3].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (node) => [`h${node.attrs.level}`, { class: "nb nb-h", "data-indent": "0" }, 0],
    },
    bullet: {
      group: "block",
      content: "inline*",
      attrs: indentAttr,
      toDOM: (node) => block("div", "nb nb-bullet", node),
    },
    ordered: {
      group: "block",
      content: "inline*",
      attrs: indentAttr,
      toDOM: (node) => block("div", "nb nb-ordered", node),
    },
    task: {
      group: "block",
      content: "inline*",
      attrs: { ...indentAttr, ...itemAttrs, done: { default: false } },
      toDOM: (node) => block("div", "nb nb-task", node),
    },
    event: {
      group: "block",
      content: "inline*",
      attrs: itemAttrs,
      toDOM: () => ["div", { class: "nb nb-event", "data-indent": "0" }, 0],
    },
    note_link: {
      group: "block",
      content: "inline*",
      attrs: itemAttrs,
      toDOM: () => ["div", { class: "nb nb-note", "data-indent": "0" }, 0],
    },
    quote: {
      group: "block",
      content: "inline*",
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", { class: "nb nb-quote", "data-indent": "0" }, 0],
    },
    code_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      attrs: { lang: { default: "" } },
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: () => ["pre", { class: "nb nb-code", "data-indent": "0" }, ["code", 0]],
    },
    divider: {
      group: "block",
      atom: true,
      selectable: true,
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["div", { class: "nb nb-divider", "data-indent": "0" }, ["hr"]],
    },
    image: atomBlock("image", { src: { default: "" }, alt: { default: "" } }),
    video: atomBlock("video", { src: { default: "" }, title: { default: "" } }),
    bookmark: atomBlock("bookmark", { url: { default: "" }, title: { default: "" } }),
    file: atomBlock("file", { src: { default: "" }, name: { default: "" } }),
    table: atomBlock("table", {
      rows: {
        default: [
          ["", ""],
          ["", ""],
        ],
      },
    }),
    view: atomBlock("view", { id: { default: "" }, title: { default: "" } }),
    text: { group: "inline" },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },
    mention: {
      inline: true,
      group: "inline",
      atom: true,
      marks: "",
      attrs: { kind: { default: "task" }, id: { default: "" }, label: { default: "" } },
      toDOM: (node) => ["span", { class: "nb-mention", "data-kind": node.attrs.kind }, `@${node.attrs.label}`],
    },
  },
  marks: {
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [
        { tag: "a[href]", getAttrs: (dom) => ({ href: dom instanceof HTMLElement ? dom.getAttribute("href") : "" }) },
      ],
      toDOM: (mark) => ["a", { href: mark.attrs.href, class: "nb-link", rel: "noreferrer" }, 0],
    },
    bold: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] },
    italic: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
    strike: { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] },
    underline: { parseDOM: [{ tag: "u" }], toDOM: () => ["u", 0] },
    code: { excludes: "", parseDOM: [{ tag: "code" }], toDOM: () => ["code", { class: "nb-inline-code" }, 0] },
  },
});

/** Blocks that hold text and can be turned into each other. */
const TEXT_BLOCKS = [
  "paragraph",
  "heading",
  "bullet",
  "ordered",
  "task",
  "event",
  "note_link",
  "quote",
  "code_block",
] as const;
export type TextBlockName = (typeof TEXT_BLOCKS)[number];

export function isTextBlockName(name: string): name is TextBlockName {
  return TEXT_BLOCKS.some((candidate) => candidate === name);
}

export const INDENTABLE = new Set<string>(["paragraph", "bullet", "ordered", "task"]);
export const LIST_LIKE = new Set<string>(["bullet", "ordered", "task"]);

/**
 * Fork (WP-NOTES): Markdown body ⇄ editor document, through the shared block grammar
 * (`@openbot/contracts/planner-note-markdown`). `docToMarkdown(markdownToDoc(md)) === md` for canonical Markdown.
 */
import {
  NOTE_MARKS,
  type NoteBlock,
  type NoteInline,
  type NoteMark,
  noteHeadingLevel,
  parseNoteInline,
  parseNoteMarkdown,
  serializeNoteInline,
  serializeNoteMarkdown,
} from "@openbot/contracts/planner-note-markdown";
import type { Mark, Node as PMNode } from "prosemirror-model";
import { noteSchema } from "./note-schema";

const s = noteSchema;

function inlineToNodes(content: readonly NoteInline[]): PMNode[] {
  return content.flatMap((node): PMNode[] => {
    if (node.type === "break") return [s.nodes.hard_break.create()];
    if (node.type === "mention") return [s.nodes.mention.create({ kind: node.kind, id: node.id, label: node.label })];
    if (node.text === "") return [];
    const marks: Mark[] = [];
    if (node.href !== undefined) marks.push(s.marks.link.create({ href: node.href }));
    for (const mark of node.marks ?? []) marks.push(s.marks[mark].create());
    return [s.text(node.text, marks)];
  });
}

export function nodesToInline(parent: PMNode): NoteInline[] {
  const out: NoteInline[] = [];
  parent.forEach((child) => {
    if (child.type === s.nodes.hard_break) out.push({ type: "break" });
    else if (child.type === s.nodes.mention)
      out.push({ type: "mention", kind: child.attrs.kind, id: child.attrs.id, label: child.attrs.label });
    else if (child.isText) {
      const marks: NoteMark[] = NOTE_MARKS.filter((name) => child.marks.some((mark) => mark.type.name === name));
      const link = child.marks.find((mark) => mark.type === s.marks.link);
      out.push({
        type: "text",
        text: child.text ?? "",
        ...(marks.length > 0 ? { marks } : {}),
        ...(link ? { href: String(link.attrs.href) } : {}),
      });
    }
  });
  return out;
}

function blockToNode(block: NoteBlock): PMNode {
  switch (block.type) {
    case "paragraph":
      return s.nodes.paragraph.create({ indent: block.indent }, inlineToNodes(block.content));
    case "heading":
      return s.nodes.heading.create({ level: block.level }, inlineToNodes(block.content));
    case "bullet":
      return s.nodes.bullet.create({ indent: block.indent }, inlineToNodes(block.content));
    case "ordered":
      return s.nodes.ordered.create({ indent: block.indent }, inlineToNodes(block.content));
    case "task":
      return s.nodes.task.create(
        { indent: block.indent, done: block.done, id: block.id, live: block.id !== null },
        inlineToNodes(block.content),
      );
    case "event":
      return s.nodes.event.create({ id: block.id, live: block.id !== null }, inlineToNodes(block.content));
    case "note":
      return s.nodes.note_link.create({ id: block.id, live: block.id !== null }, inlineToNodes(block.content));
    case "quote":
      return s.nodes.quote.create(null, inlineToNodes(block.content));
    case "divider":
      return s.nodes.divider.create();
    case "code":
      return s.nodes.code_block.create({ lang: block.lang }, block.text ? s.text(block.text) : null);
    case "image":
      return s.nodes.image.create({ src: block.src, alt: block.alt });
    case "video":
      return s.nodes.video.create({ src: block.src, title: block.title });
    case "link":
      return s.nodes.bookmark.create({ url: block.url, title: block.title });
    case "file":
      return s.nodes.file.create({ src: block.src, name: block.name });
    case "table":
      return s.nodes.table.create({ rows: block.rows.map((row) => row.map((cell) => serializeNoteInline(cell))) });
    case "view":
      return s.nodes.view.create({ id: block.id, title: block.title });
  }
}

function nodeToBlock(node: PMNode): NoteBlock {
  const attrs = node.attrs;
  const content = () => nodesToInline(node);
  const itemId = (): string | null => (attrs.live && attrs.id ? String(attrs.id) : null);
  switch (node.type.name) {
    case "heading":
      return { type: "heading", level: noteHeadingLevel(Number(attrs.level)), content: content() };
    case "bullet":
      return { type: "bullet", indent: attrs.indent, content: content() };
    case "ordered":
      return { type: "ordered", indent: attrs.indent, content: content() };
    case "task":
      return { type: "task", indent: attrs.indent, done: Boolean(attrs.done), id: itemId(), content: content() };
    case "event":
      return { type: "event", id: itemId(), content: content() };
    case "note_link":
      return { type: "note", id: itemId(), content: content() };
    case "quote":
      return { type: "quote", content: content() };
    case "code_block":
      return { type: "code", lang: String(attrs.lang ?? ""), text: node.textContent };
    case "divider":
      return { type: "divider" };
    case "image":
      return { type: "image", src: attrs.src, alt: attrs.alt };
    case "video":
      return { type: "video", src: attrs.src, title: attrs.title };
    case "bookmark":
      return { type: "link", url: attrs.url, title: attrs.title };
    case "file":
      return { type: "file", src: attrs.src, name: attrs.name };
    case "table":
      return {
        type: "table",
        rows: tableRows(attrs.rows).map((row) => row.map((cell) => parseNoteInline(cell))),
      };
    case "view":
      return { type: "view", id: attrs.id, title: attrs.title };
    default:
      return { type: "paragraph", indent: attrs.indent ?? 0, content: content() };
  }
}

/** A table node's rows attribute, checked: a list of rows of cell Markdown. */
export function tableRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return [[""]];
  return value.map((row) => (Array.isArray(row) ? row.map((cell) => (typeof cell === "string" ? cell : "")) : [""]));
}

export function markdownToDoc(markdown: string): PMNode {
  return s.nodes.doc.create(null, parseNoteMarkdown(markdown).map(blockToNode));
}

function docToBlocks(doc: PMNode): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  doc.forEach((child) => {
    blocks.push(nodeToBlock(child));
  });
  return blocks;
}

export function docToMarkdown(doc: PMNode): string {
  return serializeNoteMarkdown(docToBlocks(doc));
}

import { serializeAttachmentReference } from "@openbot/contracts/attachment-references";
import { serializeChatTagReference } from "@openbot/contracts/chat-tag-references";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type MarkdownListIndentDirection,
  type MarkdownListReplacement,
  markdownListIndent,
  markdownListLineBreak,
} from "@openbot/contracts/markdown-lists";

const EDITOR_TOKEN = "\uFFFC";

export function serializeEditor(editor: HTMLDivElement): string {
  const index = trackedIndex(editor);
  if (!index) return serializeChildren(editor);
  index.serialized ??= serializeChildren(editor);
  return index.serialized;
}

function serializeChildren(root: Node): string {
  return Array.from(root.childNodes).map(serializeNode).join("");
}

/**
 * Fork (docs/fork/FEATURES.md, "perf-typing"): what the live editor holds, read once per change. A key press
 * used to walk the whole draft about fifteen times (offsets, caret, mention check, value, caret scroll); with a
 * long draft that was most of the key's time. The index is dropped as soon as the editor's DOM changes: the
 * observer's pending records are checked on every read, so a read right after an edit in the same task
 * never sees the old index.
 */
interface EditorIndex {
  segments: Node[];
  /** Visible text offset where each segment starts; one more entry: the total length. */
  starts: number[];
  positions: Map<Node, number>;
  text: string;
  serialized?: string;
}

interface TrackedEditor {
  observer: MutationObserver;
  index: EditorIndex | null;
}

const trackedEditors = new WeakMap<Node, TrackedEditor>();

export function trackEditorIndex(editor: HTMLElement): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  const tracked: TrackedEditor = {
    observer: new MutationObserver(() => {
      tracked.index = null;
    }),
    index: null,
  };
  tracked.observer.observe(editor, { childList: true, characterData: true, subtree: true, attributes: true });
  trackedEditors.set(editor, tracked);
  return () => {
    tracked.observer.disconnect();
    if (trackedEditors.get(editor) === tracked) trackedEditors.delete(editor);
  };
}

function trackedIndex(root: Node): EditorIndex | null {
  const tracked = trackedEditors.get(root);
  if (!tracked) return null;
  if (tracked.observer.takeRecords().length > 0) tracked.index = null;
  if (tracked.index) return tracked.index;
  const segments = collectSegments(root, []);
  const starts: number[] = [];
  const positions = new Map<Node, number>();
  const parts: string[] = [];
  let length = 0;
  for (const [position, segment] of segments.entries()) {
    starts.push(length);
    positions.set(segment, position);
    const part = segmentText(segment);
    parts.push(part);
    length += part.length;
  }
  starts.push(length);
  tracked.index = { segments, starts, positions, text: parts.join("") };
  return tracked.index;
}

function segmentText(node: Node): string {
  return node.nodeType === Node.TEXT_NODE ? (node.textContent ?? "") : node.nodeName === "BR" ? "\n" : EDITOR_TOKEN;
}

export interface ComposerSelection {
  start: number;
  end: number;
}

export interface ComposerPasteResult {
  value: string;
  caret: number;
}

export function placeSerializedCaret(editor: HTMLDivElement, position: number): void {
  let remaining = position;
  let visible = 0;
  for (const segment of editorSegments(editor)) {
    const serializedLength = serializeNode(segment).length;
    const text = segment.nodeType === Node.TEXT_NODE;
    if (remaining <= serializedLength) {
      visible += text ? remaining : Number(remaining > 0);
      break;
    }
    remaining -= serializedLength;
    visible += text ? serializedLength : 1;
  }
  const range = rangeFromTextOffsets(editor, visible, visible);
  if (!range) return;
  const selection = editor.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function serializedEditorSelection(editor: HTMLDivElement): ComposerSelection {
  const selection = editor.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const end = serializeEditor(editor).length;
  if (!range || !editor.contains(range.commonAncestorContainer)) return { start: end, end };
  const prefix = editor.ownerDocument.createRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(range.startContainer, range.startOffset);
  const fragment = editor.ownerDocument.createElement("div");
  fragment.append(prefix.cloneContents());
  const start = serializeEditor(fragment).length;
  prefix.setEnd(range.endContainer, range.endOffset);
  fragment.replaceChildren(prefix.cloneContents());
  return { start, end: serializeEditor(fragment).length };
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof HTMLElement)) return "";
  if (isTrailingPlaceholder(node)) return "";
  const attachmentId = node.dataset.attachmentReferenceId;
  const attachmentName = node.dataset.attachmentReferenceName;
  if (attachmentId && attachmentName) {
    return serializeAttachmentReference(attachmentName, attachmentId);
  }
  const mentionId = node.dataset.mentionId;
  const mentionName = node.dataset.mentionName;
  if (mentionId && mentionName) return serializeChatTagReference("agent", mentionName, mentionId);
  const skillId = node.dataset.skillId;
  const skillName = node.dataset.skillName;
  if (skillId && skillName) return serializeChatTagReference("skill", skillName, skillId);
  const mcpId = node.dataset.mcpId;
  const mcpName = node.dataset.mcpName;
  if (mcpId && mcpName) return serializeChatTagReference("mcp", mcpName, mcpId);
  const quoteMessageId = node.dataset.quoteMessageId;
  const quoteText = node.dataset.quoteText;
  if (quoteMessageId && quoteText) return serializeChatTagReference("quote", quoteText, quoteMessageId);
  const tabId = node.dataset.tabId;
  const tabName = node.dataset.tabName;
  if (tabId && tabName) return serializeChatTagReference("tab", tabName, tabId);
  const threadId = node.dataset.threadId;
  const threadName = node.dataset.threadName;
  if (threadId && threadName) return serializeChatTagReference("thread", threadName, threadId);
  // Fork: a sidebar section tag.
  const sectionId = node.dataset.sectionId;
  const sectionName = node.dataset.sectionName;
  if (sectionId && sectionName) return serializeChatTagReference("section", sectionName, sectionId);
  const modelId = node.dataset.modelId;
  const modelName = node.dataset.modelName;
  if (modelId && modelName) return serializeChatTagReference("model", modelName, modelId);
  if (node.tagName === "BR") return "\n";
  const content = Array.from(node.childNodes).map(serializeNode).join("");
  return node.tagName === "DIV" || node.tagName === "P" ? `${content}\n` : content;
}

let editCommandRunning = false;

export function isEditCommandRunning(): boolean {
  return editCommandRunning;
}

function runEditCommand(command: string, value?: string): boolean {
  const outerCommandRunning = editCommandRunning;
  editCommandRunning = true;
  try {
    return document.execCommand(command, false, value);
  } finally {
    editCommandRunning = outerCommandRunning;
  }
}

function insertTextThroughBrowser(editor: HTMLDivElement, text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !editor.contains(range.commonAncestorContainer)) return false;
  if (!text) return runEditCommand("delete");
  if (!text.includes("\n")) return runEditCommand("insertText", text);
  const escaped = document.createElement("div");
  escaped.textContent = text;
  const atEnd = editorTextOffset(editor, range.endContainer, range.endOffset) === editorText(editor).length;
  if (atEnd && editor.lastChild instanceof HTMLBRElement) range.setEndAfter(editor.lastChild);
  const trailingLine = atEnd && text.endsWith("\n") ? "<br>" : "";
  return runEditCommand("insertHTML", escaped.innerHTML + trailingLine);
}

export function insertPlainText(editor: HTMLDivElement, text: string): void {
  const selection = window.getSelection();
  const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const range =
    selectedRange && editor.contains(selectedRange.commonAncestorContainer)
      ? selectedRange.cloneRange()
      : document.createRange();
  if (!selectedRange || !editor.contains(selectedRange.commonAncestorContainer)) {
    range.selectNodeContents(editor);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  const caretOffset = editorTextOffset(editor, range.startContainer, range.startOffset) + text.length;
  if (!insertTextThroughBrowser(editor, text)) {
    if (!editor.textContent) editor.querySelector(":scope > br:last-child")?.remove();
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    if (editor.textContent?.endsWith("\n") && !(editor.lastChild instanceof HTMLBRElement)) {
      editor.append(document.createElement("br"));
    }
  }
  const caretRange = rangeFromTextOffsets(editor, caretOffset, caretOffset);
  if (!caretRange) return;
  selection?.removeAllRanges();
  selection?.addRange(caretRange);
}

function replaceListRange(
  editor: HTMLDivElement,
  selection: Selection,
  caret: number,
  insert: string,
  replacements: NonNullable<ReturnType<typeof markdownListLineBreak>>["replacements"],
): boolean {
  if (!replacements?.length) return false;
  const end = Math.max(...replacements.map((replacement) => replacement.end));
  const target = rangeFromTextOffsets(editor, caret, end);
  if (!target) return false;

  const content = document.createElement("div");
  content.append(target.cloneContents());
  if (content.querySelector('[contenteditable="false"]')) return false;
  for (const replacement of replacements.toReversed()) {
    const marker = rangeFromTextOffsets(content, replacement.start - caret, replacement.end - caret);
    if (!marker) return false;
    marker.deleteContents();
    marker.insertNode(document.createTextNode(replacement.text));
  }
  content.prepend(document.createTextNode(insert));

  selection.removeAllRanges();
  selection.addRange(target);
  if (typeof document.execCommand === "function" && runEditCommand("insertHTML", content.innerHTML)) {
    return true;
  }

  target.deleteContents();
  const fragment = content.ownerDocument.createDocumentFragment();
  fragment.append(...content.childNodes);
  target.insertNode(fragment);
  return true;
}

export function insertLineBreak(editor: HTMLDivElement): void {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!selection || !range?.collapsed || !editor.contains(range.commonAncestorContainer)) {
    insertPlainText(editor, "\n");
    return;
  }
  const text = editorText(editor);
  const caret = editorTextOffset(editor, range.startContainer, range.startOffset);
  const edit = markdownListLineBreak(text, caret);
  if (!edit) {
    insertPlainText(editor, "\n");
    return;
  }
  if (edit.caret > caret) {
    const insert = edit.text.slice(caret, edit.caret);
    if (!replaceListRange(editor, selection, caret, insert, edit.replacements)) {
      insertPlainText(editor, insert);
      replaceTextRanges(editor, selection, edit.replacements ?? [], insert.length);
    }
    placeCaret(editor, selection, edit.caret);
    return;
  }
  const lineBreak = text.indexOf("\n", caret);
  const marker = { start: edit.caret, end: lineBreak === -1 ? text.length : lineBreak, text: "" };
  const replacements = [marker, ...(edit.replacements ?? [])];
  if (edit.replacements && replaceListRange(editor, selection, edit.caret, "", replacements)) {
    placeCaret(editor, selection, edit.caret);
    return;
  }
  replaceTextRanges(editor, selection, replacements, 0);
}

function replaceTextRanges(
  editor: HTMLDivElement,
  selection: Selection,
  replacements: MarkdownListReplacement[],
  offset: number,
): void {
  for (const replacement of replacements.toReversed()) {
    const replacementRange = rangeFromTextOffsets(editor, replacement.start + offset, replacement.end + offset);
    if (!replacementRange) continue;
    selection.removeAllRanges();
    selection.addRange(replacementRange);
    insertPlainText(editor, replacement.text);
  }
}

function placeCaret(editor: HTMLDivElement, selection: Selection, offset: number): void {
  const caretRange = rangeFromTextOffsets(editor, offset, offset);
  if (!caretRange) return;
  selection.removeAllRanges();
  selection.addRange(caretRange);
}

function replaceIndentSpan(
  editor: HTMLDivElement,
  selection: Selection,
  text: string,
  replacements: MarkdownListReplacement[],
): boolean {
  const first = replacements[0];
  const last = replacements.at(-1);
  if (!first || !last) return false;
  const span = text.slice(first.start, last.end);
  if (span.includes(EDITOR_TOKEN)) return false;
  const target = rangeFromTextOffsets(editor, first.start, last.end);
  if (!target) return false;
  const indented = replacements.reduceRight(
    (result, replacement) =>
      result.slice(0, replacement.start - first.start) + replacement.text + result.slice(replacement.end - first.start),
    span,
  );
  selection.removeAllRanges();
  selection.addRange(target);
  insertPlainText(editor, indented);
  return true;
}

export function indentListItems(editor: HTMLDivElement, direction: MarkdownListIndentDirection): boolean {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!selection || !range || !editor.contains(range.commonAncestorContainer)) return false;
  const start = editorTextOffset(editor, range.startContainer, range.startOffset);
  const end = editorTextOffset(editor, range.endContainer, range.endOffset);
  const text = editorText(editor);
  const edit = markdownListIndent(text, start, end, direction);
  if (!edit) return false;
  if (!replaceIndentSpan(editor, selection, text, edit.replacements)) {
    for (const replacement of edit.replacements.toReversed()) {
      const target = rangeFromTextOffsets(editor, replacement.start, replacement.end);
      if (!target) continue;
      selection.removeAllRanges();
      selection.addRange(target);
      insertPlainText(editor, replacement.text);
    }
  }
  const moved = rangeFromTextOffsets(editor, edit.start, edit.end);
  if (moved) {
    selection.removeAllRanges();
    selection.addRange(moved);
  }
  return true;
}

function isTrailingPlaceholder(node: HTMLElement): boolean {
  return node.tagName === "BR" && !node.nextSibling;
}

export function placeCaretAtEnd(editor: HTMLDivElement): void {
  const end = editorText(editor).length;
  const range = rangeFromTextOffsets(editor, end, end);
  if (!range) return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function placeCaretAtChildOffset(container: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(container, offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function mentionTokenAtCaretBoundary(
  editor: HTMLDivElement,
  range: Range,
  key: "Backspace" | "Delete",
): HTMLElement | null {
  const tokenAtCaret = closestMentionToken(range.startContainer, editor);
  if (tokenAtCaret) return tokenAtCaret;

  let candidate: Node | null = null;
  const container = range.startContainer;
  if (container === editor) {
    candidate = editor.childNodes[key === "Backspace" ? range.startOffset - 1 : range.startOffset] ?? null;
  } else if (container.nodeType === Node.TEXT_NODE) {
    const length = container.textContent?.length ?? 0;
    const atBoundary = key === "Backspace" ? range.startOffset === 0 : range.startOffset === length;
    if (!atBoundary) return null;
    const directChild = directChildOf(editor, container);
    candidate = key === "Backspace" ? (directChild?.previousSibling ?? null) : (directChild?.nextSibling ?? null);
  } else if (container instanceof HTMLElement) {
    candidate =
      container.childNodes[key === "Backspace" ? range.startOffset - 1 : range.startOffset] ??
      (key === "Backspace" ? container.previousSibling : container.nextSibling);
  }

  while (candidate?.nodeType === Node.TEXT_NODE && !candidate.textContent) {
    candidate = key === "Backspace" ? candidate.previousSibling : candidate.nextSibling;
  }
  return candidate ? closestMentionToken(candidate, editor) : null;
}

function closestMentionToken(node: Node, editor: HTMLDivElement): HTMLElement | null {
  const element = node instanceof HTMLElement ? node : node.parentElement;
  const token =
    element?.closest<HTMLElement>(
      "[data-mention-id], [data-skill-id], [data-mcp-id], [data-quote-message-id], [data-tab-id], [data-thread-id], [data-section-id], [data-model-id]",
    ) ?? null;
  return token && editor.contains(token) ? token : null;
}

function directChildOf(editor: HTMLDivElement, node: Node): Node | null {
  let current: Node | null = node;
  while (current?.parentNode && current.parentNode !== editor) current = current.parentNode;
  return current?.parentNode === editor ? current : null;
}

export function automaticMentionSpaceAtCaretBoundary(
  editor: HTMLDivElement,
  range: Range,
): { text: Text; offset: number; token: HTMLElement } | null {
  const container = range.startContainer;
  let text: Text | null = null;
  let offset = 0;
  if (isTextNode(container)) {
    text = container;
    offset = range.startOffset;
    if (!offset && !text.data) {
      const candidate = previousNonemptySibling(text.previousSibling);
      if (!candidate || !isTextNode(candidate)) return null;
      text = candidate;
      offset = candidate.data.length;
    }
  } else if (container === editor) {
    const candidate = previousNonemptySibling(editor.childNodes[range.startOffset - 1] ?? null);
    if (!candidate || !isTextNode(candidate)) return null;
    text = candidate;
    offset = candidate.data.length;
  }

  if (!text || offset !== 1 || text.data[0] !== " ") return null;
  let previous = text.previousSibling;
  while (previous && isTextNode(previous) && !previous.data) previous = previous.previousSibling;
  const token = previous ? closestMentionToken(previous, editor) : null;
  return token ? { text, offset, token } : null;
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === Node.TEXT_NODE;
}

function previousNonemptySibling(node: Node | null): Node | null {
  let candidate = node;
  while (candidate?.nodeType === Node.TEXT_NODE && !candidate.textContent) candidate = candidate.previousSibling;
  return candidate;
}

function editorSegments(root: Node): Node[] {
  return trackedIndex(root)?.segments ?? collectSegments(root, []);
}

function collectSegments(root: Node, into: Node[]): Node[] {
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) into.push(node);
    else if (!(node instanceof HTMLElement) || isTrailingPlaceholder(node)) continue;
    else if (node.contentEditable === "false" || node.tagName === "BR") into.push(node);
    else collectSegments(node, into);
  }
  return into;
}

export function editorText(root: Node): string {
  return trackedIndex(root)?.text ?? editorSegments(root).map(segmentText).join("");
}

export function editorTextOffset(editor: HTMLElement, node: Node, offset: number): number {
  const index = trackedIndex(editor);
  const known = index?.positions.get(node);
  if (index && known !== undefined) {
    const start = index.starts[known] ?? 0;
    return start + Math.min(offset, (index.starts[known + 1] ?? start) - start);
  }
  const prefix = document.createRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(node, offset);
  if (index) {
    // Segments are in document order: the point is after the first `count` of them.
    let low = 0;
    let high = index.segments.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const segment = index.segments[middle];
      if (segment && prefix.comparePoint(segment, 0) > 0) high = middle;
      else low = middle + 1;
    }
    return index.starts[low] ?? 0;
  }
  let length = 0;
  for (const segment of editorSegments(editor)) {
    if (prefix.comparePoint(segment, 0) > 0) break;
    const size = segment.nodeType === Node.TEXT_NODE ? (segment.textContent?.length ?? 0) : 1;
    if (segment === node) return length + Math.min(offset, size);
    length += size;
  }
  return length;
}

export interface EditorSelection {
  anchor: number;
  focus: number;
}

export function readEditorSelection(editor: HTMLElement): EditorSelection | null {
  const selection = editor.ownerDocument.getSelection();
  if (
    !selection?.anchorNode ||
    !selection.focusNode ||
    !editor.contains(selection.anchorNode) ||
    !editor.contains(selection.focusNode)
  )
    return null;
  return {
    anchor: editorTextOffset(editor, selection.anchorNode, selection.anchorOffset),
    focus: editorTextOffset(editor, selection.focusNode, selection.focusOffset),
  };
}

export function restoreEditorSelection(editor: HTMLElement, saved: EditorSelection): void {
  const anchor = rangeFromTextOffsets(editor, saved.anchor, saved.anchor);
  const focus = rangeFromTextOffsets(editor, saved.focus, saved.focus);
  if (!anchor || !focus) return;
  editor.ownerDocument
    .getSelection()
    ?.setBaseAndExtent(anchor.startContainer, anchor.startOffset, focus.startContainer, focus.startOffset);
}

export function moveRangeOutOfText(range: Range): void {
  const node = range.startContainer;
  if (!(node instanceof Text)) return;
  if (range.startOffset === 0) range.setStartBefore(node);
  else {
    if (range.startOffset < node.length) node.splitText(range.startOffset);
    range.setStartAfter(node);
  }
  range.collapse(true);
}

export function rangeFromTextOffsets(root: HTMLElement, start: number, end: number): Range | null {
  const range = document.createRange();
  const index = trackedIndex(root);
  const segments = index?.segments ?? editorSegments(root);
  function pointAt(position: number): { node: Node; offset: number } {
    let remaining = Math.max(0, position);
    let first = 0;
    if (index) {
      // The first segment that ends at or after the position (the loop below starts there).
      let low = 0;
      let high = segments.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((index.starts[middle + 1] ?? 0) >= remaining) high = middle;
        else low = middle + 1;
      }
      first = low;
      remaining -= index.starts[low] ?? 0;
    }
    for (let position = first; position < segments.length; position += 1) {
      const node = segments[position];
      if (!node) break;
      const text = node.nodeType === Node.TEXT_NODE;
      const length = text ? (node.textContent?.length ?? 0) : 1;
      if (remaining <= length) {
        if (text) return { node, offset: remaining };
        const parent = node.parentNode ?? root;
        const childIndex = Array.from<Node>(parent.childNodes).indexOf(node);
        return { node: parent, offset: childIndex + (remaining > 0 ? 1 : 0) };
      }
      remaining -= length;
    }
    return { node: root, offset: root.childNodes.length };
  }
  const from = pointAt(start);
  const to = pointAt(end);
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}

export function insertAtSelection(
  current: string,
  inserted: string,
  at: { before: string; selection: ComposerSelection } | undefined,
): { value: string; caret: number } {
  const selection = at && current === at.before ? at.selection : undefined;
  if (!selection) {
    const value = [current, inserted].filter(Boolean).join(" ");
    return { value, caret: value.length };
  }
  const value = `${current.slice(0, selection.start)}${inserted}${current.slice(selection.end)}`;
  return { value, caret: selection.start + inserted.length };
}

export function insertPastedText(
  current: string,
  text: string,
  at: { before: string; selection: ComposerSelection } | undefined,
): { value: string; caret: number } | undefined {
  const result = insertAtSelection(current, text, at);
  const over = result.value.length - INPUT_LIMITS.messageText;
  if (over <= 0) return result;
  let end = text.length - over;
  if (end > 0 && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end -= 1;
  return end > 0 ? insertAtSelection(current, text.slice(0, end), at) : undefined;
}

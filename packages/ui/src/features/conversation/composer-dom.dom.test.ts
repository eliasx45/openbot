import { afterEach, describe, expect, it, vi } from "vitest";
import {
  editorText,
  editorTextOffset,
  rangeFromTextOffsets,
  readEditorSelection,
  serializeEditor,
  trackEditorIndex,
} from "./composer-dom";

// Fork (docs/fork/FEATURES.md, "perf-typing"): the composer reads its draft once per change, not on every helper call.

function token(name: string, id: string): HTMLElement {
  const element = document.createElement("span");
  element.contentEditable = "false";
  element.dataset.mentionId = id;
  element.dataset.mentionName = name;
  element.textContent = `@${name}`;
  return element;
}

/** A draft like a long message: lines of text, line breaks, a mention, a pasted block in a div. */
function draft(lines: number): HTMLDivElement {
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  for (let line = 0; line < lines; line += 1) {
    editor.append(document.createTextNode(`line ${line} of the plan`));
    if (line === 3) editor.append(token("Nova", "agent-nova"), document.createTextNode(" check this"));
    if (line === 5) {
      const block = document.createElement("div");
      block.append(document.createTextNode("pasted"), document.createElement("br"), document.createTextNode("block"));
      editor.append(block);
    }
    editor.append(document.createElement("br"));
  }
  editor.append(document.createTextNode("last"));
  document.body.append(editor);
  return editor;
}

/** Every text position, read through the index and through a fresh copy of the editor (no index). */
function expectSameReads(editor: HTMLDivElement) {
  const copy = editor.cloneNode(true);
  if (!(copy instanceof HTMLDivElement)) throw new Error("no copy");
  // jsdom keeps `contentEditable` as a plain property: a clone does not carry it.
  for (const element of copy.querySelectorAll<HTMLElement>("[data-mention-id]")) element.contentEditable = "false";
  document.body.append(copy);
  expect(editorText(editor)).toBe(editorText(copy));
  expect(serializeEditor(editor)).toBe(serializeEditor(copy));
  const length = editorText(copy).length;
  for (let offset = 0; offset <= length; offset += 1) {
    const tracked = rangeFromTextOffsets(editor, offset, offset);
    const plain = rangeFromTextOffsets(copy, offset, offset);
    if (!tracked || !plain) throw new Error("no range");
    expect(editorTextOffset(editor, tracked.startContainer, tracked.startOffset)).toBe(
      editorTextOffset(copy, plain.startContainer, plain.startOffset),
    );
  }
  for (const [index, child] of [...copy.childNodes].entries()) {
    const twin = editor.childNodes[index];
    if (!twin) continue;
    expect(editorTextOffset(editor, editor, index)).toBe(editorTextOffset(copy, copy, index));
    expect(editorTextOffset(editor, twin, 0)).toBe(editorTextOffset(copy, child, 0));
  }
  copy.remove();
}

const releases: (() => void)[] = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("composer draft index", () => {
  it("reads a tracked draft the same as an untracked one, at every position", () => {
    const editor = draft(12);
    releases.push(trackEditorIndex(editor));
    expectSameReads(editor);
  });

  it("never returns a stale read after an edit in the same task", () => {
    const editor = draft(8);
    releases.push(trackEditorIndex(editor));
    const before = editorText(editor);
    const first = editor.firstChild;
    if (!(first instanceof Text)) throw new Error("no text");
    first.insertData(4, "XY");
    expect(editorText(editor)).toBe(`${before.slice(0, 4)}XY${before.slice(4)}`);
    expectSameReads(editor);
    editor.append(token("Atlas", "agent-atlas"));
    expect(serializeEditor(editor)).toContain("agent-atlas");
    expectSameReads(editor);
    const mention = editor.querySelector<HTMLElement>("[data-mention-id='agent-nova']");
    if (!mention) throw new Error("no mention");
    mention.dataset.mentionName = "Nova 2";
    expect(serializeEditor(editor)).toContain("Nova 2");
    editor.lastChild?.remove();
    expectSameReads(editor);
  });

  it("finds the caret in a long draft without walking it (the old walk compared every line)", () => {
    const editor = draft(320);
    releases.push(trackEditorIndex(editor));
    const caret = rangeFromTextOffsets(editor, editorText(editor).length - 2, editorText(editor).length - 2);
    if (!caret) throw new Error("no caret");
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(caret);
    editorText(editor);
    const compare = vi.spyOn(Range.prototype, "comparePoint");
    const childNodes = vi.spyOn(Node.prototype, "childNodes", "get");
    // What one key press reads: the selection (twice), the text, the value, and the caret range.
    for (let read = 0; read < 3; read += 1) {
      readEditorSelection(editor);
      editorText(editor);
      serializeEditor(editor);
      rangeFromTextOffsets(editor, 10, 10);
    }
    expect(compare).toHaveBeenCalledTimes(0);
    // The value is serialized once (one walk of the draft), then reused.
    expect(childNodes.mock.calls.length).toBeLessThan(5);
  });
});

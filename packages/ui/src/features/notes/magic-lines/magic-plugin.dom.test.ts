import type { MagicAnswer } from "@openbot/contracts/planner-magic-lines";
import { magicTotals } from "@openbot/contracts/planner-magic-lines";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, describe, expect, it } from "vitest";
import { markdownToDoc } from "../note-doc";
import {
  dispatchMagic,
  type MagicDisplay,
  magicDisplay,
  magicLinesPlugin,
  magicRecAt,
  magicRecs,
  magicRecValue,
  magicSectionAt,
} from "./magic-plugin";

let view: EditorView | null = null;
let ids = 0;
let totalsRuns = 0;

afterEach(() => {
  view?.destroy();
  view = null;
});

function show(display: MagicDisplay): string {
  switch (display.type) {
    case "ghost":
      return `ghost:${display.text}`;
    case "calc":
      return `${display.stale ? "struck:" : ""}${display.text}`;
    case "answer":
      return `${display.stale ? "struck:" : ""}${display.answer.text}`;
    default:
      return display.type;
  }
}

function editor(markdown: string): EditorView {
  totalsRuns = 0;
  const plugin = magicLinesPlugin({
    ctx: () => ({ today: "2026-11-23" }),
    newId: () => `line-${ids++}`,
    render: (_rec, display, host) => {
      host.textContent = show(display);
      return () => undefined;
    },
    onValues: () => {
      totalsRuns += 1;
    },
  });
  const state = EditorState.create({ doc: markdownToDoc(markdown), plugins: [plugin] });
  view = new EditorView(document.createElement("div"), { state });
  return view;
}

function lineEnd(current: EditorView, index: number): number {
  let end = 0;
  current.state.doc.forEach((node, pos, at) => {
    if (at === index) end = pos + node.nodeSize - 1;
  });
  return end;
}

function type(current: EditorView, index: number, text: string): void {
  const end = lineEnd(current, index);
  current.dispatch(current.state.tr.setSelection(TextSelection.create(current.state.doc, end)));
  for (const char of text) current.dispatch(current.state.tr.insertText(char));
}

function key(current: EditorView, name: string): boolean {
  const event = new KeyboardEvent("keydown", { key: name });
  return current.someProp("handleKeyDown", (handle) => handle(current, event)) ?? false;
}

function gutter(current: EditorView): string[] {
  return magicRecs(current.state).map(({ rec }) => show(magicDisplay(rec)));
}

const kcal = (value: number): MagicAnswer => ({
  kind: "value",
  source: "ai",
  value,
  unit: "kcal",
  estimate: true,
  text: `~${value} kcal`,
});

describe("Magic Lines gutter", () => {
  it("25*18+120 = shows a ghost 570 after the caret, and Tab writes it", () => {
    const current = editor("Groceries");
    const paragraph = current.state.schema.nodes.paragraph;
    if (!paragraph) throw new Error("no paragraph");
    current.dispatch(current.state.tr.insert(current.state.doc.content.size, paragraph.create()));
    type(current, 1, "25*18+120");
    expect(gutter(current)).toEqual(["none", "= 570"]);
    type(current, 1, " =");
    expect(gutter(current)).toEqual(["none", "ghost:570"]);
    expect(key(current, "Tab")).toBe(true);
    expect(current.state.doc.child(1).textContent).toBe("25*18+120 = 570");
    expect(gutter(current)).toEqual(["none", "none"]);
  });

  it("an unfinished expression keeps the old result, struck through, until it is valid again", () => {
    const current = editor("12\\*450+400");
    expect(gutter(current)).toEqual(["= 5 800"]);
    current.dispatch(current.state.tr.setSelection(TextSelection.create(current.state.doc, 4)));
    current.dispatch(current.state.tr.delete(4, lineEnd(current, 0)));
    expect(current.state.doc.child(0).textContent).toBe("12*");
    expect(gutter(current)).toEqual(["struck:= 5 800"]);
    type(current, 0, "3");
    expect(gutter(current)).toEqual(["= 36"]);
  });

  it("an AI answer swaps in by line id; editing the line strikes it; the same text un-strikes it", () => {
    const current = editor("breakfast:\n2 eggs\n1 apple");
    const apple = magicRecAt(current.state, lineEnd(current, 2));
    const eggs = magicRecAt(current.state, lineEnd(current, 1));
    if (!apple || !eggs) throw new Error("no records");
    dispatchMagic(current, { type: "pending", ids: [eggs.rec.id, apple.rec.id], on: true });
    expect(gutter(current)).toEqual(["pending", "pending"]);
    const runs = totalsRuns;
    dispatchMagic(current, {
      type: "answers",
      entries: [
        { id: eggs.rec.id, ai: { answer: kcal(156), text: "2 eggs", hash: "h1" } },
        { id: apple.rec.id, ai: { answer: kcal(95), text: "1 apple", hash: "h2" } },
      ],
    });
    // One transaction: both answers and one totals pass.
    expect(gutter(current)).toEqual(["~156 kcal", "~95 kcal"]);
    expect(totalsRuns).toBe(runs + 1);
    expect(magicTotals(magicRecs(current.state).flatMap(({ rec }) => magicRecValue(rec) ?? []))).toEqual([
      { unit: "kcal", total: 251, count: 2 },
    ]);
    type(current, 2, " pie");
    expect(gutter(current)).toEqual(["~156 kcal", "struck:~95 kcal"]);
    current.dispatch(current.state.tr.delete(lineEnd(current, 2) - 4, lineEnd(current, 2)));
    expect(gutter(current)).toEqual(["~156 kcal", "~95 kcal"]);
    expect(magicSectionAt(current.state.doc, lineEnd(current, 2))).toBe("breakfast");
  });

  it("a value the user typed keeps its red dot and is never struck", () => {
    const current = editor("2 eggs");
    const eggs = magicRecAt(current.state, 1);
    if (!eggs) throw new Error("no record");
    const answer: MagicAnswer = { kind: "value", source: "user", value: 200, unit: "kcal", text: "200 kcal" };
    dispatchMagic(current, {
      type: "answers",
      entries: [{ id: eggs.rec.id, ai: { answer, text: "2 eggs", hash: "h" } }],
    });
    type(current, 0, " and toast");
    expect(gutter(current)).toEqual(["200 kcal"]);
  });

  it("Esc hides a suggestion or chip until the line changes; a heading gets a subtotal slot", () => {
    const current = editor("## Monday\ncall mom tomorrow");
    const line = magicRecAt(current.state, lineEnd(current, 1));
    if (!line) throw new Error("no record");
    const chip: MagicAnswer = {
      kind: "task",
      source: "ai",
      text: "→ Task",
      title: "Call mom",
      due: { date: "2026-11-24" },
    };
    dispatchMagic(current, {
      type: "answers",
      entries: [{ id: line.rec.id, ai: { answer: chip, text: "call mom tomorrow", hash: "h" } }],
    });
    expect(gutter(current)).toEqual(["heading", "→ Task"]);
    current.dispatch(current.state.tr.setSelection(TextSelection.create(current.state.doc, lineEnd(current, 1))));
    expect(key(current, "Escape")).toBe(true);
    expect(gutter(current)).toEqual(["heading", "none"]);
  });

  it("⌥⌘K toggles Magic Lines by the physical key (Option changes `key` on macOS)", () => {
    let toggled = 0;
    const plugin = magicLinesPlugin({
      ctx: () => ({ today: "2026-11-23" }),
      newId: () => `line-${ids++}`,
      render: () => () => undefined,
      onToggle: () => {
        toggled += 1;
      },
    });
    view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: markdownToDoc("a"), plugins: [plugin] }),
    });
    const current = view;
    const event = new KeyboardEvent("keydown", { key: "˚", code: "KeyK", altKey: true, metaKey: true });
    expect(current.someProp("handleKeyDown", (handle) => handle(current, event))).toBe(true);
    expect(toggled).toBe(1);
  });

  it("typing in a 2,000-line note rebuilds only the touched line", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => (index % 3 === 0 ? `${index}*2` : `line ${index} eggs`));
    const current = editor(lines.join("\n"));
    expect(magicRecs(current.state)).toHaveLength(2_000);
    const before = magicRecs(current.state);
    const started = performance.now();
    type(current, 999, " more");
    const elapsed = performance.now() - started;
    const after = magicRecs(current.state);
    const changed = after.filter((entry, index) => entry.rec !== before[index]?.rec);
    expect(changed).toHaveLength(1);
    // 5 keystrokes; generous for slow CI machines.
    expect(elapsed).toBeLessThan(250);
  });
});

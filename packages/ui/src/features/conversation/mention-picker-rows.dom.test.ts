import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAgent } from "../../data";
import { budgetPickerRows, ComposerEditor, PICKER_FIRST_ROWS } from "./ComposerEditor";

// Fork (docs/fork/FEATURES.md, "perf-typing"): `@` draws the first rows in its own frame and the others right after;
// a key that filters the picker keeps the rows that still match instead of drawing every row (and avatar) again.

const NAMES = ["Atlas", "Nova", "Gotham", "Forge", "Scout", "Vector", "Echo", "Pulse", "Orbit", "Quill"];
const agents: ComposerAgent[] = Array.from({ length: 40 }, (_, index) => ({
  id: `agent-${index}`,
  name: `${NAMES[index % NAMES.length]} ${Math.floor(index / NAMES.length) + 1}`,
  title: "",
  description: "",
  avatarSeed: `seed-${index}`,
  avatarHue: null,
  avatarColor: null,
  avatarUrl: null,
}));

const frames: (() => void)[] = [];
const disposers: (() => void)[] = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
  frames.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(() => run(0)));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  const [value, setValue] = createSignal("");
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(
    render(
      () =>
        ComposerEditor({
          agentId: "me",
          agents,
          attachments: [],
          get value() {
            return value();
          },
          placeholder: "Message",
          ariaLabel: "Message",
          disabled: false,
          onValueChange: setValue,
          onSubmit: () => {},
        }),
      container,
    ),
  );
  flush();
  const editor = container.querySelector<HTMLDivElement>('[contenteditable="true"]');
  if (!editor) throw new Error("no editor");
  editor.focus();
  const type = (text: string) => {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    editor.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }),
    );
    flush();
  };
  const paint = () => {
    for (const run of frames.splice(0)) run();
    vi.runOnlyPendingTimers();
    flush();
  };
  const options = () => [...document.querySelectorAll<HTMLElement>(".mention-picker-option")];
  return { type, paint, options };
}

describe("mention picker rows", () => {
  it("draws the first rows in the key that opens the picker and the rest once that frame is painted", () => {
    const { type, paint, options } = mount();
    type("@");
    expect(options().length).toBeGreaterThan(0);
    expect(options().length).toBeLessThanOrEqual(PICKER_FIRST_ROWS);
    paint();
    expect(options()).toHaveLength(agents.length);
  });

  it("keeps the rows that still match when a key filters the picker", () => {
    const { type, paint, options } = mount();
    type("@");
    paint();
    const before = new Map(options().map((row) => [row.dataset.optionKey, row]));
    type("o");
    paint();
    const kept = options();
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(agents.length);
    for (const row of kept) expect(before.get(row.dataset.optionKey)).toBe(row);
  });
});

describe("budgetPickerRows", () => {
  const nodes = (keys: string[]) => keys.map((key) => ({ key, type: "item" }));

  it("keeps the rows already drawn and adds at most the budget of new ones, in order", () => {
    const all = nodes(["a", "b", "c", "d", "e", "f"]);
    const shown = budgetPickerRows(all, new Set(["e"]), 2, undefined);
    expect(shown.map((node) => node.key)).toEqual(["a", "b", "e"]);
  });

  it("draws every row when the active row would be left out", () => {
    const all = nodes(["a", "b", "c", "d"]);
    expect(budgetPickerRows(all, new Set(), 2, "d")).toHaveLength(4);
    expect(budgetPickerRows(all, new Set(), 2, "b")).toHaveLength(2);
  });
});

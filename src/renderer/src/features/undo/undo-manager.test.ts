// @vitest-environment jsdom
// Fork (docs/fork/FEATURES.md, WP-UNDO): the app's one undo manager and its keys.
import type { UndoOutcome, UndoState, UndoStep } from "@openbot/contracts/app-undo";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installUndoKeys } from "./undo-keys";
import { createUndoManager, type UndoSourcePort } from "./undo-manager";

const EMPTY: UndoState = { undo: null, undoAt: null, redo: null, redoAt: null, lastChangeAt: null, keptSync: [] };

function step(source: UndoStep["source"], id: string, at: string): UndoStep {
  return {
    source,
    id,
    at,
    actor: { kind: "user" },
    state: "done",
    undoable: true,
    label: { verb: "update", noun: "task", count: 1 },
    refs: [],
  };
}

function port(state: UndoState, calls: string[], name: string): UndoSourcePort {
  const outcome = (status: "undone" | "redone", id?: string): UndoOutcome => ({
    status,
    step: step("planner", id ?? "next", "2026-11-30T09:00:00.000Z"),
    keptSync: [],
  });
  return {
    undoState: async () => state,
    undoStep: async (input) => {
      calls.push(`${name}:undo:${input.id ?? "next"}`);
      return outcome("undone", input.id);
    },
    redoStep: async (input) => {
      calls.push(`${name}:redo:${input.id ?? "next"}`);
      return outcome("redone", input.id);
    },
  };
}

describe("createUndoManager", () => {
  it("undoes the newest step across the planner and Collections", async () => {
    const calls: string[] = [];
    const planner = {
      ...EMPTY,
      undo: step("planner", "turn:ada:1", "2026-11-30T09:00:00.000Z"),
      undoAt: "2026-11-30T09:00:00.000Z",
    };
    const collections = {
      ...EMPTY,
      undo: step("collections", "c1", "2026-11-30T09:05:00.000Z"),
      undoAt: "2026-11-30T09:05:00.000Z",
    };
    const manager = createUndoManager(() => ({
      planner: port(planner, calls, "planner"),
      collections: port(collections, calls, "collections"),
    }));
    await manager.run("undo");
    expect(calls).toEqual(["collections:undo:c1"]);
  });

  it("does not redo a step a newer edit elsewhere overtook", async () => {
    const calls: string[] = [];
    const planner = {
      ...EMPTY,
      redo: step("planner", "p1", "2026-11-30T09:00:00.000Z"),
      redoAt: "2026-11-30T09:01:00.000Z",
    };
    const collections = { ...EMPTY, lastChangeAt: "2026-11-30T09:02:00.000Z" };
    const manager = createUndoManager(() => ({
      planner: port(planner, calls, "planner"),
      collections: port(collections, calls, "collections"),
    }));
    await manager.run("redo");
    // Nothing to pick: the planner is asked anyway, so it can say why ("nothing to redo").
    expect(calls).toEqual(["planner:redo:next"]);
  });

  it("runs fast presses one after another and reports each outcome", async () => {
    const calls: string[] = [];
    const outcomes: string[] = [];
    let n = 0;
    const planner: UndoSourcePort = {
      undoState: async () => ({ ...EMPTY, undo: step("planner", `s${++n}`, "2026-11-30T09:00:00.000Z") }),
      undoStep: async (input) => {
        calls.push(input.id ?? "");
        return { status: "undone", step: step("planner", input.id ?? "", ""), keptSync: [] };
      },
      redoStep: async () => ({ status: "refused", reason: "nothing", message: "", keptSync: [] }),
    };
    const manager = createUndoManager(
      () => ({ planner }),
      (outcome) => outcomes.push(outcome.status),
    );
    await Promise.all([manager.run("undo"), manager.run("undo"), manager.run("undo")]);
    expect(calls).toEqual(["s1", "s2", "s3"]);
    expect(outcomes).toEqual(["undone", "undone", "undone"]);
  });
});

/** jsdom has no editing commands: a stand-in for whether the field has typing to undo. */
function commandEnabled() {
  let enabled = false;
  Object.defineProperty(document, "queryCommandEnabled", { value: () => enabled, configurable: true });
  return {
    set: (next: boolean) => {
      enabled = next;
    },
  };
}

describe("installUndoKeys", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
  });

  const press = (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };

  it("takes ⌘Z and ⇧⌘Z outside text fields", () => {
    const run = vi.fn();
    cleanup = installUndoKeys({ enabled: () => true, run });
    const event = press(document.body, { metaKey: true });
    press(document.body, { metaKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(run.mock.calls).toEqual([["undo"], ["redo"]]);
  });

  it("leaves ⌘Z to a text field that has typing to undo, and takes it when the field has none", () => {
    const run = vi.fn();
    const can = commandEnabled();
    cleanup = installUndoKeys({ enabled: () => true, run });
    const input = document.createElement("input");
    document.body.append(input);
    can.set(true);
    expect(press(input, { metaKey: true }).defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
    can.set(false);
    expect(press(input, { metaKey: true }).defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledWith("undo");
  });

  it("lets page-local undo (the workflow canvas) go first, and stays native when off", () => {
    const run = vi.fn();
    let enabled = true;
    cleanup = installUndoKeys({ enabled: () => enabled, run });
    const canvas = document.createElement("div");
    document.body.append(canvas);
    canvas.addEventListener("keydown", (event) => event.preventDefault());
    press(canvas, { metaKey: true });
    expect(run).not.toHaveBeenCalled();
    enabled = false;
    press(document.body, { metaKey: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("routes Edit › Undo from the menu: typing first, then the app's undo", () => {
    const run = vi.fn();
    let menu: ((command: "undo" | "redo") => void) | undefined;
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    const can = commandEnabled();
    cleanup = installUndoKeys({
      enabled: () => true,
      run,
      onMenuCommand: (listener) => {
        menu = listener;
        return () => undefined;
      },
    });
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    can.set(true);
    menu?.("undo");
    expect(exec).toHaveBeenCalledWith("undo");
    expect(run).not.toHaveBeenCalled();
    field.blur();
    can.set(false);
    menu?.("redo");
    expect(run).toHaveBeenCalledWith("redo");
    // A key a page-local handler took (a note's editor) is not undone again by the menu item it triggers.
    const editor = document.createElement("div");
    document.body.append(editor);
    editor.addEventListener("keydown", (event) => event.preventDefault());
    press(editor, { metaKey: true });
    const before = run.mock.calls.length;
    menu?.("undo");
    expect(run.mock.calls.length).toBe(before);
    // Menu clicks right after each other all count (only a key press the page handled is skipped).
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 1_000);
    menu?.("undo");
    expect(run).toHaveBeenLastCalledWith("undo");
    vi.useRealTimers();
  });
});

// @vitest-environment node
// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher's pure rules (tabs, Esc order, the
// capture line through the `/task` parser, pickers, hotkeys, the window's place), its backend (Ask to the best-fit
// bot, the answer, the Notes tab) and the `open_launcher` tool.
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor } from "@openbot/contracts/planner";
import {
  isLauncherHotkey,
  isLauncherOpenItem,
  LAUNCHER_ASK_MARKER,
  type LauncherAskAnswer,
  launcherAccelerator,
  launcherApplyPick,
  launcherCapture,
  launcherCaptureTokens,
  launcherEscapeLayer,
  launcherHotkeyText,
  launcherPickerQuery,
  launcherStepTab,
  launcherTakesFocus,
  launcherWindowBounds,
} from "@openbot/contracts/planner-launcher";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForkLauncherHook } from "../fork-hub";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { PlannerLauncher } from "./planner-launcher";
import { handlePlannerLauncherTool, PLANNER_LAUNCHER_TOOL_DEFINITIONS } from "./planner-launcher-tools";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const USER: PlannerActor = { kind: "user" };
const TODAY = "2026-11-30"; // a Monday
const DAY = "2026-12-03";

describe("launcher rules", () => {
  it("Tab and ⇧Tab step through the seven tabs and wrap", () => {
    expect(launcherStepTab("search", 1)).toBe("today");
    expect(launcherStepTab("ask", 1)).toBe("search");
    expect(launcherStepTab("search", -1)).toBe("ask");
  });

  it("Esc closes the picker, then the actions, then the panel", () => {
    expect(launcherEscapeLayer({ picker: true, actions: true })).toBe("picker");
    expect(launcherEscapeLayer({ picker: false, actions: true })).toBe("actions");
    expect(launcherEscapeLayer({ picker: false, actions: false })).toBe("panel");
  });

  it("only the hotkey takes the focus", () => {
    expect(launcherTakesFocus("hotkey")).toBe(true);
    expect(launcherTakesFocus("agent")).toBe(false);
    expect(launcherTakesFocus("app")).toBe(false);
  });

  it("the Calendar tab's line makes a task on the picked day; a typed date wins", () => {
    const made = launcherCapture({ tab: "calendar", text: "Buy flowers #home !high", today: TODAY, day: DAY });
    expect(made).toMatchObject({ entity: "task", title: "Buy flowers", date: DAY });
    expect(made?.op).toMatchObject({
      kind: "create",
      entity: "task",
      item: { title: "Buy flowers", due: { date: DAY }, tags: ["home"], priority: 3, source: "launcher" },
    });
    expect(launcherCapture({ tab: "calendar", text: "Call mum @friday", today: TODAY, day: DAY })?.date).toBe(
      "2026-12-04",
    );
    const timed = launcherCapture({ tab: "calendar", text: "Call mum at 3pm", today: TODAY, day: DAY });
    expect(timed?.op).toMatchObject({ item: { due: { date: DAY, time: "15:00" } } });
  });

  it("Today, Tasks, Events and Notes make their own items", () => {
    expect(launcherCapture({ tab: "today", text: "Water plants", today: TODAY, day: DAY })?.date).toBe(TODAY);
    expect(launcherCapture({ tab: "tasks", text: "Someday maybe", today: TODAY, day: DAY })?.op).toMatchObject({
      item: { status: "inbox" },
    });
    expect(launcherCapture({ tab: "events", text: "Dinner with Pete 7pm", today: TODAY, day: DAY })?.op).toMatchObject({
      entity: "event",
      item: { title: "Dinner with Pete", start: `${DAY}T19:00`, end: `${DAY}T20:00`, allDay: false },
    });
    expect(launcherCapture({ tab: "events", text: "Holiday", today: TODAY, day: DAY })?.op).toMatchObject({
      item: { start: `${DAY}T00:00`, end: `${DAY}T23:59`, allDay: true },
    });
    expect(launcherCapture({ tab: "notes", text: "App ideas #later", today: TODAY, day: DAY })?.op).toMatchObject({
      entity: "note",
      item: { title: "App ideas #later" },
    });
    expect(launcherCapture({ tab: "search", text: "x", today: TODAY, day: DAY })).toBeNull();
    expect(launcherCapture({ tab: "ask", text: "x", today: TODAY, day: DAY })).toBeNull();
    expect(launcherCapture({ tab: "today", text: "  ", today: TODAY, day: DAY })).toBeNull();
  });

  it("a date word is a token the moment it is complete (the chip)", () => {
    expect(launcherCaptureTokens("today", "Call the dentist tomorr", TODAY)).toEqual([]);
    expect(launcherCaptureTokens("today", "Call the dentist tomorrow", TODAY)).toMatchObject([
      { kind: "date", text: "tomorrow" },
    ]);
    expect(launcherCaptureTokens("ask", "plan tomorrow", TODAY)).toEqual([]);
  });

  it("@, # and ! before the caret open their pickers; a pick replaces the typed part", () => {
    expect(launcherPickerQuery("Water @tom", 10)).toEqual({ kind: "date", start: 6, filter: "tom" });
    expect(launcherPickerQuery("Fix #fi", 7)).toEqual({ kind: "tag", start: 4, filter: "fi" });
    expect(launcherPickerQuery("Fix !", 5)).toEqual({ kind: "priority", start: 4, filter: "" });
    expect(launcherPickerQuery("mail a@b", 8)).toBeNull();
    expect(launcherPickerQuery("Water @tom now", 14)).toBeNull();
    const query = launcherPickerQuery("Water @tom", 10);
    expect(query && launcherApplyPick("Water @tom", query, "@tomorrow")).toEqual({
      text: "Water @tomorrow ",
      caret: 16,
    });
  });

  it("hotkeys: valid chords, accelerators and how they read", () => {
    const optionSpace = { code: "Space", alt: true, ctrl: false, shift: false, meta: false };
    expect(isLauncherHotkey(optionSpace)).toBe(true);
    expect(isLauncherHotkey({ ...optionSpace, alt: false })).toBe(false);
    expect(isLauncherHotkey({ ...optionSpace, alt: false, shift: true })).toBe(false);
    expect(isLauncherHotkey({ ...optionSpace, alt: false, code: "F19" })).toBe(true);
    expect(launcherAccelerator(optionSpace)).toBe("Alt+Space");
    expect(launcherAccelerator({ ...optionSpace, meta: true, shift: true, code: "KeyK" })).toBe("Command+Alt+Shift+K");
    expect(launcherHotkeyText(optionSpace, true)).toBe("⌥Space");
    expect(launcherHotkeyText(optionSpace, false)).toBe("Alt+Space");
  });

  it("checks what the launcher may open", () => {
    expect(isLauncherOpenItem({ kind: "event", id: "e1", date: "2026-12-03" })).toBe(true);
    expect(isLauncherOpenItem({ kind: "event", id: "e1" })).toBe(false);
    expect(isLauncherOpenItem({ kind: "page", page: "settings" })).toBe(false);
    expect(isLauncherOpenItem({ kind: "task", id: "a b" })).toBe(false);
  });

  it("places the window centred, a fifth down the work area, inside small screens", () => {
    expect(launcherWindowBounds({ x: 1512, y: 0, width: 2560, height: 1415 }, 300)).toEqual({
      x: 1512 + Math.round((2560 - 688) / 2),
      y: Math.round(1415 * 0.18),
      width: 688,
      height: 300,
    });
    const small = launcherWindowBounds({ x: 0, y: 0, width: 600, height: 400 }, 900);
    expect(small.width).toBe(600);
    expect(small.y + small.height).toBeLessThanOrEqual(400);
  });
});

/* ---------------------------------------------------------------- backend */

const AGENTS = [
  { id: "lead", name: "Atlas", title: "Team lead", description: "Plans the week and the calendar." },
  { id: "editor", name: "Nova", title: "Video editor", description: "Cuts film and exports video." },
];

let db: DatabaseSync;
let planner: PlannerStore;
let answers: LauncherAskAnswer[];
let runs: { agentId: string; title: string; brief: string }[];
let launcher: PlannerLauncher;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  let tick = 0;
  planner = new PlannerStore({
    db: () => db,
    changed: () => undefined,
    now: () => new Date(Date.UTC(2026, 10, 30, 9, 0, tick++)),
  });
  answers = [];
  runs = [];
  launcher = new PlannerLauncher({
    db: () => db,
    agents: () => AGENTS,
    startRun: async (input) => {
      runs.push(input);
      return { agentTaskId: `task-${runs.length}` };
    },
    answered: (answer) => answers.push(answer),
    today: () => TODAY,
  });
});

afterEach(() => db.close());

describe("Ask", () => {
  it("goes to the best-fit bot by default, or to the bot the user picks", () => {
    expect(launcher.pick("export the video for the client")).toMatchObject({ agentId: "editor", auto: true });
    expect(launcher.pick("what is on my calendar this week")).toMatchObject({ agentId: "lead", auto: true });
    expect(launcher.pick("hello there")).toMatchObject({ agentId: "lead", auto: true });
    expect(launcher.pick("anything", "editor")).toMatchObject({ agentId: "editor", auto: false });
    expect(launcher.pick("anything", "gone")).toBeNull();
  });

  it("starts the bot's side thread with the brief, and the turn's answer comes back once", async () => {
    const started = await launcher.ask({ question: "plan my week on the calendar" });
    expect(started).toMatchObject({ agentId: "lead", name: "Atlas", agentTaskId: "task-1" });
    expect(runs[0]?.brief.startsWith(LAUNCHER_ASK_MARKER)).toBe(true);
    expect(runs[0]?.brief).toContain("openbot-planner");
    expect(launcher.turnEnded("other-task", "completed", () => "x")).toBe(false);
    expect(launcher.turnEnded("task-1", "completed", () => "Here is your week.")).toBe(true);
    expect(answers).toEqual([{ askId: started.askId, status: "completed", text: "Here is your week." }]);
    expect(launcher.turnEnded("task-1", "completed", () => "again")).toBe(false);
  });

  it("a failed turn or an empty answer fails the ask", async () => {
    const one = await launcher.ask({ question: "a" });
    launcher.turnEnded(one.agentTaskId, "failed", () => null);
    const two = await launcher.ask({ question: "b" });
    launcher.turnEnded(two.agentTaskId, "completed", () => "  ");
    expect(answers.map((answer) => answer.status)).toEqual(["failed", "failed"]);
  });

  it("refuses an empty question", async () => {
    await expect(launcher.ask({ question: "  " })).rejects.toThrow();
  });
});

describe("Notes tab", () => {
  it("lists the most recently changed notes first, without trashed ones", () => {
    const ids: string[] = [];
    for (const title of ["Old", "Middle", "New"]) {
      const result = planner.apply({ kind: "create", entity: "note", item: { title, bodyMd: "" } }, USER);
      if (result.status === "applied") ids.push(result.refs[0]?.id ?? "");
    }
    planner.apply({ kind: "trash", entity: "note", ids: [ids[1] ?? ""] }, USER);
    expect(launcher.recentNotes().map((note) => note.title)).toEqual(["New", "Old"]);
  });

  it("reads 20 of 5,000 notes quickly", () => {
    const ops = Array.from({ length: 5_000 }, (_, index) => ({
      kind: "create" as const,
      entity: "note" as const,
      item: { title: `Note ${index}`, bodyMd: "" },
    }));
    for (let start = 0; start < ops.length; start += 500)
      planner.apply({ kind: "batch", ops: ops.slice(start, start + 500) }, USER);
    const started = performance.now();
    expect(launcher.recentNotes()).toHaveLength(20);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("open_launcher", () => {
  const run = (args: unknown, hook: ForkLauncherHook | null) =>
    Effect.runPromise(handlePlannerLauncherTool("open_launcher", args, { launcher: hook }));

  it("is one deferred tool that opens the asked tab without the focus", async () => {
    expect(PLANNER_LAUNCHER_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual(["open_launcher"]);
    const open = vi.fn(async () => true);
    const reply = await run({ tab: "calendar", query: "dentist" }, { open, answer: vi.fn() });
    expect(open).toHaveBeenCalledWith({ tab: "calendar", query: "dentist" });
    expect(reply?.success).toBe(true);
    expect(JSON.stringify(reply)).toContain("plan_agenda");
  });

  it("refuses a bad tab and says when there is no launcher", async () => {
    expect((await run({ tab: "settings" }, { open: vi.fn(async () => true), answer: vi.fn() }))?.success).toBe(false);
    expect((await run({ tab: "today" }, null))?.success).toBe(false);
  });

  it("is not another tool's", async () => {
    expect(await Effect.runPromise(handlePlannerLauncherTool("plan_agenda", {}, { launcher: null }))).toBeNull();
  });
});

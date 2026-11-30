// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor } from "@openbot/contracts/planner";
import { formatMagicValue, magicCalculate, magicGhostInsert } from "@openbot/contracts/planner-magic-calc";
import { fakeMagicReply } from "@openbot/contracts/planner-magic-fake";
import {
  defaultNoteMagic,
  magicAnswerFromModel,
  magicChipText,
  magicConfigKey,
  magicDocLines,
  magicGoal,
  magicLineHash,
  magicTotals,
} from "@openbot/contracts/planner-magic-lines";
import { serializeNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { buildMagicPrompt, MagicLines } from "./magic-lines";
import { handlePlannerMagicTool } from "./planner-magic-tools";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const USER: PlannerActor = { kind: "user" };
const TODAY = "2026-11-23";
const ctx = { today: TODAY };

function body(lines: readonly string[]): string {
  return serializeNoteMarkdown(
    lines.map((line) => ({ type: "paragraph", indent: 0, content: line ? [{ type: "text", text: line }] : [] })),
  );
}

describe("Magic Lines calculator (no AI)", () => {
  it("answers 25*18+120 = with a ghost 570 that Tab writes as text", () => {
    const outcome = magicCalculate("25*18+120 =", ctx);
    expect(outcome).toMatchObject({ kind: "ghost", text: "570", value: 570 });
    if (outcome?.kind !== "ghost") throw new Error("no ghost");
    expect(`25*18+120 =${magicGhostInsert("25*18+120 =", outcome)}`).toBe("25*18+120 = 570");
    expect(magicCalculate("25*18+120 = 570", ctx)).toEqual({ kind: "done" });
    expect(magicCalculate("25*18+120", ctx)).toMatchObject({ kind: "result", text: "570" });
  });

  it("handles percentages, units, money, dates and durations", () => {
    expect(magicCalculate("250 + 15%", ctx)).toMatchObject({ text: "287.5" });
    expect(magicCalculate("15% of 80", ctx)).toMatchObject({ text: "12" });
    expect(magicCalculate("5 km in miles", ctx)).toMatchObject({ text: "3.11 mi" });
    expect(magicCalculate("2 cups in ml", ctx)).toMatchObject({ text: "480 ml" });
    expect(magicCalculate("70 F in C", ctx)).toMatchObject({ text: "21.11 °C" });
    const rates = { date: TODAY, perUsd: { USD: 1, EUR: 0.9 } };
    expect(magicCalculate("90 EUR in USD", { ...ctx, rates })).toMatchObject({ text: "100 USD", unit: "USD" });
    // Built-in rates (offline): an estimate.
    expect(magicCalculate("120 euro in usd", ctx)).toMatchObject({ unit: "USD", estimate: true });
    expect(magicCalculate("today + 10 days", ctx)).toMatchObject({ text: "Thu, Dec 3" });
    expect(magicCalculate("friday + 3 weeks", ctx)).toMatchObject({ text: "Fri, Dec 18" });
    expect(magicCalculate("2026-12-24 - today", ctx)).toMatchObject({ text: "31 days" });
    expect(magicCalculate("2 h 30 min + 45 min", ctx)).toMatchObject({ text: "3 h 15 min", value: 195, unit: "min" });
    expect(magicCalculate("12*450+400", ctx)).toMatchObject({ text: "5 800" });
  });

  it("leaves lines that are not a whole calculation to the AI", () => {
    for (const line of [
      "2 eggs and a slice of toast",
      "50 usd gas",
      "45 min meeting",
      "2026",
      "call Peter by Friday 2pm",
    ])
      expect(magicCalculate(line, ctx)).toBeNull();
    expect(magicCalculate("12*", ctx)).toEqual({ kind: "partial" });
  });
});

describe("Magic Lines answers and totals", () => {
  it("turns the bot's raw answers into gutter text, by level", () => {
    const kcal = magicAnswerFromModel({ kind: "value", value: 280, unit: "kcal", estimate: true }, "normal");
    expect(kcal).toMatchObject({ text: "~280 kcal", value: 280, unit: "kcal", estimate: true });
    expect(magicAnswerFromModel({ kind: "value", value: -50, unit: "usd", estimate: false }, "normal")).toMatchObject({
      text: "-50 $",
      unit: "USD",
    });
    expect(magicAnswerFromModel({ kind: "value", value: 2, unit: "hours", estimate: false }, "normal")).toMatchObject({
      text: "120 min",
      value: 120,
    });
    // A tip is Active only; Quiet shows nothing from the bot.
    expect(magicAnswerFromModel({ kind: "note", text: "Open till 6" }, "normal")).toBeNull();
    expect(magicAnswerFromModel({ kind: "note", text: "Open till 6" }, "active")).toMatchObject({ kind: "note" });
    expect(magicAnswerFromModel({ kind: "value", value: 1, unit: "kcal" }, "quiet")).toBeNull();
    const task = magicAnswerFromModel({ kind: "task", title: "Buy a gift", date: "2026-11-24" }, "normal");
    expect(task && magicChipText(task, TODAY)).toBe("→ Task · tomorrow");
    const event = magicAnswerFromModel(
      { kind: "event", title: "Call Peter", date: "2026-11-27", time: "14:00" },
      "normal",
    );
    expect(event && magicChipText(event, TODAY)).toBe("→ Event · Friday 14:00");
  });

  it("adds up per unit in the app, with sections from labels and headings", () => {
    expect(
      magicTotals([
        { value: 280, unit: "kcal" },
        { value: 95, unit: "kcal" },
        { value: -50, unit: "USD" },
        { value: 4500, unit: "USD" },
        { value: 5800 },
      ]),
    ).toEqual([
      { unit: "kcal", total: 375, count: 2 },
      { unit: "USD", total: 4450, count: 2 },
      { unit: null, total: 5800, count: 1 },
    ]);
    expect(formatMagicValue(165, "min", false, true)).toBe("2 h 45 min");
    const lines = magicDocLines([
      { type: "paragraph", text: "Breakfast:" },
      { type: "paragraph", text: "2 eggs" },
      { type: "paragraph", text: "" },
      { type: "paragraph", text: "free line" },
      { type: "heading", text: "Trip" },
      { type: "paragraph", text: "Expenses:" },
      { type: "paragraph", text: "50 usd gas" },
    ]);
    expect(lines.map((line) => [line.role, line.section])).toEqual([
      ["label", "Breakfast"],
      ["text", "Breakfast"],
      ["empty", ""],
      ["text", ""],
      ["heading", "Trip"],
      ["label", "Expenses"],
      ["text", "Expenses"],
    ]);
    expect(magicGoal("Calorie log, daily goal 2000 kcal")).toEqual({ value: 2000, unit: "kcal" });
  });
});

describe("Magic Lines engine", () => {
  let db: DatabaseSync;
  let planner: PlannerStore;
  let root: string;
  let calls: string[];
  let failNext: boolean;
  let engine: MagicLines;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    migrateOpenBotDatabase(db, { appliedAt: "2026-11-23T00:00:00.000Z" });
    applyPlannerSchema(db, "2026-11-23T00:00:00.000Z");
    planner = new PlannerStore({ db: () => db, changed: () => undefined });
    root = mkdtempSync(join(tmpdir(), "magic-lines-"));
    calls = [];
    failNext = false;
    engine = new MagicLines({
      planner: () => planner,
      db: () => db,
      agents: () => [
        { id: "bot-chef", name: "Chef", title: "Nutrition coach", description: "Calories, meals and diet" },
        { id: "bot-books", name: "Ledger", title: "Bookkeeper", description: "Budget, expenses, invoices" },
      ],
      // The fake provider: the same JSON the real bot is asked for, made from the prompt.
      generate: async ({ agentId, prompt }) => {
        calls.push(agentId);
        if (failNext) throw new Error("offline");
        return fakeMagicReply(prompt);
      },
      root: () => root,
      today: () => TODAY,
    });
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const note = (lines: readonly string[], magic = defaultNoteMagic("calories")) => {
    planner.apply(
      { kind: "create", entity: "note", item: { id: "n1", title: "Food", bodyMd: body(lines), magic } },
      USER,
    );
    return magic;
  };

  const ask = (magic: ReturnType<typeof defaultNoteMagic>, texts: readonly string[], section = "breakfast") =>
    engine.ask({
      noteId: "n1",
      lines: texts.map((text, index) => ({
        id: `l${index}`,
        hash: magicLineHash(magicConfigKey(magic), section, text),
        text,
        section,
      })),
    });

  it("Calories over 3 lines: ~kcal answers from the best-fit bot, one call, then the cache", async () => {
    const magic = note(["breakfast:", "2 eggs and a slice of toast", "1 apple", "2 cup coffees"]);
    const first = await ask(magic, ["2 eggs and a slice of toast", "1 apple", "2 cup coffees"]);
    expect(first.status).toBe("answered");
    expect(first.botId).toBe("bot-chef");
    expect(Object.values(first.answers).map((answer) => answer?.text)).toEqual(["~236 kcal", "~95 kcal", "~20 kcal"]);
    const total = magicTotals(
      Object.values(first.answers).flatMap((answer) =>
        answer?.value !== undefined ? [{ value: answer.value, unit: answer.unit }] : [],
      ),
    );
    expect(total).toEqual([{ unit: "kcal", total: 351, count: 3 }]);
    expect(calls).toEqual(["bot-chef"]);
    // Only changed lines are asked again: unchanged ones come from the cache by hash.
    const again = await ask(magic, ["2 eggs and a slice of toast", "1 apple", "1 banana"]);
    expect(again.answers.l2?.text).toBe("~105 kcal");
    expect(calls).toHaveLength(2);
    const third = await ask(magic, ["2 eggs and a slice of toast", "1 apple"]);
    expect(third.answers.l0?.text).toBe("~236 kcal");
    expect(calls).toHaveLength(2);
  });

  it("Quiet makes no AI call, a note off makes none, the budget stops them, a failure costs nothing", async () => {
    const quiet = note(["2 eggs"], { ...defaultNoteMagic("calories"), level: "quiet" });
    expect((await ask(quiet, ["2 eggs"])).status).toBe("quiet");
    planner.apply({ kind: "update", entity: "note", id: "n1", patch: { magic: { ...quiet, enabled: false } } }, USER);
    expect((await ask(quiet, ["2 eggs"])).status).toBe("off");
    expect(calls).toHaveLength(0);
    const normal = { ...quiet, level: "normal" as const, enabled: true };
    planner.apply({ kind: "update", entity: "note", id: "n1", patch: { magic: normal } }, USER);
    failNext = true;
    expect((await ask(normal, ["2 eggs"])).status).toBe("failed");
    expect(engine.callsLeft("n1")).toBe(150);
    failNext = false;
    engine.setSettings({ everywhere: false, callsPerNoteDay: 1 });
    expect((await ask(normal, ["2 eggs"])).status).toBe("answered");
    expect((await ask(normal, ["1 apple"])).status).toBe("budget");
    expect(calls).toHaveLength(2);
  });

  it("keeps a value the user typed: the bot never overwrites it", async () => {
    const magic = note(["2 eggs"]);
    const hash = magicLineHash(magicConfigKey(magic), "breakfast", "2 eggs");
    engine.store("n1", [
      { hash, answer: { kind: "value", source: "user", value: 200, unit: "kcal", text: "200 kcal" } },
    ]);
    const result = await engine.ask({ noteId: "n1", force: true, lines: [{ id: "a", hash, text: "2 eggs" }] });
    expect(result.answers.a?.source).toBe("ai");
    expect(engine.cached("n1", [hash])[0]?.answer).toMatchObject({ source: "user", value: 200 });
  });

  it("presets are prompt files; an agent's edit is a suggestion the user applies", () => {
    expect(engine.presets()).toHaveLength(13);
    engine.savePreset("calories", "Calorie log, daily goal 1800 kcal.", USER);
    expect(readFileSync(join(root, "presets", "calories.md"), "utf8")).toContain("1800");
    expect(engine.presets().find((preset) => preset.id === "calories")).toMatchObject({ edited: true });
    engine.savePreset("budget", "Budget in EUR.", { kind: "agent", agentId: "bot-books" });
    const waiting = engine.presets().find((preset) => preset.id === "budget");
    expect(waiting?.edited).toBe(false);
    expect(waiting?.suggestion).toMatchObject({ prompt: "Budget in EUR.", agentId: "bot-books" });
    engine.decidePreset("budget", true);
    expect(engine.presets().find((preset) => preset.id === "budget")).toMatchObject({
      prompt: "Budget in EUR.",
      edited: true,
    });
    engine.savePreset("calories", null, USER);
    expect(engine.presets().find((preset) => preset.id === "calories")?.edited).toBe(false);
  });

  it("asks with the note's instructions, level, sections and today's date", () => {
    const prompt = buildMagicPrompt({
      magic: defaultNoteMagic("budget"),
      noteTitle: "Money",
      today: TODAY,
      lines: [{ id: "1", hash: "h", text: "50 usd gas", section: "Expenses" }],
    });
    expect(prompt).toContain("monthly budget 2000 USD");
    expect(prompt).toContain("Today is Monday, 2026-11-23");
    expect(prompt).toContain('"section":"Expenses"');
  });

  // biome-ignore lint/suspicious/noExplicitAny: tool replies are JSON
  async function tool(name: string, args: unknown, agentId = "bot-chef"): Promise<any> {
    const result = await Effect.runPromise(
      handlePlannerMagicTool(name, args, {
        planner,
        magic: engine,
        agentId,
        threadId: `thread-${agentId}`,
        turnId: `turn-${calls.length}-${Math.random()}`,
        timezone: "UTC",
        redact: (text) => text,
      }),
    );
    if (!result) throw new Error("not a Magic Lines tool");
    const text = result.contentItems.map((part) => ("text" in part ? part.text : "")).join("");
    if (!result.success) throw new Error(text);
    return JSON.parse(text);
  }

  it("plan_line_answers: the user's answers and the app-computed total; refresh asks once", async () => {
    note(["breakfast:", "2 eggs and a slice of toast", "1 apple", "2 cup coffees", "", "12*450+400"]);
    const before = await tool("plan_line_answers", { noteId: "n1" });
    expect(before.lines).toEqual([expect.objectContaining({ line: 6, answer: "= 5 800", source: "calc" })]);
    const after = await tool("plan_line_answers", { noteId: "n1", refresh: true });
    expect(after.lines.map((line: { answer: string }) => line.answer)).toEqual([
      "~236 kcal",
      "~95 kcal",
      "~20 kcal",
      "= 5 800",
    ]);
    expect(after.totals).toEqual([
      expect.objectContaining({ unit: "kcal", total: 351, lines: 3 }),
      expect.objectContaining({ unit: null, total: 5800 }),
    ]);
    expect(calls).toHaveLength(1);
  });

  it("plan_magic_lines asks for the user's note, works on the agent's own; plan_line_answer suggests", async () => {
    note(["2 eggs"]);
    const pending = await tool("plan_magic_lines", { noteId: "n1", preset: "budget", level: "active" });
    expect(pending.status).toBe("pending");
    expect(planner.note({ id: "n1" })?.magic?.preset).toBe("calories");
    const suggested = await tool("plan_line_answer", { noteId: "n1", line: 1, value: 160, unit: "kcal" });
    expect(suggested).toMatchObject({ status: "suggested", answer: "160 kcal" });
    const read = await tool("plan_line_answers", { noteId: "n1" });
    expect(read.lines[0]).toMatchObject({ kind: "suggestion" });
    expect(read.totals).toEqual([]);
    const presets = await tool("plan_magic_presets", {});
    expect(presets).toHaveLength(13);
    expect(await tool("plan_magic_presets", { id: "facts", prompt: "One fact per line." })).toMatchObject({
      status: "suggested",
    });
  });
});

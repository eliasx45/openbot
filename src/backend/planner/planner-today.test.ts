// @vitest-environment node
// Fork (docs/fork/FEATURES.md #151, WP-TODAY): Move all is one undo step, counts match plan_agenda, briefings.
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerOp, PlannerTaskInput } from "@openbot/contracts/planner";
import {
  PLANNER_ITEMS_FENCE,
  parsePlannerItemsBlock,
  plannerCarryOverChips,
  plannerSummaryChips,
} from "@openbot/contracts/planner-today";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";
import { plannerBriefing, plannerCarryOver, plannerWeek } from "./planner-today";
import { handlePlannerTodayTool } from "./planner-today-tools";
import { handlePlannerTool } from "./planner-tools";

const USER: PlannerActor = { kind: "user" };
const PRIORITIES = [0, 1, 2, 3] as const;
const TODAY = "2026-11-29"; // a Sunday
const YESTERDAY = "2026-11-28";

let db: DatabaseSync;
let planner: PlannerStore;
let tick: number;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  tick = 0;
  planner = new PlannerStore({
    db: () => db,
    changed: () => {},
    now: () => new Date(Date.UTC(2026, 10, 29, 9, 0, tick++)),
  });
});

afterEach(() => db.close());

function tasks() {
  return db.prepare("SELECT * FROM planner_tasks ORDER BY task_id").all();
}

function changes(): number {
  return Number(db.prepare("SELECT count(*) AS count FROM planner_changes").get()?.count ?? 0);
}

function create(item: PlannerTaskInput): string {
  const result = planner.apply({ kind: "create", entity: "task", item }, USER);
  if (result.status !== "applied") throw new Error("expected applied");
  return result.refs[0]?.id ?? "";
}

function seed(items: PlannerTaskInput[]): string[] {
  const ops: PlannerOp[] = items.map((item) => ({ kind: "create", entity: "task", item }));
  const ids: string[] = [];
  for (let start = 0; start < ops.length; start += 500) {
    const result = planner.apply({ kind: "batch", ops: ops.slice(start, start + 500) }, USER);
    if (result.status !== "applied") throw new Error("expected applied");
    ids.push(...result.refs.map((ref) => ref.id));
  }
  return ids;
}

function tool(handler: typeof handlePlannerTool, name: string, args: unknown, agentId = "agent-ada") {
  const response = Effect.runSync(
    handler(name, args, {
      planner,
      agentId,
      threadId: `thread-${agentId}`,
      turnId: "turn-1",
      timezone: "UTC",
      redact: (text) => text,
    }),
  );
  const text = response?.contentItems[0]?.type === "inputText" ? response.contentItems[0].text : "{}";
  return { success: response?.success === true, json: JSON.parse(text) };
}

describe("Move all to today (plan_carry_over)", () => {
  it("moves every open task from yesterday and before as one change, keeps times, and one undo restores all", () => {
    const a = create({ title: "Pick up dry cleaning", due: { date: YESTERDAY } });
    const b = create({ title: "Send the Q3 report", due: { date: YESTERDAY, time: "15:00" }, priority: 3 });
    const c = create({ title: "Older", due: { date: "2026-11-20" } });
    const done = create({ title: "Done already", due: { date: YESTERDAY }, status: "done" });
    const today = create({ title: "Today's", due: { date: TODAY } });
    const before = tasks();
    const changesBefore = changes();

    const result = plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY });
    expect(result).toMatchObject({ status: "applied", moved: 3 });
    expect(changes()).toBe(changesBefore + 1);
    expect(planner.task(a)?.due).toEqual({ date: TODAY });
    expect(planner.task(b)?.due).toEqual({ date: TODAY, time: "15:00" });
    expect(planner.task(c)?.due).toEqual({ date: TODAY });
    expect(planner.task(done)?.due).toEqual({ date: YESTERDAY });
    expect(planner.task(today)?.due).toEqual({ date: TODAY });

    planner.undo({}, USER);
    expect(tasks()).toEqual(before);
  });

  it("is one journal group for 1,200 tasks with mixed times, undone by one undo", () => {
    const times = [undefined, "09:00", "17:30"];
    seed(
      Array.from({ length: 1_200 }, (_, index) => {
        const time = times[index % 3];
        return { title: `Task ${index}`, due: { date: YESTERDAY, ...(time ? { time } : {}) } };
      }),
    );
    const before = tasks();
    const changesBefore = changes();
    const started = performance.now();
    const result = plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY });
    const took = performance.now() - started;
    expect(result).toMatchObject({ status: "applied", moved: 1_200 });
    expect(changes()).toBe(changesBefore + 1);
    expect(planner.agendaCounts(TODAY, TODAY).due).toBe(1_200);
    expect(planner.agendaCounts(TODAY, TODAY).overdue).toBe(0);
    expect(took).toBeLessThan(5_000);
    planner.undo({}, USER);
    expect(tasks()).toEqual(before);
  });

  it("nests more than 500 moves (one per time of day) in batches that the op schema takes", () => {
    seed(
      Array.from({ length: 1_100 }, (_, index) => ({
        title: `Task ${index}`,
        due: {
          date: YESTERDAY,
          time: `${String(Math.floor(index / 60) % 24).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}`,
        },
      })),
    );
    const before = tasks();
    expect(plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY })).toMatchObject({ moved: 1_100 });
    const [change] = planner.history({ limit: 1 });
    expect(change?.op.kind).toBe("batch");
    if (change?.op.kind !== "batch") return;
    expect(change.op.ops.length).toBeLessThanOrEqual(500);
    expect(change.op.ops.every((inner) => inner.kind === "batch")).toBe(true);
    planner.undo({}, USER);
    expect(tasks()).toEqual(before);
  });

  it("moves only the given ids, only one day without includeEarlier, and to someday", () => {
    const a = create({ title: "A", due: { date: YESTERDAY, time: "08:00" } });
    const b = create({ title: "B", due: { date: YESTERDAY } });
    const old = create({ title: "Old", due: { date: "2026-11-01" } });
    expect(plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY, ids: [a] })).toMatchObject({ moved: 1 });
    expect(planner.task(b)?.due?.date).toBe(YESTERDAY);
    expect(plannerCarryOver(planner, USER, { from: YESTERDAY, to: "someday", includeEarlier: false })).toMatchObject({
      moved: 1,
    });
    expect(planner.task(b)?.due).toEqual({ period: "someday" });
    expect(planner.task(old)?.due?.date).toBe("2026-11-01");
    expect(plannerCarryOver(planner, USER, { from: "2026-11-02", to: TODAY })).toMatchObject({ moved: 1 });
    expect(plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY })).toEqual({ status: "none", moved: 0 });
  });

  it("refuses an id that is not open and due then", () => {
    const later = create({ title: "Later", due: { date: "2026-12-05" } });
    expect(() => plannerCarryOver(planner, USER, { from: YESTERDAY, to: TODAY, ids: [later] })).toThrow(/not an open/u);
  });

  it("an agent's Move all of several tasks waits for approval; approving applies it as one group", () => {
    create({ title: "A", due: { date: YESTERDAY } });
    create({ title: "B", due: { date: YESTERDAY } });
    const reply = tool(handlePlannerTodayTool, "plan_carry_over", { from: YESTERDAY, to: TODAY });
    expect(reply.success).toBe(true);
    expect(reply.json.status).toBe("pending");
    expect(planner.agendaCounts(TODAY, TODAY).due).toBe(0);
    const approved = planner.decide({ proposalId: reply.json.proposalId, approve: true }, USER);
    expect(approved?.status).toBe("applied");
    expect(planner.agendaCounts(TODAY, TODAY).due).toBe(2);
  });
});

describe("counts", () => {
  function day() {
    create({ title: "Pushups", due: { date: TODAY }, repeat: { every: "day", interval: 1 } });
    create({ title: "Review PR", due: { date: TODAY }, priority: 3 });
    create({ title: "Reply to Anna", due: { date: TODAY, time: "16:00" }, priority: 3 });
    create({ title: "Plain", due: { date: TODAY } });
    create({ title: "Done", due: { date: TODAY }, status: "done" });
    create({ title: "Late", due: { date: YESTERDAY }, priority: 3 });
    create({ title: "Later", due: { date: YESTERDAY } });
    create({ title: "Inbox" });
    for (const [title, start, end] of [
      ["Design review", `${TODAY}T10:00`, `${TODAY}T11:00`],
      ["Dinner with Pete", `${TODAY}T19:00`, `${TODAY}T21:00`],
    ] as const)
      planner.apply({ kind: "create", entity: "event", item: { title, start, end } }, USER);
  }

  it("splits due tasks into habits, important and the rest, and counts overdue and events", () => {
    day();
    expect(planner.agendaCounts(TODAY, TODAY)).toEqual({
      due: 4,
      tasks: 1,
      habits: 1,
      important: 2,
      overdue: 2,
      overdueImportant: 1,
      events: 2,
      done: 1,
    });
  });

  it("the summary chips are what plan_agenda returns", () => {
    day();
    const reply = tool(handlePlannerTool, "plan_agenda", { date: TODAY });
    expect(reply.success).toBe(true);
    expect(reply.json.counts).toEqual(planner.agenda({ date: TODAY }).counts);
    expect(reply.json.day).toEqual({ start: "08:00", end: "22:00" });
    expect(plannerSummaryChips(reply.json.counts)).toEqual([
      { kind: "events", count: 2 },
      { kind: "habits", count: 1 },
      { kind: "important", count: 2 },
      { kind: "tasks", count: 1 },
    ]);
    expect(plannerCarryOverChips(reply.json.counts)).toEqual([
      { kind: "important", count: 1 },
      { kind: "tasks", count: 1 },
    ]);
  });

  it("stays exact past the agenda's list cap (5,000 tasks)", () => {
    seed(
      Array.from({ length: 5_000 }, (_, index) => ({
        title: `Task ${index}`,
        due: { date: index % 2 ? TODAY : YESTERDAY },
        priority: PRIORITIES[index % 4] ?? 0,
      })),
    );
    const started = performance.now();
    const agenda = planner.agenda({ date: TODAY });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(agenda.due.length).toBe(200);
    expect(agenda.counts.due).toBe(2_500);
    expect(agenda.counts.important + agenda.counts.tasks).toBe(2_500);
    expect(agenda.counts.overdue).toBe(2_500);
  });

  it("returns the user's day hours with plan_agenda", () => {
    planner.setSettings({ ...planner.settings(), day: { start: "07:00", end: "23:00" } });
    expect(tool(handlePlannerTool, "plan_agenda", {}).json.day).toEqual({ start: "07:00", end: "23:00" });
  });
});

describe("This week", () => {
  it("lists open tasks after the day until Sunday and the undated this-week ones", () => {
    create({ title: "Thu", due: { date: "2026-12-03" } });
    create({ title: "Next Mon", due: { date: "2026-12-07" } });
    create({ title: "This week", due: { period: "week" } });
    create({ title: "Someday", due: { period: "someday" } });
    const week = plannerWeek(planner, "2026-11-30");
    expect(week.from).toBe("2026-12-01");
    expect(week.to).toBe("2026-12-06");
    expect(week.tasks.map((task) => task.title)).toEqual(["Thu", "This week"]);
    expect(week.more).toBe(0);
  });
});

describe("briefings", () => {
  it("morning lists events, today and left-over tasks as item-card blocks", () => {
    const today = create({ title: "Ship", due: { date: TODAY }, priority: 3 });
    const late = create({ title: "Late", due: { date: YESTERDAY } });
    planner.apply(
      { kind: "create", entity: "event", item: { title: "Standup", start: `${TODAY}T09:00`, end: `${TODAY}T09:15` } },
      USER,
    );
    const briefing = plannerBriefing(planner, "morning", TODAY);
    expect(briefing.sections.map((section) => section.key)).toEqual(["events", "today", "overdue"]);
    const blocks = [...briefing.message.matchAll(new RegExp(`\`\`\`${PLANNER_ITEMS_FENCE}\\n(.+)\\n\`\`\``, "gu"))].map(
      (match) => parsePlannerItemsBlock(match[1] ?? ""),
    );
    expect(blocks.map((block) => block?.items.map((item) => item.id))).toEqual([
      [briefing.sections[0]?.items[0]?.id],
      [today],
      [late],
    ]);
    expect(briefing.counts).toEqual(planner.agenda({ date: TODAY }).counts);
  });

  it("evening has done, still open and tomorrow; weekly has done, open and next week", () => {
    create({ title: "Done", due: { date: TODAY }, status: "done" });
    create({ title: "Open", due: { date: TODAY } });
    create({ title: "Tomorrow", due: { date: "2026-11-30" } });
    expect(plannerBriefing(planner, "evening", TODAY).sections.map((section) => section.key)).toEqual([
      "done",
      "open",
      "tomorrow",
    ]);
    expect(plannerBriefing(planner, "weekly", TODAY).sections.map((section) => section.key)).toEqual([
      "done",
      "open",
      "next-week",
    ]);
  });

  it("plan_briefing and plan_briefing_templates answer agents; nothing is written", () => {
    create({ title: "Open", due: { date: TODAY } });
    const before = changes();
    const briefing = tool(handlePlannerTodayTool, "plan_briefing", { kind: "morning" });
    expect(briefing.success).toBe(true);
    expect(briefing.json.message).toContain(PLANNER_ITEMS_FENCE);
    const templates = tool(handlePlannerTodayTool, "plan_briefing_templates", {});
    expect(templates.json.templates.map((template: { kind: string }) => template.kind)).toEqual([
      "morning",
      "evening",
      "weekly",
    ]);
    expect(changes()).toBe(before);
    expect(tool(handlePlannerTodayTool, "plan_briefing", { kind: "noon" }).success).toBe(false);
  });
});

// @vitest-environment node
// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): repeat rules, roll forward, streaks, back-fill,
// undo, the agent tick rule, analytics against a fixture, and 50 habits with two years of history.
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerOp, PlannerRepeatRule, PlannerTask } from "@openbot/contracts/planner";
import {
  habitFirstOccurrence,
  habitNextOccurrence,
  habitOccurrences,
  habitOccursOn,
  habitRepeatPatch,
  habitRuleText,
  habitStats,
  habitWeekday,
} from "@openbot/contracts/planner-habits";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withTransaction } from "../database/sqlite-transaction";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { handlePlannerHabitsTool } from "./planner-habits-tools";
import { readHabitEntries } from "./planner-repeat";
import { applyPlannerSchema } from "./planner-schema";
import { localDayReader } from "./planner-stats";
import { PlannerStore } from "./planner-store";
import { handlePlannerTool } from "./planner-tools";

const USER: PlannerActor = { kind: "user" };
const AGENT: PlannerActor = { kind: "agent", agentId: "agent-ada", threadId: "thread-ada", turnId: "turn-1" };
const WEEKDAYS: PlannerRepeatRule = { every: "week", interval: 1, weekdays: [1, 2, 3, 4, 5], start: "2026-11-02" };

let db: DatabaseSync;
let planner: PlannerStore;
let clock: Date;
let tick: number;

/** The store's clock: a local noon on `date` (the store reads today in this computer's zone). */
function setToday(date: string): void {
  const [year, month, day] = date.split("-").map(Number);
  clock = new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1, 12, 0, 0);
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  tick = 0;
  setToday("2026-11-27");
  planner = new PlannerStore({
    db: () => db,
    changed: () => {},
    now: () => new Date(clock.getTime() + tick++),
  });
});

afterEach(() => db.close());

function apply(op: PlannerOp, actor: PlannerActor = USER) {
  const result = planner.apply(op, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  return result;
}

function createHabit(title: string, rule: PlannerRepeatRule, due: string, extra: Partial<PlannerTask> = {}): string {
  const result = apply({ kind: "create", entity: "task", item: { title, repeat: rule, due: { date: due }, ...extra } });
  const id = result.refs[0]?.id;
  if (!id) throw new Error("no id");
  return id;
}

function task(id: string): PlannerTask {
  const found = planner.task(id);
  if (!found) throw new Error(`no task ${id}`);
  return found;
}

function stats(id: string) {
  const habit = planner.habits({ ids: [id] }).habits[0];
  if (!habit) throw new Error("no habit");
  return habit.stats;
}

function logRows() {
  return db.prepare("SELECT * FROM planner_habit_log ORDER BY task_id, day").all();
}

describe("repeat rules", () => {
  it("knows the days of each kind of rule", () => {
    expect(habitWeekday("2026-11-27")).toBe(5);
    expect(habitNextOccurrence(WEEKDAYS, "2026-11-02", "2026-11-27")).toBe("2026-11-30");
    expect(habitNextOccurrence({ every: "day", interval: 1 }, "2026-11-01", "2026-11-27")).toBe("2026-11-28");
    expect(habitOccurrences({ every: "day", interval: 3 }, "2026-11-01", "2026-11-01", "2026-11-10")).toEqual([
      "2026-11-01",
      "2026-11-04",
      "2026-11-07",
      "2026-11-10",
    ]);
    const custom: PlannerRepeatRule = { every: "week", interval: 1, weekdays: [1, 3, 5] };
    expect(habitOccurrences(custom, "2026-11-02", "2026-11-23", "2026-11-29")).toEqual([
      "2026-11-23",
      "2026-11-25",
      "2026-11-27",
    ]);
    const everyOtherFriday: PlannerRepeatRule = { every: "week", interval: 2, weekdays: [5] };
    expect(habitOccurrences(everyOtherFriday, "2026-11-06", "2026-11-01", "2026-11-30")).toEqual([
      "2026-11-06",
      "2026-11-20",
    ]);
    const monthly: PlannerRepeatRule = { every: "month", interval: 1, monthDay: 31 };
    expect(habitOccurrences(monthly, "2026-01-31", "2026-01-01", "2026-04-30")).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    expect(habitNextOccurrence({ every: "month", interval: 1 }, "2026-01-05", "2026-11-27")).toBe("2026-12-05");
    expect(habitNextOccurrence({ every: "year", interval: 1 }, "2024-03-15", "2026-11-27")).toBe("2027-03-15");
    expect(habitNextOccurrence({ ...WEEKDAYS, until: "2026-11-28" }, "2026-11-02", "2026-11-27")).toBeNull();
    expect(habitOccursOn({ every: "day", interval: 1, weekdays: [0, 6] }, "2026-11-02", "2026-11-29")).toBe(true);
    expect(habitFirstOccurrence(WEEKDAYS, "2026-11-02", "2026-11-28")).toBe("2026-11-30");
  });

  it("words rules the way Woday does", () => {
    const text = (rule: PlannerRepeatRule, anchor = "2026-11-05") => habitRuleText(rule, anchor);
    expect(text({ every: "day", interval: 1 })).toBe("Daily");
    expect(text({ every: "day", interval: 3 })).toBe("Every 3 days");
    expect(text(WEEKDAYS)).toBe("Weekdays");
    expect(text({ every: "week", interval: 1, weekdays: [0, 6] })).toBe("Weekends");
    expect(text({ every: "week", interval: 1, weekdays: [5, 1, 3] })).toBe("Mon, Wed, Fri");
    expect(text({ every: "week", interval: 1 })).toBe("Weekly on Thursday");
    expect(text({ every: "week", interval: 2, weekdays: [5] })).toBe("Every other week on Friday");
    expect(text({ every: "month", interval: 1 })).toBe("Monthly on the 5th");
    expect(text({ every: "month", interval: 1, monthDay: 1 })).toBe("Monthly on the 1st");
    expect(text({ every: "year", interval: 1 }, "2026-03-15")).toBe("Yearly on Mar 15");
  });
});

describe("checking off a habit", () => {
  it("rolls a weekday habit done on Friday to Monday and the streak goes up (§6 row 11 check 1)", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-23");
    for (const day of ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]) {
      setToday(day);
      apply({ kind: "complete", id, done: true });
    }
    setToday("2026-11-27");
    expect(task(id).due?.date).toBe("2026-11-27");
    expect(stats(id).streak).toBe(4);
    apply({ kind: "complete", id, done: true });
    const after = task(id);
    expect(after.due?.date).toBe("2026-11-30");
    expect(after.status).toBe("todo");
    expect(stats(id)).toMatchObject({ streak: 5, best: 5, total: 5, doneToday: true, state: "done" });
    // The weekend does not break it: on Monday the streak is still 5 and the habit is due.
    setToday("2026-11-30");
    expect(stats(id)).toMatchObject({ streak: 5, state: "due" });
  });

  it("keeps the Today summary's habit count working", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-27");
    expect(planner.agendaCounts("2026-11-27", "2026-11-27").habits).toBe(1);
    apply({ kind: "complete", id, done: true });
    expect(planner.agendaCounts("2026-11-27", "2026-11-27").habits).toBe(0);
    expect(planner.agendaCounts("2026-11-30", "2026-11-30").habits).toBe(1);
  });

  it("is one change: one undo puts back the due day and the history", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-27");
    const before = { task: task(id), log: logRows() };
    const done = apply({ kind: "complete", id, done: true });
    expect(logRows()).toHaveLength(1);
    planner.undo({ changeId: done.change.id }, USER);
    expect(task(id)).toEqual(before.task);
    expect(logRows()).toEqual(before.log);
  });

  it("unticks today's check-off and puts the habit back on today", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-27");
    apply({ kind: "complete", id, done: true });
    apply({ kind: "complete", id, done: false });
    expect(task(id).due?.date).toBe("2026-11-27");
    expect(logRows()).toHaveLength(0);
    expect(stats(id).state).toBe("due");
  });

  it("refuses a day that has not come, and counts a late check-off as a new streak", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-30");
    expect(() => planner.apply({ kind: "complete", id, done: true }, USER)).toThrow(/next due on 2026-11-30/u);
    // Done Mon–Thu, Friday's forgotten and ticked on Saturday: it is late, so the streak starts again at 1.
    const late = createHabit("Read", WEEKDAYS, "2026-11-23");
    for (const day of ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]) {
      setToday(day);
      apply({ kind: "complete", id: late, done: true });
    }
    setToday("2026-11-28");
    expect(task(late).due?.date).toBe("2026-11-27");
    expect(stats(late).state).toBe("overdue");
    apply({ kind: "complete", id: late, done: true });
    expect(task(late).due?.date).toBe("2026-11-30");
    expect(readHabitEntries(db, late).at(-1)).toMatchObject({ date: "2026-11-27", late: true });
    expect(stats(late)).toMatchObject({ streak: 1, best: 4 });
  });

  it("logs today when an overdue daily habit is ticked on one of its days", () => {
    const id = createHabit("Water", { every: "day", interval: 1, start: "2026-11-20" }, "2026-11-25");
    apply({ kind: "complete", id, done: true });
    expect(readHabitEntries(db, id).map((entry) => entry.date)).toEqual(["2026-11-27"]);
    expect(task(id).due?.date).toBe("2026-11-28");
  });

  it("completes for good after its last completion", () => {
    const id = createHabit("Course", { every: "day", interval: 1, start: "2026-11-26", count: 2 }, "2026-11-26");
    setToday("2026-11-26");
    apply({ kind: "complete", id, done: true });
    expect(task(id).status).toBe("todo");
    setToday("2026-11-27");
    apply({ kind: "complete", id, done: true });
    expect(task(id).status).toBe("done");
    expect(stats(id).state).toBe("ended");
  });
});

describe("back-filling", () => {
  it("fixes the streak (§6 row 11 check 2)", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-23");
    for (const day of ["2026-11-23", "2026-11-25", "2026-11-26", "2026-11-27"]) {
      setToday(day);
      if (day === "2026-11-25") {
        // Tuesday was missed: the habit is overdue from it, ticking on Wednesday logs Wednesday.
        expect(task(id).due?.date).toBe("2026-11-24");
      }
      apply({ kind: "complete", id, done: true });
    }
    expect(stats(id)).toMatchObject({ streak: 3, best: 3 });
    const fill = apply({ kind: "habit", id, date: "2026-11-24", done: true });
    expect(stats(id)).toMatchObject({ streak: 5, best: 5, total: 5 });
    expect(task(id).due?.date).toBe("2026-11-30");
    planner.undo({ changeId: fill.change.id }, USER);
    expect(stats(id)).toMatchObject({ streak: 3, total: 4 });
    apply({ kind: "habit", id, date: "2026-11-24", done: true });
    // Unticking a day breaks it again, and undo restores it.
    apply({ kind: "habit", id, date: "2026-11-25", done: false });
    expect(stats(id)).toMatchObject({ streak: 2, best: 2 });
    planner.undo({}, USER);
    expect(stats(id).streak).toBe(5);
  });

  it("moves the habit on when the back-filled day is its due day, and refuses tomorrow", () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-26");
    apply({ kind: "habit", id, date: "2026-11-26", done: true });
    expect(task(id).due?.date).toBe("2026-11-27");
    expect(() => planner.apply({ kind: "habit", id, date: "2026-11-28", done: true }, USER)).toThrow(/has not come/u);
    expect(() => planner.apply({ kind: "habit", id: createPlain(), date: "2026-11-26", done: true }, USER)).toThrow(
      /does not repeat/u,
    );
  });
});

function createPlain(): string {
  const result = apply({ kind: "create", entity: "task", item: { title: "Plain", due: { date: "2026-11-27" } } });
  return result.refs[0]?.id ?? "";
}

describe("turning a task into a habit and back", () => {
  it("starts today on its first day, and Stop habit keeps the task", () => {
    const id = createPlain();
    setToday("2026-11-28");
    const patch = habitRepeatPatch(task(id), WEEKDAYS, "2026-11-28");
    expect(patch).toMatchObject({ repeat: { ...WEEKDAYS, start: "2026-11-02" }, due: { date: "2026-11-30" } });
    const fresh = habitRepeatPatch(task(id), { every: "week", interval: 1, weekdays: [1, 4] }, "2026-11-28");
    expect(fresh).toMatchObject({ repeat: { start: "2026-11-28" }, due: { date: "2026-11-30" } });
    apply({ kind: "update", entity: "task", id, patch: fresh });
    expect(planner.habits().habits.map((habit) => habit.task.id)).toEqual([id]);
    apply({ kind: "update", entity: "task", id, patch: habitRepeatPatch(task(id), null, "2026-11-28") });
    expect(task(id).repeat).toBeUndefined();
    expect(task(id).due?.date).toBe("2026-11-30");
    expect(planner.habits().habits).toEqual([]);
    apply({ kind: "complete", id, done: true });
    expect(task(id).status).toBe("done");
  });
});

describe("agents and habits", () => {
  it("waits for approval to tick a habit unless it allows agents; Always allow sets that", () => {
    const owned = createHabit("Stretch", WEEKDAYS, "2026-11-27", { owner: { kind: "agent", agentId: "agent-ada" } });
    const pending = planner.apply({ kind: "complete", id: owned, done: true }, AGENT);
    expect(pending.status).toBe("pending");
    if (pending.status !== "pending") return;
    expect(pending.proposal.reason).toMatch(/Ticking the habit/u);
    planner.decide({ proposalId: pending.proposal.id, approve: true, alwaysAllow: true });
    expect(task(owned).repeat?.habit?.agentCanComplete).toBe(true);
    expect(task(owned).due?.date).toBe("2026-11-30");
    expect(readHabitEntries(db, owned)[0]).toMatchObject({ date: "2026-11-27", agentId: "agent-ada" });
    setToday("2026-11-30");
    expect(planner.apply({ kind: "complete", id: owned, done: true }, AGENT).status).toBe("applied");
    const backfill = planner.apply({ kind: "habit", id: owned, date: "2026-11-26", done: true }, AGENT);
    expect(backfill.status).toBe("applied");
    // A plain task the agent owns still completes without asking (the core rule is unchanged).
    const plain = apply({
      kind: "create",
      entity: "task",
      item: { title: "Ship", owner: { kind: "agent", agentId: "agent-ada" }, autonomy: "owner_may_complete" },
    }).refs[0]?.id;
    expect(planner.apply({ kind: "complete", id: plain ?? "", done: true }, AGENT).status).toBe("applied");
  });

  it("answers the habit tools", async () => {
    const id = createHabit("Stretch", WEEKDAYS, "2026-11-27", { tags: ["health"] });
    const call = async (tool: string, args: unknown) => {
      const handled = await Effect.runPromise(
        handlePlannerHabitsTool(tool, args, {
          planner,
          agentId: "agent-ada",
          threadId: "thread-ada",
          turnId: "turn-1",
          redact: (text) => text,
        }),
      );
      return handled;
    };
    const list = JSON.stringify(await call("plan_list_habits", { tag: "health" }));
    expect(list).toContain("Stretch");
    expect(list).toContain("Weekdays");
    expect(JSON.stringify(await call("plan_stats", { month: "2026-11" }))).toContain("habitRate");
    expect(JSON.stringify(await call("plan_log_habit", { id, date: "2026-11-26" }))).toContain("pending");
    const created = JSON.stringify(
      await call("plan_set_repeat", {
        title: "Gym",
        rule: { every: "week", weekdays: [1, 4], target: 100, remindAt: "07:30" },
      }),
    );
    expect(created).toContain('status\\":\\"done');
    const gym = planner.habits().habits.find((habit) => habit.task.title === "Gym");
    expect(gym?.task.due?.date).toBe("2026-11-30");
    expect(gym?.task.repeat?.habit).toEqual({ target: 100, remindAt: "07:30" });
    expect(JSON.stringify(await call("plan_set_repeat", { id, rule: null }))).toContain("pending");
    expect(await call("plan_unknown", {})).toBeNull();
    // plan_complete_task on a habit is the checkbox: it waits too.
    const core = await Effect.runPromise(
      handlePlannerTool(
        "plan_complete_task",
        { id },
        {
          planner,
          agentId: "agent-ada",
          threadId: null,
          turnId: "turn-2",
          redact: (text) => text,
        },
      ),
    );
    expect(JSON.stringify(core)).toContain("pending");
  });
});

describe("habit stats", () => {
  it("rates this month, draws seven dots and ignores days before the start", () => {
    const rule: PlannerRepeatRule = { every: "day", interval: 1, start: "2026-11-24" };
    const habit = {
      id: "h1",
      title: "Water",
      status: "todo",
      priority: 0,
      tags: [],
      order: 1,
      assignees: [],
      drafts: [],
      owner: { kind: "user" },
      links: [],
      source: "ui",
      createdBy: USER,
      createdAt: "2026-11-24T08:00:00.000Z",
      updatedAt: "2026-11-24T08:00:00.000Z",
      repeat: rule,
      due: { date: "2026-11-27" },
    } satisfies PlannerTask;
    const at = "2026-11-24T09:00:00.000Z";
    const result = habitStats(
      habit,
      [
        { date: "2026-11-24", at },
        { date: "2026-11-26", at },
      ],
      "2026-11-27",
    );
    expect(result.month).toEqual({ done: 2, due: 3, percent: 67 });
    expect(result.dots.map((dot) => dot.state)).toEqual(["off", "off", "off", "done", "missed", "done", "upcoming"]);
    expect(result).toMatchObject({ streak: 1, best: 1, state: "due", rule: "Daily" });
  });
});

describe("analytics", () => {
  it("matches a fixture (§6 row 11 check 3)", () => {
    // Fixture in UTC: October and November 2026, today 2026-11-27.
    const put = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).run(...values);
    type Fields = Partial<Omit<PlannerTask, "drafts">> & { createdAt: string; drafts?: unknown[] };
    const task = (id: string, fields: Fields) =>
      put(
        "INSERT INTO planner_tasks (task_id, title, status, due_date, sort_order, updated_at, item_json) VALUES (?, ?, ?, ?, 1, ?, ?)",
        id,
        fields.title ?? id,
        fields.status ?? "todo",
        fields.due?.date ?? null,
        fields.createdAt,
        JSON.stringify({
          id,
          title: id,
          status: "todo",
          priority: 0,
          tags: [],
          order: 1,
          assignees: [],
          drafts: [],
          owner: { kind: "user" },
          links: [],
          source: "ui",
          createdBy: USER,
          updatedAt: fields.createdAt,
          ...fields,
        }),
      );
    // October: 4 created, 2 completed (1 on time).
    task("o1", {
      createdAt: "2026-10-02T10:00:00.000Z",
      status: "done",
      completedAt: "2026-10-03T10:00:00.000Z",
      due: { date: "2026-10-05" },
    });
    task("o2", {
      createdAt: "2026-10-05T10:00:00.000Z",
      status: "done",
      completedAt: "2026-10-09T10:00:00.000Z",
      due: { date: "2026-10-06" },
    });
    task("o3", { createdAt: "2026-10-10T10:00:00.000Z" });
    task("o4", { createdAt: "2026-10-31T23:30:00.000Z" });
    // November: 6 created, 3 completed (2 with a date, both on time), one completed by an agent.
    task("n1", {
      createdAt: "2026-11-02T08:00:00.000Z",
      status: "done",
      completedAt: "2026-11-03T09:00:00.000Z",
      due: { date: "2026-11-03" },
    });
    task("n2", {
      createdAt: "2026-11-02T09:00:00.000Z",
      status: "done",
      completedAt: "2026-11-03T18:00:00.000Z",
      due: { date: "2026-11-04" },
    });
    task("n3", { createdAt: "2026-11-10T09:00:00.000Z", status: "done", completedAt: "2026-11-12T09:00:00.000Z" });
    task("n4", {
      createdAt: "2026-11-11T09:00:00.000Z",
      drafts: [
        {
          id: "d1",
          taskId: "n4",
          kind: "analysis",
          agentId: "bot-a",
          state: "ready",
          startedAt: "2026-11-11T09:01:00.000Z",
        },
        {
          id: "d2",
          taskId: "n4",
          kind: "draft",
          agentId: "bot-a",
          state: "accepted",
          startedAt: "2026-11-11T10:00:00.000Z",
          finishedAt: "2026-11-12T10:00:00.000Z",
        },
        {
          id: "d3",
          taskId: "n4",
          kind: "draft",
          agentId: "bot-b",
          state: "discarded",
          startedAt: "2026-11-11T10:00:00.000Z",
          finishedAt: "2026-11-12T10:00:00.000Z",
        },
        {
          id: "d4",
          taskId: "n4",
          kind: "draft",
          agentId: "bot-b",
          state: "running",
          startedAt: "2026-11-20T10:00:00.000Z",
        },
        {
          id: "d5",
          taskId: "n4",
          kind: "draft",
          agentId: "bot-b",
          state: "accepted",
          startedAt: "2026-10-20T10:00:00.000Z",
          finishedAt: "2026-10-21T10:00:00.000Z",
        },
      ],
    });
    task("n5", { createdAt: "2026-11-27T07:00:00.000Z" });
    task("n6", {
      createdAt: "2026-11-01T00:00:00.000Z",
      repeat: { every: "day", interval: 1, start: "2026-11-20" },
      due: { date: "2026-11-27" },
    });
    // The habit: due 20–26 Nov (7 days, today not done yet), done on 5; in October nothing (it started later).
    for (const day of ["2026-11-20", "2026-11-21", "2026-11-23", "2026-11-24", "2026-11-26"])
      put(
        "INSERT INTO planner_habit_log (task_id, day, done_at, late) VALUES ('n6', ?, ?, 0)",
        day,
        `${day}T08:00:00.000Z`,
      );
    // Events: 2 in October, 3 in November.
    for (const [id, start] of [
      ["e1", "2026-10-03T10:00"],
      ["e2", "2026-10-20T10:00"],
      ["e3", "2026-11-03T10:00"],
      ["e4", "2026-11-03T15:00"],
      ["e5", "2026-11-25T09:00"],
    ] as const)
      put(
        "INSERT INTO planner_events (event_id, title, start_at, end_at, updated_at, item_json) VALUES (?, ?, ?, ?, ?, '{}')",
        id,
        id,
        start,
        start,
        "2026-10-01T00:00:00.000Z",
      );
    // Notes: 1 in October, 2 in November.
    for (const [id, created] of [
      ["m1", "2026-10-15T10:00:00.000Z"],
      ["m2", "2026-11-15T10:00:00.000Z"],
      ["m3", "2026-11-16T10:00:00.000Z"],
    ] as const)
      put(
        "INSERT INTO planner_notes (note_id, title, updated_at, item_json) VALUES (?, ?, ?, ?)",
        id,
        id,
        created,
        JSON.stringify({ createdAt: created }),
      );
    // Journal: bot-a closed n3 (and an undone close does not count), bot-b ticked the habit once.
    const change = (id: string, agentId: string, at: string, op: PlannerOp, undoneBy: string | null = null) =>
      put(
        "INSERT INTO planner_changes (change_id, at, actor_kind, agent_id, group_id, undoable, undone_by, change_json) VALUES (?, ?, 'agent', ?, ?, 1, ?, ?)",
        id,
        at,
        agentId,
        `g-${id}`,
        undoneBy,
        JSON.stringify({ op }),
      );
    change("c1", "bot-a", "2026-11-12T09:00:00.000Z", { kind: "complete", id: "n3", done: true });
    change("c2", "bot-a", "2026-11-13T09:00:00.000Z", { kind: "complete", id: "n1", done: true }, "c9");
    change("c3", "bot-b", "2026-11-26T08:00:00.000Z", {
      kind: "batch",
      ops: [{ kind: "complete", id: "n6", done: true }],
    });

    const stats = planner.stats({ month: "2026-11" }, "UTC");
    expect(stats.through).toBe("2026-11-27");
    expect(stats.tiles).toEqual([
      { key: "tasksCreated", unit: "count", value: 6, previous: 4, delta: 50 },
      { key: "tasksCompleted", unit: "count", value: 3, previous: 2, delta: 50 },
      { key: "doneOnTime", unit: "percent", value: 100, previous: 50, delta: 100 },
      { key: "events", unit: "count", value: 3, previous: 2, delta: 50 },
      { key: "notesCreated", unit: "count", value: 2, previous: 1, delta: 100 },
      { key: "habitRate", unit: "percent", value: 71, previous: null, delta: null },
    ]);
    const day = (date: string) => stats.days.find((entry) => entry.date === date);
    expect(day("2026-11-03")).toEqual({ date: "2026-11-03", created: 0, completed: 2, habits: 0, events: 2 });
    expect(day("2026-11-02")).toMatchObject({ created: 2 });
    expect(day("2026-11-26")).toMatchObject({ habits: 1 });
    expect(stats.days).toHaveLength(30);
    expect(stats.highlights).toEqual({
      busiestDay: { date: "2026-11-03", count: 2 },
      bestWeekday: { weekday: 2, count: 3 },
      bestStreak: { taskId: "n6", title: "n6", streak: 1 },
      bestHabit: { taskId: "n6", title: "n6", percent: 71 },
    });
    expect(stats.bots).toEqual([
      {
        agentId: "bot-a",
        tasksClosed: 1,
        habitsTicked: 0,
        analysesRun: 1,
        draftsAccepted: 1,
        draftsDiscarded: 0,
        draftsOpen: 0,
      },
      {
        agentId: "bot-b",
        tasksClosed: 0,
        habitsTicked: 1,
        analysesRun: 0,
        draftsAccepted: 0,
        draftsDiscarded: 1,
        draftsOpen: 1,
      },
    ]);
  });

  it("reads local days of stored instants in the user's zone", () => {
    const tokyo = localDayReader("Asia/Tokyo");
    expect(tokyo("2026-10-31T23:30:00.000Z")).toBe("2026-11-01");
    const india = localDayReader("Asia/Kolkata");
    expect(india("2026-11-30T18:29:00.000Z")).toBe("2026-11-30");
    expect(india("2026-11-30T18:31:00.000Z")).toBe("2026-12-01");
  });
});

describe("big data", () => {
  it("is fast with 50 habits, two years of history and 5,000 tasks (§6 row 11 check 4)", () => {
    setToday("2026-11-27");
    const insertTask = db.prepare(
      "INSERT INTO planner_tasks (task_id, title, status, due_date, sort_order, updated_at, item_json) VALUES (?, ?, 'todo', ?, ?, ?, ?)",
    );
    const insertLog = db.prepare("INSERT INTO planner_habit_log (task_id, day, done_at, late) VALUES (?, ?, ?, 0)");
    const base = (id: string, extra: Partial<PlannerTask>) => ({
      id,
      title: id,
      status: "todo",
      priority: 0,
      tags: [],
      order: 1,
      assignees: [],
      drafts: [],
      owner: { kind: "user" },
      links: [],
      source: "ui",
      createdBy: USER,
      createdAt: "2024-11-27T08:00:00.000Z",
      updatedAt: "2024-11-27T08:00:00.000Z",
      ...extra,
    });
    let rows = 0;
    withTransaction(db, () => {
      for (let index = 0; index < 5_000; index += 1) {
        const due = `2026-${String((index % 12) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}`;
        insertTask.run(
          `t${index}`,
          `t${index}`,
          due,
          index,
          "2026-01-01T00:00:00.000Z",
          JSON.stringify(base(`t${index}`, { due: { date: due } })),
        );
      }
      for (let index = 0; index < 50; index += 1) {
        const id = `h${index}`;
        const rule: PlannerRepeatRule =
          index % 2 === 0 ? { every: "day", interval: 1, start: "2024-11-27" } : { ...WEEKDAYS, start: "2024-11-27" };
        insertTask.run(
          id,
          id,
          "2026-11-27",
          index,
          "2026-01-01T00:00:00.000Z",
          JSON.stringify(base(id, { repeat: rule, due: { date: "2026-11-27" } })),
        );
        for (let day = 0; day < 730; day += 1) {
          const date = new Date(Date.UTC(2024, 10, 27 + day)).toISOString().slice(0, 10);
          if ((day + index) % 7 === 3) continue;
          insertLog.run(id, date, `${date}T08:00:00.000Z`);
          rows += 1;
        }
      }
    });
    expect(rows).toBeGreaterThan(30_000);
    const started = performance.now();
    const list = planner.habits();
    const habitsMs = performance.now() - started;
    expect(list.habits).toHaveLength(50);
    expect(list.habits.map((habit) => habit.stats.best).filter((best) => best < 4)).toEqual([]);
    const statsStarted = performance.now();
    const month = planner.stats({ month: "2026-11" });
    const statsMs = performance.now() - statsStarted;
    expect(month.tiles.find((entry) => entry.key === "habitRate")?.value).toBeGreaterThan(80);
    const tickStarted = performance.now();
    apply({ kind: "complete", id: "h0", done: true });
    const tickMs = performance.now() - tickStarted;
    expect(task("h0").due?.date).toBe("2026-11-28");
    // Generous bounds for slow CI machines; locally these are a few tens of milliseconds.
    expect(habitsMs).toBeLessThan(1_500);
    expect(statsMs).toBeLessThan(1_500);
    expect(tickMs).toBeLessThan(200);
  });
});

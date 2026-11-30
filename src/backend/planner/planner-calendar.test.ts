// @vitest-environment node
// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the calendar range read, working-hours free time, and the calendar
// agent tools (a drag keeps the length; ⌘Z, here `undo` by group, reverts it).
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_PLANNER_SETTINGS, type PlannerActor, type PlannerOp } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { handlePlannerCalendarTool, PLANNER_CALENDAR_TOOL_NAMES, rescheduleOp } from "./planner-calendar-tools";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const USER: PlannerActor = { kind: "user" };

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
    changed: () => undefined,
    now: () => new Date(Date.UTC(2026, 10, 29, 9, 0, tick++)),
  });
});

afterEach(() => db.close());

function create(op: PlannerOp, actor: PlannerActor = USER): string {
  const result = planner.apply(op, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const id = result.refs[0]?.id;
  if (!id) throw new Error("expected a ref");
  return id;
}

async function tool(name: string, args: unknown, agentId = "agent-ada", turnId = "turn-1") {
  const result = await Effect.runPromise(
    handlePlannerCalendarTool(name, args, {
      planner,
      agentId,
      threadId: "thread-1",
      turnId,
      redact: (text) => text,
    }),
  );
  if (!result) throw new Error("not a calendar tool");
  const text = result.contentItems.map((part) => ("text" in part ? part.text : "")).join("");
  return { failed: !result.success, body: JSON.parse(text) };
}

describe("PlannerStore.calendarRange", () => {
  it("returns more than a page of events, and dated tasks including done ones and earlier week tasks", () => {
    const ops: PlannerOp[] = Array.from({ length: 700 }, (_, index) => ({
      kind: "create",
      entity: "event",
      item: {
        title: `Event ${index}`,
        start: `2026-11-${String((index % 28) + 1).padStart(2, "0")}T09:00`,
        end: `2026-11-${String((index % 28) + 1).padStart(2, "0")}T10:00`,
      },
    }));
    planner.apply({ kind: "batch", ops: ops.slice(0, 350) }, USER);
    planner.apply({ kind: "batch", ops: ops.slice(350) }, USER);
    const done = create({ kind: "create", entity: "task", item: { title: "Done", due: { date: "2026-11-10" } } });
    planner.apply({ kind: "complete", id: done, done: true }, USER);
    create({ kind: "create", entity: "task", item: { title: "Week", due: { date: "2026-10-26", period: "week" } } });
    create({ kind: "create", entity: "task", item: { title: "Undated" } });
    const range = planner.calendarRange({ from: "2026-11-01", to: "2026-11-30" });
    expect(range.events).toHaveLength(700);
    expect(range.tasks.map((task) => task.title).sort()).toEqual(["Done", "Week"]);
    expect(range.truncated).toBe(false);
  });
});

describe("free time", () => {
  it("defaults to the user's day and can skip weekends", () => {
    planner.setSettings({
      ...DEFAULT_PLANNER_SETTINGS,
      day: { start: "08:00", end: "12:00" },
    });
    create({
      kind: "create",
      entity: "event",
      item: { title: "Busy", start: "2026-11-27T08:00", end: "2026-11-27T11:00" },
    });
    const slots = planner.findFreeTime({ from: "2026-11-27", to: "2026-11-30", durationMin: 60, weekdaysOnly: true });
    expect(slots).toEqual([
      { start: "2026-11-27T11:00", end: "2026-11-27T12:00", minutes: 60 },
      { start: "2026-11-30T08:00", end: "2026-11-30T12:00", minutes: 240 },
    ]);
  });

  it("rejects working hours that end before they start", () => {
    expect(() =>
      planner.setSettings({
        ...DEFAULT_PLANNER_SETTINGS,
        day: { start: "18:00", end: "09:00" },
      }),
    ).toThrow();
  });
});

describe("calendar tools", () => {
  it("plan_reschedule moves an event keeping its length, and undo of its group reverts it", async () => {
    const id = create(
      {
        kind: "create",
        entity: "event",
        item: {
          title: "Review",
          start: "2026-11-26T10:00",
          end: "2026-11-26T11:30",
          owner: { kind: "agent", agentId: "agent-ada" },
        },
      },
      { kind: "agent", agentId: "agent-ada", turnId: "turn-0" },
    );
    const moved = await tool("plan_reschedule", { id, start: "2026-11-27T15:00" });
    expect(moved.body).toMatchObject({ status: "done", item: { start: "2026-11-27T15:00", end: "2026-11-27T16:30" } });
    planner.undo({ groupId: moved.body.groupId }, { kind: "agent", agentId: "agent-ada" });
    expect(planner.event(id)).toMatchObject({ start: "2026-11-26T10:00", end: "2026-11-26T11:30" });
  });

  it("plan_reschedule on the user's event waits for approval", async () => {
    const id = create({
      kind: "create",
      entity: "event",
      item: { title: "Mine", start: "2026-11-26T10:00", end: "2026-11-26T11:00" },
    });
    const result = await tool("plan_reschedule", { id, start: "2026-11-26T12:00" });
    expect(result.body.status).toBe("pending");
    expect(planner.event(id)?.start).toBe("2026-11-26T10:00");
  });

  it("plan_reschedule resizes a task and schedules an Inbox task as a to-do", async () => {
    const agentActor: PlannerActor = { kind: "agent", agentId: "agent-ada", turnId: "turn-0" };
    const timed = create(
      {
        kind: "create",
        entity: "task",
        item: {
          title: "Write",
          owner: { kind: "agent", agentId: "agent-ada" },
          due: { date: "2026-11-26", time: "13:00" },
          durationMin: 90,
        },
      },
      agentActor,
    );
    const resized = await tool("plan_reschedule", { id: timed, end: "2026-11-26T15:00" });
    expect(resized.body.item).toMatchObject({ start: "2026-11-26T13:00", end: "2026-11-26T15:00", durationMin: 120 });
    const inbox = create(
      {
        kind: "create",
        entity: "task",
        item: { title: "Inbox", status: "inbox", owner: { kind: "agent", agentId: "agent-ada" } },
      },
      agentActor,
    );
    await tool("plan_reschedule", { id: inbox, start: "2026-11-30", period: "week" });
    expect(planner.task(inbox)).toMatchObject({ status: "todo", due: { date: "2026-11-30", period: "week" } });
  });

  it("plan_calendar lists what the grid shows in a range, done tasks too", async () => {
    create({
      kind: "create",
      entity: "event",
      item: { title: "Trip", start: "2026-11-27T00:00", end: "2026-11-29T23:59", allDay: true },
    });
    const task = create({
      kind: "create",
      entity: "task",
      item: { title: "Focus", due: { date: "2026-11-26", time: "13:00" }, durationMin: 90 },
    });
    planner.apply({ kind: "complete", id: task, done: true }, USER);
    create({ kind: "create", entity: "task", item: { title: "Later", due: { date: "2026-12-20" } } });
    const result = await tool("plan_calendar", { from: "2026-11-26", to: "2026-11-30" });
    expect(result.body.items).toEqual([
      {
        kind: "task",
        id: task,
        title: "Focus",
        start: "2026-11-26T13:00",
        end: "2026-11-26T14:30",
        allDay: false,
        durationMin: 90,
        done: true,
      },
      expect.objectContaining({ kind: "event", title: "Trip", start: "2026-11-27", end: "2026-11-29", allDay: true }),
    ]);
    const open = await tool("plan_calendar", { from: "2026-11-26", to: "2026-11-30", includeDone: false });
    expect(open.body.items.map((item: { title: string }) => item.title)).toEqual(["Trip"]);
  });

  it("lists each occurrence of a repeating event and moves only one when asked", async () => {
    const id = create(
      {
        kind: "create",
        entity: "event",
        item: {
          title: "Standup",
          start: "2026-10-05T09:00",
          end: "2026-10-05T09:15",
          repeat: { every: "week", interval: 1 },
          owner: { kind: "agent", agentId: "agent-ada" },
        },
      },
      { kind: "agent", agentId: "agent-ada", turnId: "turn-0" },
    );
    const listed = await tool("plan_calendar", { from: "2026-11-23", to: "2026-12-06" });
    expect(listed.body.items.map((item: { occurrence: string }) => item.occurrence)).toEqual([
      "2026-11-23",
      "2026-11-30",
    ]);
    const moved = await tool("plan_reschedule", { id, occurrence: "2026-11-30", start: "2026-12-01T10:00" });
    expect(moved.body.status).toBe("done");
    expect(planner.event(id)?.repeat?.exceptDates).toEqual(["2026-11-30"]);
    const after = await tool("plan_calendar", { from: "2026-11-30", to: "2026-12-01" });
    expect(after.body.items).toEqual([
      expect.objectContaining({ title: "Standup", start: "2026-12-01T10:00", end: "2026-12-01T10:15" }),
    ]);
    planner.undo({ groupId: moved.body.groupId }, { kind: "agent", agentId: "agent-ada" });
    expect(planner.event(id)?.repeat?.exceptDates).toBeUndefined();
    const all = await tool("plan_reschedule", {
      id,
      occurrence: "2026-11-23",
      scope: "all",
      start: "2026-11-23T08:30",
    });
    expect(all.body.status).toBe("done");
    expect(planner.event(id)).toMatchObject({ start: "2026-10-05T08:30", end: "2026-10-05T08:45" });
  });

  it("refuses long ranges and empty reschedules", async () => {
    expect((await tool("plan_calendar", { from: "2026-01-01", to: "2026-06-01" })).failed).toBe(true);
    expect((await tool("plan_reschedule", { id: "x1" })).failed).toBe(true);
    expect(PLANNER_CALENDAR_TOOL_NAMES.has("plan_reschedule")).toBe(true);
  });

  it("an all-day move keeps the event's day span", () => {
    const op = rescheduleOp(
      {
        id: "e1",
        title: "Trip",
        start: "2026-11-27T00:00",
        end: "2026-11-29T23:59",
        allDay: true,
        attendees: [],
        owner: { kind: "user" },
        links: [],
        source: "ui",
        createdBy: USER,
        createdAt: "",
        updatedAt: "",
      },
      { start: "2026-12-04" },
    );
    expect(op).toEqual({
      kind: "update",
      entity: "event",
      id: "e1",
      patch: { start: "2026-12-04T00:00", end: "2026-12-06T23:59", allDay: true },
    });
  });
});

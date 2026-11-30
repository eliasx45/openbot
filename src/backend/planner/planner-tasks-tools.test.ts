// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerOp, PlannerTask, PlannerTaskInput } from "@openbot/contracts/planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  plannerDateGroupKey,
  plannerDropOp,
  plannerGroupCreateDefaults,
  plannerGroupKeyFromWords,
  plannerParseDateWord,
  plannerTaskGroups,
} from "@openbot/contracts/planner-task-groups";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";
import { handlePlannerTool } from "./planner-tools";

const TODAY = "2026-11-29";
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

function create(item: PlannerTaskInput, actor: PlannerActor = USER): PlannerTask {
  const result = planner.apply({ kind: "create", entity: "task", item }, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const task = planner.task(result.refs[0]?.id ?? "");
  if (!task) throw new Error("expected a task");
  return task;
}

function apply(op: PlannerOp | null) {
  if (!op) throw new Error("expected an op");
  const result = planner.apply(op, USER, { groupId: "drop-1" });
  if (result.status !== "applied") throw new Error("expected applied");
  return result;
}

async function tool(name: string, args: unknown, agentId = "agent-ada") {
  const result = await Effect.runPromise(
    handlePlannerTool(name, args, {
      planner,
      agentId,
      threadId: "thread-1",
      turnId: "turn-1",
      timezone: "UTC",
      redact: (text) => text,
    }),
  );
  if (!result) throw new Error("expected a tool result");
  const text = result.contentItems.map((item) => ("text" in item ? item.text : "")).join("");
  return { success: result.success, json: result.success ? JSON.parse(text) : text };
}

describe("date groups", () => {
  it("puts each task in the group the Tasks page shows", () => {
    const keys = [
      create({ title: "No date" }),
      create({ title: "Late", due: { date: "2026-11-27" } }),
      create({ title: "Today", due: { date: TODAY } }),
      create({ title: "Sixth day", due: { date: "2026-12-05" } }),
      create({ title: "Next month", due: { date: "2027-01-10" } }),
      create({ title: "Parked", due: { period: "someday" } }),
      create({ title: "Wait", status: "waiting" }),
      create({ title: "Finished", status: "done" }),
      create({ title: "Week", due: { date: "2026-11-23", period: "week" } }),
    ].map((task) => plannerDateGroupKey(task, TODAY));
    expect(keys).toEqual([
      "inbox",
      "overdue",
      `day:${TODAY}`,
      "day:2026-12-05",
      "month:2027-01",
      "someday",
      "waiting",
      "done",
      "week:2026-11-23",
    ]);
  });

  it("orders board columns, keeps empty days, hides subtasks under a shown parent and counts day progress", () => {
    const parent = create({ title: "Parent", due: { date: TODAY } });
    create({ title: "Child", parentId: parent.id, due: { date: TODAY }, status: "done" });
    create({ title: "Late", due: { date: "2026-11-01" } });
    const groups = plannerTaskGroups(
      planner.listTasks({ includeDone: true, limit: 200 }).tasks,
      DEFAULT_PLANNER_TASK_FILTER,
      { groupBy: "date", sort: "manual", today: TODAY, fixedColumns: true },
    );
    expect(groups.map((group) => group.key)).toEqual([
      "inbox",
      "overdue",
      "day:2026-11-29",
      "day:2026-11-30",
      "day:2026-12-01",
      "day:2026-12-02",
      "day:2026-12-03",
      "day:2026-12-04",
      "day:2026-12-05",
      "waiting",
      "someday",
      "done",
    ]);
    const today = groups.find((group) => group.key === `day:${TODAY}`);
    expect(today?.tasks.map((task) => task.title)).toEqual(["Parent"]);
    expect(today?.progress).toEqual({ done: 1, total: 2 });
    expect(groups.find((group) => group.key === "done")?.tasks).toEqual([]);
  });

  it("gives one owner column per bot, with the user's column first", () => {
    create({ title: "Mine" });
    create({ title: "Ada's", assignees: ["agent-ada"] });
    const groups = plannerTaskGroups(
      planner.listTasks({ includeDone: true, limit: 200 }).tasks,
      DEFAULT_PLANNER_TASK_FILTER,
      { groupBy: "owner", sort: "manual", today: TODAY, bots: ["agent-bob", "agent-ada"], fixedColumns: true },
    );
    expect(groups.map((group) => [group.key, group.tasks.length])).toEqual([
      ["owner:user", 1],
      ["owner:agent-bob", 0],
      ["owner:agent-ada", 1],
    ]);
  });
});

describe("board drop", () => {
  it("dropping on Tomorrow sets the date as one move op, and undo of its group restores the task", () => {
    const task = create({ title: "Inbox task" });
    const op = plannerDropOp([task], "day:2026-11-30", { today: TODAY });
    expect(op).toEqual({ kind: "move", ids: [task.id], to: { due: { date: "2026-11-30" }, status: "todo" } });
    apply(op);
    expect(planner.task(task.id)?.due).toEqual({ date: "2026-11-30" });
    planner.undo({ groupId: "drop-1" }, USER);
    expect(planner.task(task.id)).toEqual(task);
  });

  it("keeps the time, parks on Someday, sends to Waiting until tomorrow and clears it again", () => {
    const task = create({ title: "Call", due: { date: TODAY, time: "15:00" }, status: "in_progress" });
    expect(plannerDropOp([task], "day:2026-12-01", { today: TODAY })).toEqual({
      kind: "move",
      ids: [task.id],
      to: { due: { date: "2026-12-01", time: "15:00" } },
    });
    apply(plannerDropOp([task], "waiting", { today: TODAY }));
    const waiting = planner.task(task.id);
    expect(waiting?.status).toBe("waiting");
    expect(waiting?.waitUntil).toBe("2026-11-30");
    if (!waiting) throw new Error("expected a task");
    apply(plannerDropOp([waiting], "someday", { today: TODAY }));
    const parked = planner.task(task.id);
    expect(parked?.due).toEqual({ period: "someday" });
    expect(parked?.status).toBe("todo");
    expect(parked?.waitUntil).toBeUndefined();
  });

  it("assigns a bot with an owner-column drop and refuses the overdue column", () => {
    const task = create({ title: "Draft post" });
    expect(plannerDropOp([task], "owner:agent-ada", { today: TODAY })).toEqual({
      kind: "update",
      entity: "task",
      id: task.id,
      patch: { assignees: ["agent-ada"] },
    });
    expect(plannerDropOp([task], "overdue", { today: TODAY })).toBeNull();
  });

  it("gives an added row its group's fields", () => {
    expect(plannerGroupCreateDefaults("day:2026-11-30", TODAY)).toEqual({
      status: "todo",
      due: { date: "2026-11-30" },
    });
    expect(plannerGroupCreateDefaults("owner:agent-ada", TODAY)).toEqual({ assignees: ["agent-ada"] });
    expect(plannerGroupCreateDefaults("status:in_progress", TODAY)).toEqual({ status: "in_progress" });
  });

  it("reads date words", () => {
    expect(plannerParseDateWord("tomorrow", TODAY)).toEqual({ date: "2026-11-30" });
    expect(plannerParseDateWord("fri", TODAY)).toEqual({ date: "2026-12-04" });
    expect(plannerParseDateWord("+3", TODAY)).toEqual({ date: "2026-12-02" });
    expect(plannerParseDateWord("2026-12-24 9:30", TODAY)).toEqual({ date: "2026-12-24", time: "09:30" });
    expect(plannerParseDateWord("", TODAY)).toBeNull();
    expect(plannerParseDateWord("soon-ish", TODAY)).toBeUndefined();
    expect(plannerGroupKeyFromWords("in progress", TODAY)).toBe("status:in_progress");
    expect(plannerGroupKeyFromWords("bot:agent-ada", TODAY)).toBe("owner:agent-ada");
  });
});

describe("agent tools", () => {
  it("plan_move with a group makes the same op as a board drop", async () => {
    const task = create({ title: "Own task", owner: { kind: "agent", agentId: "agent-ada" } });
    const reply = await tool("plan_move", { ids: [task.id], group: "tomorrow" });
    expect(reply.success).toBe(true);
    const [change] = planner.history({ limit: 1 });
    expect(change?.op).toEqual(plannerDropOp([task], "day:2026-11-30", { today: TODAY }));
  });

  it("plan_move to a group on the user's task waits for approval", async () => {
    const task = create({ title: "User task" });
    const reply = await tool("plan_move", { ids: [task.id], group: "waiting" });
    expect(reply.json.status).toBe("pending");
    expect(planner.task(task.id)?.status).toBe("inbox");
  });

  it("plan_task_groups lists the page's groups with filters and progress", async () => {
    create({ title: "Today high", due: { date: TODAY }, priority: 3 });
    create({ title: "Today low", due: { date: TODAY }, priority: 1, status: "done" });
    create({ title: "Ada's", assignees: ["agent-ada"] });
    const reply = await tool("plan_task_groups", { priority: [3] });
    expect(reply.json.groups).toEqual([
      expect.objectContaining({ key: `day:${TODAY}`, label: "Today", count: 1, progress: "1/2" }),
    ]);
    const owners = await tool("plan_task_groups", { groupBy: "owner", owners: ["me"] });
    expect(owners.json.groups.map((group: { key: string }) => group.key)).toEqual(["owner:agent-ada"]);
  });

  it("plan_subtask nests the agent's own task under a parent", async () => {
    const parent = create({ title: "Parent" });
    const child = create({ title: "Child", owner: { kind: "agent", agentId: "agent-ada" } });
    const reply = await tool("plan_subtask", { ids: [child.id], parentId: parent.id });
    expect(reply.json.status).toBe("done");
    expect(planner.task(child.id)?.parentId).toBe(parent.id);
  });
});

describe("plan_update_task notes on a task with a block note", () => {
  function withBlockNote(owner?: string): { task: PlannerTask; noteId: string } {
    const task = create(owner ? { title: "Trip", owner: { kind: "agent", agentId: owner } } : { title: "Trip" });
    const noteId = `note-${task.id}`;
    apply({
      kind: "batch",
      ops: [
        {
          kind: "create",
          entity: "note",
          item: { id: noteId, title: "Trip", bodyMd: "- [ ] Book the flight", parentId: task.id, source: "note" },
        },
        { kind: "update", entity: "task", id: task.id, patch: { noteId } },
      ],
    });
    return { task, noteId };
  }

  it("appends the agent's text to the block note as plain paragraphs, free, and leaves notes empty", async () => {
    const { task, noteId } = withBlockNote();
    const reply = await tool("plan_update_task", { id: task.id, notes: "Gate B12\n- [ ] not a to-do" });
    expect(reply.json.status).toBe("done");
    const body = planner.note({ id: noteId })?.bodyMd ?? "";
    expect(body.startsWith("- [ ] Book the flight")).toBe(true);
    expect(body).toContain("Gate B12");
    expect(body).toContain("\\- \\[ \\] not a to-do");
    expect(planner.task(task.id)?.notes).toBeUndefined();
    expect(planner.listTasks({ parentId: task.id, includeDone: true }).tasks).toEqual([]);
  });

  it("replaces the block note only with the user's approval", async () => {
    const { task, noteId } = withBlockNote();
    const reply = await tool("plan_update_task", { id: task.id, notes: "Only this", notesMode: "replace" });
    expect(reply.json.status).toBe("pending");
    expect(planner.note({ id: noteId })?.bodyMd).toBe("- [ ] Book the flight");
    const own = withBlockNote("agent-ada");
    const cleared = await tool("plan_update_task", { id: own.task.id, notes: null });
    expect(cleared.json.status).toBe("pending");
  });

  it("still sets the plain notes field when the task has no block note", async () => {
    const task = create({ title: "Own", owner: { kind: "agent", agentId: "agent-ada" } });
    const reply = await tool("plan_update_task", { id: task.id, notes: "plain" });
    expect(reply.json.status).toBe("done");
    expect(planner.task(task.id)?.notes).toBe("plain");
  });
});

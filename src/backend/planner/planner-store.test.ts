// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PLANNER_SETTINGS,
  type PlannerActor,
  type PlannerChangedEvent,
  type PlannerOp,
  type PlannerTask,
} from "@openbot/contracts/planner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const USER: PlannerActor = { kind: "user" };
const agent = (turnId: string, agentId = "agent-ada"): PlannerActor => ({
  kind: "agent",
  agentId,
  threadId: `thread-${agentId}`,
  turnId,
});

let db: DatabaseSync;
let events: PlannerChangedEvent[];
let planner: PlannerStore;
let tick: number;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  events = [];
  tick = 0;
  planner = new PlannerStore({
    db: () => db,
    changed: (event) => events.push(event),
    now: () => new Date(Date.UTC(2026, 10, 29, 9, 0, tick++)),
  });
});

afterEach(() => db.close());

function state() {
  const read = (table: string, key: string) => db.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all();
  return {
    tasks: read("planner_tasks", "task_id"),
    events: read("planner_events", "event_id"),
    notes: read("planner_notes", "note_id"),
    views: read("planner_views", "view_id"),
  };
}

function created(op: PlannerOp, actor: PlannerActor = USER): string {
  const result = planner.apply(op, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const ref = result.refs[0];
  if (!ref) throw new Error("expected a ref");
  return ref.id;
}

function seed() {
  const parent = created({ kind: "create", entity: "task", item: { title: "Ship export fix", tags: ["filmcraft"] } });
  const child = created({
    kind: "create",
    entity: "task",
    item: { title: "Write the test", parentId: parent, due: { date: "2026-11-30", time: "15:00" }, priority: 3 },
  });
  const event = created({
    kind: "create",
    entity: "event",
    item: { title: "Standup", start: "2026-11-30T09:30", end: "2026-11-30T10:00" },
  });
  const note = created({
    kind: "create",
    entity: "note",
    item: { title: "Day note", bodyMd: "- [ ] tea", date: "2026-11-30" },
  });
  const view = created({
    kind: "create",
    entity: "view",
    item: { name: "Today", query: { due: { fromDays: 0, toDays: 0 } } },
  });
  return { parent, child, event, note, view };
}

describe("every op journals an inverse that restores the state", () => {
  const cases: [string, (ids: ReturnType<typeof seed>) => PlannerOp][] = [
    ["create task", () => ({ kind: "create", entity: "task", item: { title: "New", due: { period: "someday" } } })],
    [
      "create event",
      () => ({
        kind: "create",
        entity: "event",
        item: { title: "Lunch", start: "2026-12-01T12:00", end: "2026-12-01T13:00" },
      }),
    ],
    ["create note", () => ({ kind: "create", entity: "note", item: { title: "Ideas", bodyMd: "# A" } })],
    [
      "create view",
      () => ({
        kind: "create",
        entity: "view",
        item: { name: "Inbox", layout: "board", query: { status: ["inbox"] } },
      }),
    ],
    [
      "update task",
      (ids) => ({ kind: "update", entity: "task", id: ids.child, patch: { title: "Renamed", due: null, notes: "x" } }),
    ],
    [
      "update event",
      (ids) => ({
        kind: "update",
        entity: "event",
        id: ids.event,
        patch: { end: "2026-11-30T11:00", location: "Zoom" },
      }),
    ],
    ["update note", (ids) => ({ kind: "update", entity: "note", id: ids.note, patch: { bodyMd: "- [x] tea" } })],
    ["update view", (ids) => ({ kind: "update", entity: "view", id: ids.view, patch: { layout: "table" } })],
    ["complete", (ids) => ({ kind: "complete", id: ids.child, done: true })],
    [
      "move (bulk)",
      (ids) => ({ kind: "move", ids: [ids.parent, ids.child], to: { due: { date: "2026-12-02" }, status: "waiting" } }),
    ],
    [
      "draft",
      (ids) => ({
        kind: "draft",
        taskId: ids.parent,
        draft: { kind: "analysis", agentId: "agent-ada", state: "ready", summary: "Plan" },
      }),
    ],
    ["trash", (ids) => ({ kind: "trash", entity: "event", ids: [ids.event] })],
    ["delete", (ids) => ({ kind: "delete", entity: "task", ids: [ids.parent, ids.child] })],
    [
      "batch",
      (ids) => ({
        kind: "batch",
        ops: [
          { kind: "create", entity: "task", item: { title: "Batch child", parentId: ids.parent } },
          { kind: "complete", id: ids.parent, done: true },
          { kind: "trash", entity: "note", ids: [ids.note] },
        ],
      }),
    ],
  ];

  for (const [name, makeOp] of cases) {
    it(name, () => {
      const ids = seed();
      const before = state();
      const result = planner.apply(makeOp(ids), USER);
      expect(result.status).toBe("applied");
      if (result.status !== "applied") return;
      expect(state()).not.toEqual(before);
      planner.apply(result.change.inverse, USER);
      expect(state()).toEqual(before);
    });

    it(`${name}, through undo`, () => {
      const ids = seed();
      const before = state();
      const result = planner.apply(makeOp(ids), USER);
      if (result.status !== "applied") throw new Error("expected applied");
      const undone = planner.undo({ changeId: result.change.id }, USER);
      expect(undone.status).toBe("applied");
      expect(state()).toEqual(before);
    });
  }

  it("restore and put are inverses too", () => {
    const ids = seed();
    planner.apply({ kind: "trash", entity: "task", ids: [ids.child] }, USER);
    const before = state();
    const restored = planner.apply({ kind: "restore", entity: "task", ids: [ids.child] }, USER);
    if (restored.status !== "applied") throw new Error("expected applied");
    expect(planner.task(ids.child)?.trashedAt).toBeUndefined();
    planner.apply(restored.change.inverse, USER);
    expect(state()).toEqual(before);
  });

  it("redo after undo gives the changed state back", () => {
    const ids = seed();
    const result = planner.apply({ kind: "complete", id: ids.child, done: true }, USER);
    if (result.status !== "applied") throw new Error("expected applied");
    const after = state();
    const undone = planner.undo({ changeId: result.change.id }, USER);
    if (undone.status !== "applied") throw new Error("expected applied");
    planner.undo({ changeId: undone.change.id }, USER);
    expect(state()).toEqual(after);
  });

  it("refuses an undo that would overwrite a newer change", () => {
    const ids = seed();
    const first = planner.apply({ kind: "update", entity: "task", id: ids.child, patch: { title: "One" } }, USER);
    planner.apply({ kind: "update", entity: "task", id: ids.child, patch: { title: "Two" } }, USER);
    if (first.status !== "applied") throw new Error("expected applied");
    expect(() => planner.undo({ changeId: first.change.id }, USER)).toThrow("changed again");
  });

  it("rejects an invalid op without writing", () => {
    const before = state();
    expect(() => planner.apply({ kind: "create", entity: "task", item: { title: "" } }, USER)).toThrow();
    expect(() =>
      planner.apply(
        { kind: "create", entity: "event", item: { title: "x", start: "2026-12-01T10:00", end: "2026-12-01T09:00" } },
        USER,
      ),
    ).toThrow("ends after");
    expect(() => planner.apply({ kind: "complete", id: "missing", done: true }, USER)).toThrow("No task");
    expect(state()).toEqual(before);
    expect(events).toHaveLength(0);
  });
});

describe("turn groups", () => {
  it("puts one agent turn in one undo group, and undoes it in one step", () => {
    const before = state();
    const turn = agent("turn-1");
    const ids = ["A", "B", "C"].map((title) => created({ kind: "create", entity: "task", item: { title } }, turn));
    const history = planner.history();
    expect(new Set(history.map((change) => change.groupId))).toEqual(new Set(["turn:agent-ada:turn-1"]));
    created({ kind: "create", entity: "task", item: { title: "Next turn" } }, agent("turn-2"));
    const undone = planner.undo({ groupId: "turn:agent-ada:turn-1" }, turn);
    expect(undone.status).toBe("applied");
    for (const id of ids) expect(planner.task(id)).toBeNull();
    expect(planner.listTasks().tasks.map((task) => task.title)).toEqual(["Next turn"]);
    planner.undo({}, agent("turn-3"));
    expect(state()).toEqual(before);
  });

  it("a user change without a group is its own group", () => {
    created({ kind: "create", entity: "task", item: { title: "A" } });
    created({ kind: "create", entity: "task", item: { title: "B" } });
    expect(new Set(planner.history().map((change) => change.groupId)).size).toBe(2);
  });

  it("lets an agent undo only its own changes", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "User's" } });
    const mine = created({ kind: "create", entity: "task", item: { title: "Mine" } }, agent("t1"));
    const userChange = planner.history({ itemId: id })[0];
    if (!userChange) throw new Error("expected a change");
    expect(() => planner.undo({ changeId: userChange.id }, agent("t2"))).toThrow("only your own");
    expect(() => planner.undo({ changeId: userChange.id }, agent("t2", "agent-bob"))).toThrow("only your own");
    planner.undo({}, agent("t2"));
    expect(planner.task(mine)).toBeNull();
    expect(planner.task(id)).not.toBeNull();
  });

  it("never undoes a synced change", () => {
    const result = planner.apply(
      {
        kind: "create",
        entity: "event",
        item: { title: "Synced", start: "2026-12-01T10:00", end: "2026-12-01T11:00" },
      },
      { kind: "sync", source: "apple-calendar" },
    );
    if (result.status !== "applied") throw new Error("expected applied");
    expect(result.change.undoable).toBe(false);
    expect(() => planner.undo({ changeId: result.change.id }, USER)).toThrow("synced");
  });
});

describe("approvals", () => {
  it("lets an agent create freely and links the chat", () => {
    const result = planner.apply({ kind: "create", entity: "task", item: { title: "From chat" } }, agent("t1"));
    expect(result.status).toBe("applied");
    const task = planner.listTasks().tasks[0];
    expect(task?.owner).toEqual({ kind: "user" });
    expect(task?.assignees).toEqual(["agent-ada"]);
    expect(task?.links).toEqual([{ kind: "chat", agentId: "agent-ada", threadId: "thread-agent-ada" }]);
    expect(task?.source).toBe("agent");
  });

  it("asks before an agent updates the user's task, then applies it in the agent's turn group", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "User's task" } });
    const before = state();
    const result = planner.apply({ kind: "update", entity: "task", id, patch: { title: "Changed" } }, agent("t1"), {
      reason: "Clearer title",
    });
    expect(result.status).toBe("pending");
    expect(state()).toEqual(before);
    if (result.status !== "pending") return;
    expect(result.proposal.reason).toBe("Clearer title");
    expect(planner.proposals().map((proposal) => proposal.id)).toEqual([result.proposal.id]);
    const decided = planner.decide({ proposalId: result.proposal.id, approve: true });
    expect(decided?.status).toBe("applied");
    expect(planner.task(id)?.title).toBe("Changed");
    const change = planner.history({ itemId: id })[0];
    expect(change?.actor).toMatchObject({ kind: "agent", agentId: "agent-ada" });
    expect(change?.approvedBy).toEqual(USER);
    expect(change?.groupId).toBe("turn:agent-ada:t1");
    expect(planner.proposals()).toEqual([]);
  });

  it("a rejected proposal changes nothing", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "Keep" } });
    const result = planner.apply({ kind: "trash", entity: "task", ids: [id] }, agent("t1"));
    if (result.status !== "pending") throw new Error("expected pending");
    const before = state();
    expect(planner.decide({ proposalId: result.proposal.id, approve: false })).toBeNull();
    expect(state()).toEqual(before);
    expect(planner.proposals("rejected")).toHaveLength(1);
  });

  it("asks for complete and trash on the user's items", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "User's" } });
    expect(planner.apply({ kind: "complete", id, done: true }, agent("t1")).status).toBe("pending");
    expect(planner.apply({ kind: "trash", entity: "task", ids: [id] }, agent("t1")).status).toBe("pending");
    expect(planner.task(id)?.status).toBe("inbox");
  });

  it("exempts items the agent owns", () => {
    const id = created({
      kind: "create",
      entity: "task",
      item: { title: "Mine", owner: { kind: "agent", agentId: "agent-ada" } },
    });
    expect(planner.apply({ kind: "update", entity: "task", id, patch: { priority: 2 } }, agent("t1")).status).toBe(
      "applied",
    );
    expect(planner.apply({ kind: "move", ids: [id], to: { due: { date: "2026-12-03" } } }, agent("t1")).status).toBe(
      "applied",
    );
    expect(
      planner.apply({ kind: "update", entity: "task", id, patch: { priority: 1 } }, agent("t1", "agent-bob")).status,
    ).toBe("pending");
  });

  it("lets an owner complete only with an autonomy that allows it", () => {
    const owner = { kind: "agent", agentId: "agent-ada" } as const;
    const analyze = created({ kind: "create", entity: "task", item: { title: "Analyze", owner } });
    const complete = created({
      kind: "create",
      entity: "task",
      item: { title: "Act", owner, autonomy: "owner_may_complete" },
    });
    expect(planner.apply({ kind: "complete", id: analyze, done: true }, agent("t1")).status).toBe("pending");
    expect(planner.apply({ kind: "complete", id: complete, done: true }, agent("t1")).status).toBe("applied");
  });

  it("always asks for a bulk change, even on owned items", () => {
    const owner = { kind: "agent", agentId: "agent-ada" } as const;
    const ids = ["A", "B"].map((title) => created({ kind: "create", entity: "task", item: { title, owner } }));
    planner.setSettings({
      ...DEFAULT_PLANNER_SETTINGS,
      approvals: { askBeforeChanges: { "agent-ada": false }, alwaysAllow: { "agent-ada": ["move"] } },
    });
    expect(planner.apply({ kind: "move", ids, to: { status: "waiting" } }, agent("t1")).status).toBe("pending");
  });

  it("follows the per-agent switch and Always allow", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "User's" } });
    const result = planner.apply({ kind: "update", entity: "task", id, patch: { priority: 1 } }, agent("t1"));
    if (result.status !== "pending") throw new Error("expected pending");
    planner.decide({ proposalId: result.proposal.id, approve: true, alwaysAllow: true });
    expect(planner.settings().approvals.alwaysAllow["agent-ada"]).toEqual(["update"]);
    expect(planner.apply({ kind: "update", entity: "task", id, patch: { priority: 2 } }, agent("t2")).status).toBe(
      "applied",
    );
    expect(planner.apply({ kind: "complete", id, done: true }, agent("t2")).status).toBe("pending");
    planner.setSettings({
      ...planner.settings(),
      approvals: { askBeforeChanges: { "agent-ada": false }, alwaysAllow: {} },
    });
    expect(planner.apply({ kind: "complete", id, done: true }, agent("t3")).status).toBe("applied");
  });

  it("lets an agent add its own draft, not another agent's", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "User's" } });
    const draft = (agentId: string) =>
      ({ kind: "draft", taskId: id, draft: { kind: "analysis", agentId, state: "ready", estimateMin: 30 } }) as const;
    expect(planner.apply(draft("agent-ada"), agent("t1")).status).toBe("applied");
    expect(planner.apply(draft("agent-bob"), agent("t1")).status).toBe("pending");
    expect(planner.task(id)?.drafts.map((entry) => entry.agentId)).toEqual(["agent-ada"]);
  });

  it("people and sync never ask", () => {
    const id = created({
      kind: "create",
      entity: "task",
      item: { title: "A", owner: { kind: "agent", agentId: "agent-ada" } },
    });
    expect(planner.apply({ kind: "complete", id, done: true }, USER).status).toBe("applied");
    expect(
      planner.apply(
        { kind: "update", entity: "task", id, patch: { title: "B" } },
        { kind: "sync", source: "apple-reminders" },
      ).status,
    ).toBe("applied");
  });

  it("keeps read-only synced items read-only", () => {
    const id = created({
      kind: "create",
      entity: "event",
      item: {
        title: "Board meeting",
        start: "2026-12-01T10:00",
        end: "2026-12-01T11:00",
        external: { source: "apple-calendar", id: "ek-1", readOnly: true },
      },
    });
    expect(() => planner.apply({ kind: "update", entity: "event", id, patch: { title: "x" } }, USER)).toThrow(
      "read-only",
    );
  });
});

describe("planner-changed", () => {
  it("sends exactly one event per op, applied or pending", () => {
    const id = created({ kind: "create", entity: "task", item: { title: "A" } });
    expect(events).toHaveLength(1);
    planner.apply(
      {
        kind: "batch",
        ops: [1, 2, 3].map((n) => ({ kind: "create", entity: "task", item: { title: `T${n}` } }) as const),
      },
      USER,
    );
    expect(events).toHaveLength(2);
    expect(events[1]?.refs).toHaveLength(3);
    planner.apply({ kind: "update", entity: "task", id, patch: { title: "B" } }, agent("t1"));
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({ changeId: null, refs: [{ entity: "task", id }] });
    expect(events[2]?.proposalId).toBeTruthy();
    planner.undo({}, USER);
    expect(events).toHaveLength(4);
    expect(events.map((event) => event.revision)).toEqual([1, 2, 3, 4]);
  });
});

describe("queries", () => {
  it("builds an agenda, finds free time and searches", () => {
    const ids = seed();
    created({ kind: "create", entity: "task", item: { title: "Late", due: { date: "2026-11-20" } } });
    const agenda = planner.agenda({ date: "2026-11-30" });
    expect(agenda.overdue.map((task) => task.title)).toEqual(["Late"]);
    expect(agenda.due.map((task: PlannerTask) => task.id)).toEqual([ids.child]);
    expect(agenda.events.map((event) => event.id)).toEqual([ids.event]);
    planner.apply({ kind: "update", entity: "task", id: ids.child, patch: { durationMin: 60 } }, USER);
    expect(
      planner.findFreeTime({
        from: "2026-11-30",
        to: "2026-11-30",
        durationMin: 60,
        dayStart: "09:00",
        dayEnd: "17:00",
      }),
    ).toEqual([
      { start: "2026-11-30T10:00", end: "2026-11-30T15:00", minutes: 300 },
      { start: "2026-11-30T16:00", end: "2026-11-30T17:00", minutes: 60 },
    ]);
    expect(planner.search({ text: "tea" }).map((hit) => hit.id)).toEqual([ids.note]);
    expect(planner.listTasks({ tag: "FilmCraft" }).tasks.map((task) => task.id)).toEqual([ids.parent]);
  });
});

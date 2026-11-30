// @vitest-environment node
// Fork (docs/fork/FEATURES.md, WP-UNDO): the journal as one app-wide undo stack. One step per agent turn,
// synced changes never undone (and said why), redo, History steps and the Trash.
import { DatabaseSync } from "node:sqlite";
import type { UndoOutcome } from "@openbot/contracts/app-undo";
import { PLANNER_PRIORITIES, type PlannerActor, type PlannerTaskInput } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { plannerStepOf } from "./planner-journal";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";
import { handlePlannerTool } from "./planner-tools";
import { handlePlannerUndoTool } from "./planner-undo-tools";

const USER: PlannerActor = { kind: "user" };
const SYNC: PlannerActor = { kind: "sync", source: "apple-calendar" };
const bot = (turnId: string, agentId = "agent-ada"): PlannerActor => ({ kind: "agent", agentId, turnId });

let db: DatabaseSync;
let planner: PlannerStore;
let tick: number;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-30T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-30T00:00:00.000Z");
  tick = 0;
  planner = new PlannerStore({
    db: () => db,
    changed: () => undefined,
    now: () => new Date(Date.UTC(2026, 10, 30, 9, 0, tick++)),
  });
});

afterEach(() => db.close());

function create(title: string, actor: PlannerActor = USER, extra: Partial<PlannerTaskInput> = {}): string {
  const result = planner.apply({ kind: "create", entity: "task", item: { ...extra, title } }, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const ref = result.refs[0];
  if (!ref) throw new Error("expected a ref");
  return ref.id;
}

function status(id: string): string | undefined {
  return planner.task(id)?.status;
}

function done(outcome: UndoOutcome) {
  if (outcome.status === "refused") throw new Error(`refused: ${outcome.message}`);
  return outcome;
}

describe("one step per agent turn", () => {
  it("a bot completes 3 tasks in one reply, and one undo reopens all 3; redo completes them again", () => {
    const ids = ["Buy milk", "Call Anna", "Send invoice"].map((title) =>
      create(title, USER, { owner: { kind: "agent", agentId: "agent-ada" }, autonomy: "owner_may_complete" }),
    );
    for (const id of ids) planner.apply({ kind: "complete", id, done: true }, bot("turn-7"));
    expect(ids.map(status)).toEqual(["done", "done", "done"]);

    const state = planner.undoState();
    expect(state.undo?.actor).toMatchObject({ kind: "agent", agentId: "agent-ada" });
    expect(state.undo?.label).toMatchObject({ verb: "complete", noun: "task", count: 3 });

    const undone = done(planner.undoStep({}, USER));
    expect(undone.status).toBe("undone");
    expect(ids.map(status)).toEqual(["inbox", "inbox", "inbox"]);

    const redone = done(planner.redoStep({}, USER));
    expect(redone.status).toBe("redone");
    expect(ids.map(status)).toEqual(["done", "done", "done"]);

    done(planner.undoStep({}, USER));
    expect(ids.map(status)).toEqual(["inbox", "inbox", "inbox"]);
  });

  it("approved proposals from one turn are one step, marked approved", () => {
    const first = create("Water plants");
    const second = create("Book train");
    const pending = [first, second].map((id) => planner.apply({ kind: "complete", id, done: true }, bot("turn-9")));
    for (const result of pending) {
      if (result.status !== "pending") throw new Error("expected a proposal");
      planner.decide({ proposalId: result.proposal.id, approve: true });
    }
    expect([first, second].map(status)).toEqual(["done", "done"]);
    expect(planner.undoState().undo).toMatchObject({ approved: true, label: { verb: "complete", count: 2 } });
    done(planner.undoStep({}, USER));
    expect([first, second].map(status)).toEqual(["inbox", "inbox"]);
  });
});

describe("undo and redo order", () => {
  it("undoes newest first, redoes in reverse, and a fresh change clears redo", () => {
    const a = create("A");
    const b = create("B");
    planner.apply({ kind: "update", entity: "task", id: a, patch: { title: "A2" } }, USER);
    planner.apply({ kind: "update", entity: "task", id: b, patch: { title: "B2" } }, USER);

    done(planner.undoStep({}, USER));
    expect(planner.task(b)?.title).toBe("B");
    done(planner.undoStep({}, USER));
    expect(planner.task(a)?.title).toBe("A");
    done(planner.redoStep({}, USER));
    expect(planner.task(a)?.title).toBe("A2");
    done(planner.redoStep({}, USER));
    expect(planner.task(b)?.title).toBe("B2");
    expect(planner.redoStep({}, USER)).toMatchObject({ status: "refused", reason: "nothing" });

    done(planner.undoStep({}, USER));
    planner.apply({ kind: "update", entity: "task", id: a, patch: { title: "A3" } }, USER);
    expect(planner.undoState().redo).toBeNull();
    expect(planner.redoStep({}, USER)).toMatchObject({ status: "refused", reason: "nothing" });
  });

  it("an older step on the same item undoes after the newer one was undone", () => {
    const a = create("A");
    const first = planner.apply({ kind: "update", entity: "task", id: a, patch: { title: "A1" } }, USER);
    planner.apply({ kind: "update", entity: "task", id: a, patch: { title: "A2" } }, USER);
    if (first.status !== "applied") throw new Error("expected applied");
    expect(planner.undoStep({ id: first.change.groupId }, USER)).toMatchObject({ reason: "conflict" });
    done(planner.undoStep({}, USER));
    done(planner.undoStep({ id: first.change.groupId }, USER));
    expect(planner.task(a)?.title).toBe("A");
  });

  it("passes over a draft run's bookkeeping", () => {
    const task = create("Write the report");
    planner.apply(
      { kind: "draft", taskId: task, draft: { kind: "analysis", agentId: "agent-ada", state: "running" } },
      bot("x"),
      {
        groupId: "run:d1",
      },
    );
    expect(planner.undoState().undo?.label.verb).toBe("create");
    expect(planner.steps(10).map((step) => step.id)).not.toContain("run:d1");
  });

  it("reads groups the page-local stacks wrote before WP-UNDO", () => {
    expect(plannerStepOf("tasks:1")).toEqual({ step: "tasks:1", kind: "do" });
    expect(plannerStepOf("undo:tasks:1")).toEqual({ step: "tasks:1", kind: "undo" });
    expect(plannerStepOf("undo:undo:tasks:1")).toEqual({ step: "tasks:1", kind: "redo" });
    expect(plannerStepOf("redo:tasks:1")).toEqual({ step: "tasks:1", kind: "redo" });
  });
});

describe("synced changes", () => {
  it("are never undone: ⌘Z skips them, and says so when they are all that is left", () => {
    expect(planner.undoStep({}, USER)).toMatchObject({ reason: "nothing" });
    const mine = create("Mine");
    planner.apply(
      {
        kind: "create",
        entity: "event",
        item: { title: "Standup", start: "2026-12-01T09:00", end: "2026-12-01T09:15" },
      },
      SYNC,
    );
    const outcome = done(planner.undoStep({}, USER));
    expect(outcome.keptSync).toEqual(["apple-calendar"]);
    expect(planner.task(mine)).toBeNull();
    const refusal = planner.undoStep({}, USER);
    expect(refusal).toMatchObject({ status: "refused", reason: "sync", keptSync: ["apple-calendar"] });
    if (refusal.status === "refused") expect(refusal.message).toMatch(/nothing to undo.*Apple Calendar/u);
  });

  it("refuse an undo that a newer synced change would lose, and say who", () => {
    const task = create("Dentist");
    planner.apply({ kind: "update", entity: "task", id: task, patch: { title: "Dentist 10:00" } }, USER);
    planner.apply(
      { kind: "update", entity: "task", id: task, patch: { title: "Dentist 11:00" } },
      { kind: "sync", source: "apple-reminders" },
    );
    const refusal = planner.undoStep({}, USER);
    expect(refusal).toMatchObject({
      status: "refused",
      reason: "sync",
      by: [{ kind: "sync", source: "apple-reminders" }],
    });
    if (refusal.status === "refused") expect(refusal.message).toMatch(/Apple Reminders changed this since/u);
    expect(planner.task(task)?.title).toBe("Dentist 11:00");
  });
});

describe("History and Trash", () => {
  it("lists steps with actor, label and state", () => {
    const task = create("Ship export fix");
    planner.apply({ kind: "trash", entity: "task", ids: [task] }, USER);
    done(planner.undoStep({}, USER));
    const steps = planner.steps(10);
    expect(steps.map((step) => [step.label.verb, step.state, step.label.title])).toEqual([
      ["trash", "undone", "Ship export fix"],
      ["create", "done", "Ship export fix"],
    ]);
  });

  it("restores trashed items, and an agent restores without approval", async () => {
    const task = create("Old idea");
    planner.apply({ kind: "trash", entity: "task", ids: [task] }, USER);
    expect(planner.trash(10)).toMatchObject([{ entity: "task", id: task, title: "Old idea" }]);
    const context = { planner, agentId: "agent-ada", threadId: null, turnId: "t1", redact: (text: string) => text };
    const listed = await Effect.runPromise(handlePlannerTool("plan_history", { trash: true }, context));
    expect(JSON.stringify(listed)).toContain("Old idea");
    await Effect.runPromise(handlePlannerTool("plan_update_task", { id: task, trash: false }, context));
    expect(planner.task(task)?.trashedAt).toBeUndefined();
    expect(planner.trash(10)).toEqual([]);
  });

  it("plan_redo redoes only the agent's own steps", async () => {
    const context = (agentId: string) => ({
      planner,
      agentId,
      threadId: null,
      turnId: `turn-${agentId}`,
      redact: (text: string) => text,
    });
    await Effect.runPromise(handlePlannerTool("plan_create_task", { title: "Draft blog" }, context("agent-ada")));
    await Effect.runPromise(handlePlannerTool("plan_undo", {}, context("agent-ada")));
    expect(planner.listTasks().tasks).toHaveLength(0);
    const refused = await Effect.runPromise(handlePlannerUndoTool("plan_redo", {}, context("agent-bob")));
    expect(JSON.stringify(refused)).toContain("nothing to redo");
    await Effect.runPromise(handlePlannerUndoTool("plan_redo", {}, context("agent-ada")));
    expect(planner.listTasks().tasks.map((task) => task.title)).toEqual(["Draft blog"]);
  });

  it("finds the step to undo quickly in a 5,000-change journal", () => {
    const ids = Array.from({ length: 50 }, (_, index) =>
      create(`Task ${index}`, USER, { owner: { kind: "agent", agentId: "agent-ada" } }),
    );
    for (let round = 0; round < 100; round++)
      for (const id of ids)
        planner.apply(
          { kind: "update", entity: "task", id, patch: { priority: PLANNER_PRIORITIES[round % 4] ?? 0 } },
          bot(`t${round}`),
        );
    const started = performance.now();
    planner.undoState();
    done(planner.undoStep({}, USER));
    planner.steps(50);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

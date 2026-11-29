// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerTask } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { handlePlannerNotesTool } from "./planner-notes-tools";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const USER: PlannerActor = { kind: "user" };

let db: DatabaseSync;
let planner: PlannerStore;
let tick: number;
let turn: number;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  tick = 0;
  turn = 0;
  planner = new PlannerStore({
    db: () => db,
    changed: () => undefined,
    now: () => new Date(Date.UTC(2026, 10, 29, 9, 0, tick++)),
  });
});

afterEach(() => db.close());

// biome-ignore lint/suspicious/noExplicitAny: tool replies are JSON
async function tool(name: string, args: unknown, agentId = "agent-ada"): Promise<any> {
  const result = await Effect.runPromise(
    handlePlannerNotesTool(name, args, {
      planner,
      agentId,
      threadId: `thread-${agentId}`,
      turnId: `turn-${turn++}`,
      timezone: "UTC",
      redact: (text) => text,
    }),
  );
  if (!result) throw new Error("not a note tool");
  const text = result.contentItems.map((part) => ("text" in part ? part.text : "")).join("");
  if (!result.success) throw new Error(text);
  return JSON.parse(text);
}

function tasks(): PlannerTask[] {
  return planner.listTasks({ includeDone: true, limit: 200 }).tasks;
}

describe("planner note tools", () => {
  it("creates a note whose to-dos are real tasks, subtasks nested", async () => {
    const reply = await tool("plan_note_create", {
      title: "Groceries",
      content: "Weekly shop #home\n\n- [ ] Buy milk #shop\n  - [ ] Oat milk\n- [x] Bread\n@event Market day",
    });
    expect(reply.status).toBe("done");
    const all = tasks();
    const milk = all.find((task) => task.title === "Buy milk");
    expect(milk?.tags).toEqual(["shop"]);
    expect(milk?.source).toBe("note");
    expect(milk?.links).toContainEqual({ kind: "note", id: reply.note.id });
    expect(all.find((task) => task.title === "Oat milk")?.parentId).toBe(milk?.id);
    expect(all.find((task) => task.title === "Bread")?.status).toBe("done");
    expect(reply.note.markdown).toContain(`- [ ] Buy milk #shop @task:${milk?.id}`);
    expect(reply.note.tags).toEqual(["home"]);
    expect(planner.listEvents({ from: "2026-11-29", to: "2026-11-29" }).map((event) => event.title)).toEqual([
      "Market day",
    ]);
  });

  it("refuses a second note with the same title unless asked", async () => {
    await tool("plan_note_create", { title: "Ideas" });
    await expect(tool("plan_note_create", { title: "ideas" })).rejects.toThrow(/exists already/u);
    expect((await tool("plan_note_create", { title: "Ideas", allowDuplicate: true })).status).toBe("done");
  });

  it("appends to the user's note without approval and never changes earlier text", async () => {
    const created = planner.apply(
      { kind: "create", entity: "note", item: { title: "Mine", bodyMd: "First line" } },
      USER,
    );
    if (created.status !== "applied") throw new Error("expected applied");
    const id = created.refs[0]?.id ?? "";
    const reply = await tool("plan_note_append", { id, content: "- [ ] Call Anna" });
    expect(reply.status).toBe("done");
    expect(reply.note.markdown).toMatch(/^First line\n\n- \[ \] Call Anna @task:[0-9a-f]+$/u);
    expect(tasks().map((task) => task.title)).toEqual(["Call Anna"]);
  });

  it("appends to a day's note, making it when missing", async () => {
    const first = await tool("plan_note_append", { date: "2026-12-01", content: "- [ ] Pack bags" });
    expect(first.note.date).toBe("2026-12-01");
    expect(first.note.title).toBe("Tue, 1 Dec 2026");
    expect(tasks()[0]?.due).toEqual({ date: "2026-12-01" });
    const second = await tool("plan_note_append", { date: "2026-12-01", content: "- [ ] Water plants" });
    expect(second.note.id).toBe(first.note.id);
    expect(second.note.markdown.split("\n")).toHaveLength(2);
  });

  it("waits for approval to rewrite, even an own note, and matches to-dos by title", async () => {
    const made = await tool("plan_note_create", {
      title: "Plan",
      content: "- [ ] Keep me\n- [ ] Drop me\n\n![pic](https://img/a.png)",
    });
    const keep = tasks().find((task) => task.title === "Keep me");
    const reply = await tool("plan_note_replace", { id: made.note.id, content: "New intro\n\n- [ ] Keep me" });
    expect(reply.status).toBe("pending");
    const decided = planner.decide({ proposalId: reply.proposalId, approve: true });
    expect(decided?.status).toBe("applied");
    const note = planner.note({ id: made.note.id });
    expect(note?.bodyMd).toBe(`New intro\n\n- [ ] Keep me @task:${keep?.id}\n\n![pic](https://img/a.png)`);
    expect(
      tasks()
        .filter((task) => !task.trashedAt)
        .map((task) => task.title),
    ).toEqual(["Keep me"]);
    expect(planner.listTasks({ includeTrashed: true, includeDone: true }).tasks).toHaveLength(2);
  });

  it("reads a note with its to-dos' live state", async () => {
    const made = await tool("plan_note_create", { title: "Live", content: "- [ ] Ship it" });
    const task = tasks()[0];
    planner.apply({ kind: "complete", id: task?.id ?? "", done: true }, USER);
    planner.apply({ kind: "update", entity: "task", id: task?.id ?? "", patch: { title: "Ship it now" } }, USER);
    const read = await tool("plan_note_read", { id: made.note.id });
    expect(read.markdown).toBe(`- [x] Ship it now @task:${task?.id}`);
    expect((await tool("plan_note_read", { title: "live" })).id).toBe(made.note.id);
  });

  it("asks before changing a note the agent does not own", async () => {
    const created = planner.apply({ kind: "create", entity: "note", item: { title: "Yours", bodyMd: "" } }, USER);
    if (created.status !== "applied") throw new Error("expected applied");
    const reply = await tool("plan_note_update", { id: created.refs[0]?.id, icon: "🦕", date: "2026-12-02" });
    expect(reply.status).toBe("pending");
    planner.decide({ proposalId: reply.proposalId, approve: true });
    expect(planner.note({ id: created.refs[0]?.id ?? "" })).toMatchObject({ icon: "🦕", date: "2026-12-02" });
  });

  it("makes a task's note: its to-dos become subtasks", async () => {
    const created = planner.apply(
      { kind: "create", entity: "task", item: { title: "Trip", owner: { kind: "user" } } },
      USER,
    );
    if (created.status !== "applied") throw new Error("expected applied");
    const taskId = created.refs[0]?.id ?? "";
    const reply = await tool("plan_note_create", { title: "Trip notes", taskId, content: "- [ ] Book train" });
    expect(reply.status).toBe("pending");
    planner.decide({ proposalId: reply.proposalId, approve: true });
    const sub = tasks().find((task) => task.title === "Book train");
    expect(sub?.parentId).toBe(taskId);
    expect(planner.task(taskId)?.noteId).toBeTruthy();
    expect(planner.notes().notes.map((note) => note.title)).not.toContain("Trip notes");
    expect(planner.notes({ parentId: taskId }).notes.map((note) => note.title)).toEqual(["Trip notes"]);
  });

  it("lists notes with snippets and tags, and finds the day note", async () => {
    await tool("plan_note_create", { title: "A", content: "# Head\n\n**Bold** start #work" });
    await tool("plan_note_create", { title: "Day", date: "2026-11-30", content: "x" });
    const page = planner.notes();
    expect(page.notes.find((note) => note.title === "A")?.snippet).toBe("Head  Bold start #work");
    expect(page.tags).toEqual([{ tag: "work", count: 1 }]);
    expect(planner.note({ date: "2026-11-30" })?.title).toBe("Day");
    expect(planner.notes({ dated: true }).notes.map((note) => note.title)).toEqual(["Day"]);
  });
});

describe("note typing sessions in the journal", () => {
  it("folds a session's saves into one undo step that restores the note", () => {
    const created = planner.apply({ kind: "create", entity: "note", item: { title: "N", bodyMd: "a" } }, USER);
    if (created.status !== "applied") throw new Error("expected applied");
    const id = created.refs[0]?.id ?? "";
    for (const body of ["ab", "abc", "abcd"])
      planner.apply({ kind: "update", entity: "note", id, patch: { bodyMd: body } }, USER, {
        groupId: "note-edit:s1",
        coalesce: true,
      });
    expect(planner.history().filter((change) => change.groupId === "note-edit:s1")).toHaveLength(1);
    expect(planner.note({ id })?.bodyMd).toBe("abcd");
    planner.undo({ groupId: "note-edit:s1" }, USER);
    expect(planner.note({ id })?.bodyMd).toBe("a");
  });
});

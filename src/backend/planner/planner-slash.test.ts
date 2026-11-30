// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { PlannerChangedEvent, PlannerTask } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { pickPlannerAssignee } from "./planner-assign";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerSlash, type PlannerSlashAgent, plannerAnalysisAllowsTool } from "./planner-slash";
import { handlePlannerSlashTool } from "./planner-slash-tools";
import { PlannerStore } from "./planner-store";
import { handlePlannerTool } from "./planner-tools";

const AGENTS: PlannerSlashAgent[] = [
  {
    id: "agent-codey",
    name: "Codey",
    title: "Software engineer",
    description: "Writes TypeScript, fixes bugs, reviews pull requests",
  },
  { id: "agent-filmy", name: "Filmy", title: "Video editor", description: "Cuts film, exports video, colour grading" },
  { id: "agent-penny", name: "Penny", title: "Bookkeeper", description: "Invoices, taxes and expenses" },
];

describe("pickPlannerAssignee", () => {
  const at = "2026-11-29T09:00:00.000Z";
  it("matches the task to the bot whose title and description fit", () => {
    expect(pickPlannerAssignee({ title: "Ship export fix", tags: ["filmcraft"], agents: AGENTS, at })).toMatchObject({
      agentId: "agent-filmy",
      method: "auto",
    });
    expect(pickPlannerAssignee({ title: "pay the invoices", agents: AGENTS, at })?.agentId).toBe("agent-penny");
    expect(pickPlannerAssignee({ title: "review pull request 12", agents: AGENTS, at })?.agentId).toBe("agent-codey");
  });

  it("says why, with the runner-up", () => {
    const pick = pickPlannerAssignee({ title: "colour grade the trailer video", agents: AGENTS, at });
    expect(pick?.reason).toContain("Filmy");
    expect(pick?.candidates?.[0]).toEqual({ agentId: "agent-filmy", score: pick?.score });
  });

  it("falls back to the chat's bot when nothing matches", () => {
    expect(pickPlannerAssignee({ title: "zzz qqq", agents: AGENTS, chatAgentId: "agent-penny", at })).toMatchObject({
      agentId: "agent-penny",
      method: "chat",
    });
    expect(pickPlannerAssignee({ title: "zzz", agents: AGENTS, at })).toBeNull();
  });
});

describe("plannerAnalysisAllowsTool", () => {
  it("lets reading tools through and stops writing ones", () => {
    for (const tool of [
      "plan_submit_draft",
      "plan_list_tasks",
      "tool_search",
      "list_tables",
      "query_data",
      "search_memories",
    ])
      expect(plannerAnalysisAllowsTool(tool)).toBe(true);
    for (const tool of [
      "plan_update_task",
      "send_message",
      "start_task",
      "execute_data",
      "tool_call",
      "remember",
      "plan_create_task",
    ])
      expect(plannerAnalysisAllowsTool(tool)).toBe(false);
  });
});

let db: DatabaseSync;
let planner: PlannerStore;
let slash: PlannerSlash;
let events: PlannerChangedEvent[];
let cards: Array<{ agentId: string; threadId: string; itemType: string }>;
let runs: Array<{ agentId: string; title: string; brief: string }>;
let tick: number;

const flush = async () => {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  vi.useRealTimers();
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  events = [];
  cards = [];
  runs = [];
  tick = 0;
  const now = () => new Date(Date.UTC(2026, 10, 29, 9, 0, tick++));
  planner = new PlannerStore({
    db: () => db,
    changed: (event) => {
      events.push(event);
      slash.changed(event);
    },
    now,
  });
  slash = new PlannerSlash({
    planner: () => planner,
    db: () => db,
    agents: () => AGENTS,
    threadOf: (agentId, agentTaskId) => (agentTaskId ? `thread-${agentTaskId}` : `thread-${agentId}`),
    messages: (_agentId, _threadId, ids) =>
      ids.map((id, index) => ({
        id,
        name: index === 0 ? "You" : "Codey",
        text: `message ${id} text`,
        createdAt: "2026-11-29T08:00:00.000Z",
      })),
    postCard: (agentId, threadId, card) => {
      cards.push({ agentId, threadId, itemType: card.itemType });
      return `card-${cards.length}`;
    },
    startRun: async (input) => {
      runs.push({ agentId: input.agentId, title: input.title, brief: input.brief });
      const run = { agentTaskId: `run-${runs.length}`, threadId: `run-thread-${runs.length}` };
      input.created(run);
      return run;
    },
    now,
  });
});

afterEach(() => {
  slash.stop();
  db.close();
});

function task(id: string): PlannerTask {
  const found = planner.task(id);
  if (!found) throw new Error("missing task");
  return found;
}

describe("PlannerSlash.quickTask", () => {
  it("creates a linked, parsed, auto-assigned task and posts its card, with no model call, fast", () => {
    const result = slash.quickTask({
      agentId: "agent-codey",
      text: "Ship export fix @friday #filmcraft !high",
      messageIds: ["m1", "m2"],
    });
    expect(result.ms).toBeLessThan(150);
    expect(result.task).toMatchObject({
      title: "Ship export fix",
      due: { date: "2026-12-04" },
      tags: ["filmcraft"],
      priority: 3,
      source: "slash",
      owner: { kind: "user" },
      assignees: ["agent-filmy"],
      assignment: { agentId: "agent-filmy", method: "auto" },
    });
    expect(result.task.links).toEqual([
      expect.objectContaining({
        kind: "chat",
        agentId: "agent-codey",
        threadId: "thread-agent-codey",
        messageId: "m1",
        messageIds: ["m1", "m2"],
        contextSnapshot: expect.stringContaining("message m2 text"),
      }),
    ]);
    expect(cards).toEqual([
      { agentId: "agent-codey", threadId: "thread-agent-codey", itemType: `planner-task:${result.task.id}` },
    ]);
    expect(runs).toEqual([]);
  });

  it("titles an empty /task from the selected message, in the side thread it was typed in", () => {
    const result = slash.quickTask({ agentId: "agent-codey", agentTaskId: "side-1", text: "", messageIds: ["m9"] });
    expect(result.task.title).toBe("message m9 text");
    expect(cards[0]?.threadId).toBe("thread-side-1");
  });

  it("starts the read-only analysis on its own; real work waits for a click", async () => {
    const result = slash.quickTask({ agentId: "agent-codey", text: "pay the invoices tmr" });
    await flush();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ agentId: "agent-penny", title: "Analysis: pay the invoices" });
    expect(runs[0]?.brief).toContain("Read only");
    const [analysis] = task(result.task.id).drafts;
    expect(analysis).toMatchObject({
      kind: "analysis",
      agentId: "agent-penny",
      state: "running",
      agentTaskId: "run-1",
    });
    expect(slash.readOnlyRun("run-1")).toBe(true);
    expect(slash.draftFor("run-1")).toEqual({ taskId: result.task.id, draftId: analysis?.id, kind: "analysis" });
    // No draft kind run started.
    expect(task(result.task.id).drafts.filter((draft) => draft.kind === "draft")).toEqual([]);
    slash.runTurnEnded("run-1", "completed", () => "1. Gather invoices\n2. Pay them\nAbout 20 minutes.");
    expect(task(result.task.id).drafts[0]).toMatchObject({ state: "ready", summary: "1. Gather invoices" });
    expect(slash.readOnlyRun("run-1")).toBe(false);
  });

  it("respects draft_only autonomy", async () => {
    planner.setSettings({ ...planner.settings(), autonomy: { default: "draft_only", perAgent: {} } });
    slash.quickTask({ agentId: "agent-codey", text: "pay the invoices" });
    await flush();
    expect(runs).toEqual([]);
  });
});

describe("drafts side by side", () => {
  it("runs 2 bots, Accept discards the other, and one undo brings the task back", async () => {
    planner.setSettings({ ...planner.settings(), autonomy: { default: "draft_only", perAgent: {} } });
    const { task: created } = slash.quickTask({ agentId: "agent-codey", text: "write the launch post" });
    slash.request({ taskId: created.id, agentIds: ["agent-codey", "agent-filmy"], kind: "draft" }, { kind: "user" });
    await flush();
    expect(runs.map((run) => run.agentId)).toEqual(["agent-codey", "agent-filmy"]);
    expect(slash.runs().map((run) => run.state)).toEqual(["running", "running"]);
    expect(slash.readOnlyRun("run-1")).toBe(false);
    // Codey hands its draft in with the tool; Filmy just answers.
    const submitted = await Effect.runPromise(
      handlePlannerSlashTool(
        "plan_submit_draft",
        { summary: "Short post", contentMd: "# Launch\nWe ship.", confidence: 0.8 },
        { slash, planner, agentId: "agent-codey", threadId: "run-thread-1", turnId: "t1", redact: (text) => text },
      ),
    );
    expect(JSON.stringify(submitted)).toContain("done");
    slash.runTurnEnded("run-2", "completed", () => "Long post\n\nWith a video.");
    const ready = task(created.id);
    expect(ready.drafts.map((draft) => [draft.agentId, draft.state])).toEqual([
      ["agent-codey", "ready"],
      ["agent-filmy", "ready"],
    ]);
    const before = structuredClone(ready);
    const codeyDraft = ready.drafts[0];
    if (!codeyDraft) throw new Error("no draft");
    const accepted = slash.accept({ taskId: created.id, draftId: codeyDraft.id }, { kind: "user" });
    expect(accepted.status).toBe("applied");
    const after = task(created.id);
    expect(after.status).toBe("done");
    expect(after.drafts.map((draft) => draft.state)).toEqual(["accepted", "discarded"]);
    if (accepted.status !== "applied") throw new Error("not applied");
    planner.undo({ groupId: accepted.change.groupId }, { kind: "user" });
    expect(task(created.id)).toEqual(before);
  });

  it("an agent accepting another bot's draft on the user's task waits for approval", async () => {
    planner.setSettings({ ...planner.settings(), autonomy: { default: "draft_only", perAgent: {} } });
    const { task: created } = slash.quickTask({ agentId: "agent-codey", text: "write the launch post" });
    slash.request({ taskId: created.id, agentIds: ["agent-filmy"], kind: "draft" }, { kind: "user" });
    await flush();
    slash.runTurnEnded("run-1", "completed", () => "Draft text");
    const draftId = task(created.id).drafts[0]?.id ?? "";
    const result = slash.accept(
      { taskId: created.id, draftId },
      { kind: "agent", agentId: "agent-codey", threadId: "thread-agent-codey", turnId: "t9" },
    );
    expect(result.status).toBe("pending");
    expect(task(created.id).status).not.toBe("done");
  });

  it("a draft request an agent made starts its run when the user approves it", async () => {
    planner.setSettings({ ...planner.settings(), autonomy: { default: "draft_only", perAgent: {} } });
    const { task: created } = slash.quickTask({ agentId: "agent-codey", text: "write the launch post" });
    const pending = slash.request(
      { taskId: created.id, agentIds: ["agent-filmy"], kind: "draft" },
      { kind: "agent", agentId: "agent-codey", threadId: "thread-agent-codey", turnId: "t1" },
    );
    expect(pending?.status).toBe("pending");
    await flush();
    expect(runs).toEqual([]);
    if (pending?.status !== "pending") throw new Error("not pending");
    planner.decide({ proposalId: pending.proposal.id, approve: true });
    await flush();
    expect(runs.map((run) => run.agentId)).toEqual(["agent-filmy"]);
  });

  it("assign changes the bot, says why, and the new bot analyzes", async () => {
    const { task: created } = slash.quickTask({ agentId: "agent-codey", text: "pay the invoices" });
    await flush();
    slash.assign({ taskId: created.id, agentId: "agent-codey" }, { kind: "user" });
    await flush();
    const changed = task(created.id);
    expect(changed.assignees[0]).toBe("agent-codey");
    expect(changed.assignment).toMatchObject({ method: "manual", reason: "You picked Codey." });
    expect(runs.map((run) => run.agentId)).toEqual(["agent-penny", "agent-codey"]);
  });
});

describe("agent-created tasks", () => {
  it("plan_create_task links the agent's chat on its own", async () => {
    const result = await Effect.runPromise(
      handlePlannerTool(
        "plan_create_task",
        { title: "Follow up with Bo" },
        { planner, agentId: "agent-codey", threadId: "thread-agent-codey", turnId: "t1", redact: (text) => text },
      ),
    );
    const id = db.prepare("SELECT task_id FROM planner_tasks").get()?.task_id;
    expect(JSON.stringify(result)).toContain("done");
    expect(task(String(id)).links).toEqual([{ kind: "chat", agentId: "agent-codey", threadId: "thread-agent-codey" }]);
  });
});

describe("with 5,000 tasks", () => {
  it("keeps /task, run lookups and the open-draft list fast", async () => {
    planner.setSettings({ ...planner.settings(), autonomy: { default: "draft_only", perAgent: {} } });
    const ops = Array.from({ length: 5_000 }, (_, index) => ({
      kind: "create" as const,
      entity: "task" as const,
      item: { title: `Seed task ${index}`, tags: [`tag${index % 20}`] },
    }));
    for (let start = 0; start < ops.length; start += 500)
      planner.apply({ kind: "batch", ops: ops.slice(start, start + 500) }, { kind: "user" });
    const { task: created } = slash.quickTask({ agentId: "agent-codey", text: "write the launch post" });
    slash.request({ taskId: created.id, agentIds: ["agent-codey", "agent-filmy"], kind: "draft" }, { kind: "user" });
    await flush();
    let started = performance.now();
    const made = slash.quickTask({ agentId: "agent-codey", text: "another one @friday #x !high" });
    expect(made.ms).toBeLessThan(150);
    expect(performance.now() - started).toBeLessThan(150);
    started = performance.now();
    expect(slash.runs()).toHaveLength(2);
    expect(performance.now() - started).toBeLessThan(150);
    // A fresh service (as after a restart) finds a run from the database.
    const fresh = new PlannerSlash({
      planner: () => planner,
      db: () => db,
      agents: () => AGENTS,
      threadOf: () => null,
      messages: () => [],
      postCard: () => "",
      startRun: async () => ({ agentTaskId: "", threadId: "" }),
    });
    started = performance.now();
    expect(fresh.draftFor("run-2")?.taskId).toBe(created.id);
    expect(fresh.draftFor("not-a-run")).toBeNull();
    for (let index = 0; index < 1_000; index += 1) fresh.readOnlyRun("not-a-run");
    expect(performance.now() - started).toBeLessThan(150);
    fresh.stop();
  });
});

// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type {
  PlannerActor,
  PlannerChangedEvent,
  PlannerEventInput,
  PlannerTask,
  PlannerTaskInput,
  PlannerView,
  PlannerViewInput,
} from "@openbot/contracts/planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  type PlannerTaskFilter,
  plannerTaskGroups,
  plannerTaskIndex,
} from "@openbot/contracts/planner-task-groups";
import {
  type PlannerViewSpec,
  plannerViewEntries,
  plannerViewPatch,
  plannerViewQueryFromTaskFilter,
  plannerViewRun,
  plannerViewSpecEqual,
  plannerViewTemplate,
  runPlannerView,
} from "@openbot/contracts/planner-views";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withTransaction } from "../database/sqlite-transaction";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema, plannerSchemaVersions } from "./planner-schema";
import { PlannerStore } from "./planner-store";
import { runPlannerViewRequest, runPlannerViewSpec } from "./planner-views";
import { handlePlannerViewsTool } from "./planner-views-tools";

const USER: PlannerActor = { kind: "user" };
const PRIORITIES = [0, 1, 2, 3] as const;
let db: DatabaseSync;
let clock: Date;
let events: PlannerChangedEvent[];

function store(): PlannerStore {
  return new PlannerStore({ db: () => db, changed: (event) => events.push(event), now: () => clock });
}

let planner: PlannerStore;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  clock = new Date("2026-11-30T09:00:00.000Z");
  events = [];
  planner = store();
});

afterEach(() => db.close());

function today(): string {
  return planner.today("UTC");
}

function task(item: PlannerTaskInput, actor: PlannerActor = USER): PlannerTask {
  const result = planner.apply({ kind: "create", entity: "task", item }, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const found = planner.task(result.refs[0]?.id ?? "");
  if (!found) throw new Error("expected a task");
  return found;
}

function event(item: PlannerEventInput): string {
  const result = planner.apply({ kind: "create", entity: "event", item }, USER);
  if (result.status !== "applied") throw new Error("expected applied");
  return result.refs[0]?.id ?? "";
}

function view(item: PlannerViewInput, actor: PlannerActor = USER): PlannerView {
  const result = planner.apply({ kind: "create", entity: "view", item }, actor);
  if (result.status !== "applied") throw new Error("expected applied");
  const found = planner.get("view", result.refs[0]?.id ?? "");
  if (!found || !("query" in found)) throw new Error("expected a view");
  return found;
}

function titles(spec: PlannerViewSpec): string[] {
  return plannerViewEntries(runPlannerViewSpec(planner, spec, { today: today() })).map((entry) => entry.item.title);
}

async function tool(name: string, args: unknown, agentId = "agent-ada") {
  const result = await Effect.runPromise(
    handlePlannerViewsTool(name, args, {
      planner,
      agentId,
      threadId: "thread-1",
      turnId: `turn-${name}`,
      timezone: "UTC",
      redact: (text) => text,
    }),
  );
  if (!result) throw new Error("expected a tool result");
  const text = result.contentItems.map((item) => ("text" in item ? item.text : "")).join("");
  return { success: result.success, json: result.success ? JSON.parse(text) : text };
}

describe("planner views schema", () => {
  it("adds the views' place columns as planner schema 3, also on a database made before it", () => {
    expect(plannerSchemaVersions(db)).toEqual(expect.arrayContaining([1, 2, 3]));
    const old = new DatabaseSync(":memory:");
    migrateOpenBotDatabase(old, { appliedAt: "2026-11-29T00:00:00.000Z" });
    old.exec("CREATE TABLE planner_schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)");
    // Version 1's views table, with a view written before the place columns existed.
    old.exec(`CREATE TABLE planner_views (view_id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order REAL NOT NULL DEFAULT 0,
      trashed_at TEXT, updated_at TEXT NOT NULL, item_json TEXT NOT NULL)`);
    old.exec("CREATE TABLE planner_tasks (task_id TEXT PRIMARY KEY, item_json TEXT NOT NULL)");
    old
      .prepare("INSERT INTO planner_views (view_id, name, updated_at, item_json) VALUES ('v1', 'Tab', 'x', ?)")
      .run(JSON.stringify({ scope: "page", page: "planner-tasks" }));
    old.exec("INSERT INTO planner_schema_migrations VALUES (1, 'planner-core', 'x'), (2, 'planner-sync', 'x')");
    applyPlannerSchema(old, "2026-11-30T00:00:00.000Z");
    expect(plannerSchemaVersions(old)).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(old.prepare("SELECT scope, page FROM planner_views").get()).toEqual({
      scope: "page",
      page: "planner-tasks",
    });
    old.close();
  });

  it("lists views by place and journals every change with an inverse", () => {
    const global = view({ name: "Everything" });
    const tab = view({ name: "Bot tab", scope: "page", page: "planner-tasks" });
    view({ name: "Calendar tab", scope: "page", page: "calendar", layout: "calendar" });
    expect(planner.listViews({ scope: "global" }).map((entry) => entry.id)).toEqual([global.id]);
    expect(planner.listViews({ scope: "page", page: "planner-tasks" }).map((entry) => entry.id)).toEqual([tab.id]);
    const before = planner.get("view", tab.id);
    planner.apply({ kind: "update", entity: "view", id: tab.id, patch: { query: { hideCompleted: true } } }, USER);
    planner.undo({}, USER);
    expect(planner.get("view", tab.id)).toEqual(before);
    planner.apply({ kind: "delete", entity: "view", ids: [tab.id] }, USER);
    expect(planner.listViews({ scope: "page", page: "planner-tasks" })).toEqual([]);
    planner.undo({}, USER);
    expect(planner.get("view", tab.id)).toEqual(before);
  });
});

describe("relative dates", () => {
  it("shows today's items in a Today view saved yesterday", () => {
    clock = new Date("2026-11-29T09:00:00.000Z");
    const saved = view({ name: "Today", ...plannerViewTemplate("today") });
    task({ title: "Due on the 29th", due: { date: "2026-11-29" } });
    task({ title: "Due today", due: { date: "2026-11-30" } });
    task({ title: "Due tomorrow", due: { date: "2026-12-01" } });
    event({ title: "Standup", start: "2026-11-30T10:00", end: "2026-11-30T10:15" });
    event({ title: "Lunch on the 29th", start: "2026-11-29T12:00", end: "2026-11-29T13:00" });
    expect(titles(saved).sort()).toEqual(["Due on the 29th", "Lunch on the 29th"]);
    clock = new Date("2026-11-30T09:00:00.000Z");
    expect(today()).toBe("2026-11-30");
    expect(titles(saved).sort()).toEqual(["Due today", "Standup"]);
    // The saved view did not change: the date is resolved when it runs.
    expect(planner.get("view", saved.id)).toEqual(saved);
  });

  it("resolves each due preset against today", () => {
    // Monday 30 Nov 2026.
    const make = (title: string, date: string) => task({ title, due: { date } });
    make("Late", "2026-11-28");
    make("Today", "2026-11-30");
    make("Sunday", "2026-12-06");
    make("Next Monday", "2026-12-07");
    make("In 20 days", "2026-12-20");
    make("January", "2027-01-05");
    task({ title: "Undated" });
    task({ title: "Week task", due: { date: "2026-11-30", period: "week" } });
    task({ title: "Done late", due: { date: "2026-11-01" }, status: "done" });
    const due = (preset: NonNullable<NonNullable<PlannerViewSpec["query"]["due"]>["preset"]>) =>
      titles({ name: preset, scope: "global", layout: "list", query: { entities: ["task"], due: { preset } } }).sort();
    expect(due("overdue")).toEqual(["Late"]);
    expect(due("today")).toEqual(["Today"]);
    expect(due("this_week")).toEqual(["Sunday", "Today", "Week task"]);
    expect(due("next_7_days")).toEqual(["Sunday", "Today", "Week task"]);
    expect(due("next_30_days")).toEqual(["In 20 days", "Next Monday", "Sunday", "Today", "Week task"]);
    expect(due("this_month")).toEqual(["Today", "Week task"]);
    expect(due("no_date")).toEqual(["Undated"]);
    expect(due("upcoming")).toEqual(["In 20 days", "January", "Next Monday", "Sunday", "Today", "Week task"].sort());
  });
});

describe("filters", () => {
  it("filters by owner bot, assignee, draft state, source, recurring, tags, folders and hide completed", () => {
    const bot: PlannerActor = { kind: "agent", agentId: "bot-a", turnId: "t1" };
    task({ title: "Mine" });
    const botTask = task({ title: "Bot's", assignees: ["bot-a"], tags: ["Work"] }, bot);
    task({ title: "Habit", repeat: { every: "day", interval: 1 }, tags: ["list:Home"] });
    task({ title: "Done", status: "done", tags: ["work"] });
    planner.apply(
      { kind: "draft", taskId: botTask.id, draft: { kind: "draft", agentId: "bot-a", state: "ready" } },
      bot,
    );
    const folder = view({ name: "Home", scope: "folder", query: { entities: ["task"], tags: ["list:Home"] } });
    const run = (query: PlannerViewSpec["query"]) =>
      titles({ name: "x", scope: "global", layout: "list", query }).sort();
    expect(run({ owners: ["bot-a"] })).toEqual(["Bot's"]);
    expect(run({ owners: ["user"] })).toEqual(["Done", "Habit", "Mine"]);
    expect(run({ assignees: ["none"] })).toEqual(["Done", "Habit", "Mine"]);
    expect(run({ drafts: ["ready"] })).toEqual(["Bot's"]);
    expect(run({ drafts: ["none"], hideCompleted: true })).toEqual(["Habit", "Mine"]);
    expect(run({ sources: ["agent"] })).toEqual(["Bot's"]);
    expect(run({ recurring: true })).toEqual(["Habit"]);
    expect(run({ tags: ["WORK"] })).toEqual(["Bot's", "Done"]);
    expect(run({ tags: ["work"], hideCompleted: true })).toEqual(["Bot's"]);
    expect(run({ folders: [folder.id] })).toEqual(["Habit"]);
  });

  it("leaves events and notes out when a task-only filter is set", () => {
    task({ title: "High", priority: 3, due: { date: "2026-11-30" } });
    event({ title: "Meeting", start: "2026-11-30T10:00", end: "2026-11-30T11:00" });
    planner.apply({ kind: "create", entity: "note", item: { title: "Notes", date: "2026-11-30" } }, USER);
    const base: PlannerViewSpec = { name: "x", scope: "global", layout: "list", query: { due: { preset: "today" } } };
    expect(titles(base).sort()).toEqual(["High", "Meeting", "Notes"]);
    expect(titles({ ...base, query: { ...base.query, priority: [3] } })).toEqual(["High"]);
    expect(
      runPlannerViewSpec(planner, { ...base, group: "type" }, { today: today() }).groups.map((group) => group.key),
    ).toEqual(["type:task", "type:event", "type:note"]);
  });
});

describe("the Tasks page and its tabs", () => {
  it("saves what the Tasks page shows: a tab from the page's filter shows the same tasks in the same order", () => {
    const tasks: PlannerTask[] = [];
    for (let index = 0; index < 120; index += 1)
      tasks.push(
        task({
          title: `Task ${index}`,
          priority: PRIORITIES[index % 4] ?? 0,
          tags: index % 3 === 0 ? ["work"] : [],
          ...(index % 5 === 0 ? {} : { due: { date: `2026-12-${String((index % 28) + 1).padStart(2, "0")}` } }),
          ...(index % 7 === 0 ? { status: "done" as const } : {}),
          ...(index % 11 === 0 ? { status: "waiting" as const } : {}),
        }),
      );
    const all = planner.all("task");
    const filters: PlannerTaskFilter[] = [
      DEFAULT_PLANNER_TASK_FILTER,
      { ...DEFAULT_PLANNER_TASK_FILTER, show: "upcoming" },
      { ...DEFAULT_PLANNER_TASK_FILTER, show: "overdue" },
      { ...DEFAULT_PLANNER_TASK_FILTER, show: "waiting" },
      { ...DEFAULT_PLANNER_TASK_FILTER, show: "done" },
      { ...DEFAULT_PLANNER_TASK_FILTER, priorities: [3, 2], tags: ["work"], includeDone: false },
      { ...DEFAULT_PLANNER_TASK_FILTER, text: "task 1" },
    ];
    for (const filter of filters)
      for (const groupBy of ["date", "status", "priority", "tag", "none"] as const) {
        const page = plannerTaskGroups(all, filter, { groupBy, sort: "due", today: today() }, plannerTaskIndex(all));
        const tab = runPlannerView(
          { query: plannerViewQueryFromTaskFilter(filter), group: groupBy, sort: "due" },
          { tasks: all },
          { today: today() },
        );
        expect(tab.groups.map((group) => [group.key, group.items.map((entry) => entry.item.id)])).toEqual(
          page.map((group) => [group.key, group.tasks.map((entry) => entry.id)]),
        );
      }
  });

  it("knows a temporary edit from the saved view and makes the Save patch", () => {
    const saved: PlannerViewSpec = { name: "A", scope: "global", layout: "list", query: { tags: ["x"] }, sort: "due" };
    const draft: PlannerViewSpec = { ...saved, query: { tags: ["x"], hideCompleted: true }, sort: undefined };
    expect(plannerViewSpecEqual(saved, { ...saved, icon: undefined })).toBe(true);
    expect(plannerViewSpecEqual(saved, draft)).toBe(false);
    expect(plannerViewPatch(saved, draft)).toEqual({ query: { tags: ["x"], hideCompleted: true }, sort: null });
  });
});

describe("agent tools", () => {
  it("creates a view as a Tasks tab without approval, and plan_run_view returns what the tab shows", async () => {
    for (let index = 0; index < 30; index += 1)
      task({ title: `T${index}`, priority: PRIORITIES[index % 4] ?? 0, due: { date: "2026-11-30" } });
    const created = await tool("plan_create_view", {
      name: "Urgent today",
      page: "tasks",
      due: "today",
      priority: [3, 2],
      groupBy: "priority",
    });
    expect(created.json.status).toBe("done");
    const tab = planner.listViews({ scope: "page", page: "planner-tasks" });
    expect(tab.map((entry) => entry.name)).toEqual(["Urgent today"]);
    expect(tab[0]?.owner).toEqual({ kind: "agent", agentId: "agent-ada" });
    expect(events.at(-1)?.refs).toEqual([{ entity: "view", id: tab[0]?.id }]);
    const ran = await tool("plan_run_view", { view: "urgent today", limit: 200 });
    const toolIds = ran.json.groups.flatMap((group: { items: { id: string }[] }) => group.items.map((item) => item.id));
    const saved = tab[0];
    if (!saved) throw new Error("expected the tab");
    // The tab runs the same function on the page's copy of the tasks.
    const page = runPlannerView(saved, { tasks: planner.all("task") }, { today: today() });
    expect(toolIds).toEqual(plannerViewEntries(page).map((entry) => entry.item.id));
    expect(ran.json.total).toBe(14);
    expect(ran.json.groups.map((group: { key: string }) => group.key)).toEqual(["priority:3", "priority:2"]);
    const ipc = runPlannerViewRequest(planner, { id: saved.id, today: today() });
    expect(ipc.rows.map((row) => row.entry.item.id)).toEqual(toolIds);
  });

  it("changes its own view freely, asks before changing the user's, and always asks before deleting", async () => {
    await tool("plan_create_view", { name: "Mine", template: "drafts_to_review" });
    const own = await tool("plan_update_view", { view: "Mine", sortBy: "title", clear: ["drafts"] });
    expect(own.json.status).toBe("done");
    expect(own.json.view.filters).toEqual({ entities: ["task"], hideCompleted: true });
    const users = view({ name: "Users" });
    const asked = await tool("plan_update_view", { view: users.id, newName: "Renamed", reason: "tidy" });
    expect(asked.json.status).toBe("pending");
    expect(planner.get("view", users.id)).toEqual(users);
    const deleted = await tool("plan_delete_view", { view: "Mine" });
    expect(deleted.json.status).toBe("pending");
    expect(
      planner
        .listViews()
        .map((entry) => entry.name)
        .sort(),
    ).toEqual(["Mine", "Users"]);
    planner.decide({ proposalId: deleted.json.proposalId, approve: true });
    expect(planner.listViews().map((entry) => entry.name)).toEqual(["Users"]);
    const listed = await tool("plan_list_views", {});
    expect(listed.json.views.map((entry: { name: string }) => entry.name)).toEqual(["Users"]);
    expect((await tool("plan_run_view", { view: "Nope" })).success).toBe(false);
  });

  it("makes the templates", async () => {
    for (const template of ["today", "this_week", "waiting_on_bots", "drafts_to_review", "overdue"])
      expect((await tool("plan_create_view", { name: template, template })).json.status).toBe("done");
    expect(planner.listViews().map((entry) => entry.query.due?.preset ?? entry.query.drafts?.[0])).toEqual([
      "today",
      "this_week",
      "running",
      "ready",
      "overdue",
    ]);
  });
});

describe("big plans", () => {
  it("runs a view over 5,000 tasks quickly and pages the rows", () => {
    const insert = db.prepare(
      `INSERT INTO planner_tasks (task_id, title, status, due_date, sort_order, updated_at, item_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    withTransaction(db, () => {
      for (let index = 0; index < 5_000; index += 1) {
        const due = index % 3 === 0 ? undefined : `2026-12-${String((index % 28) + 1).padStart(2, "0")}`;
        const item: PlannerTask = {
          id: `t${index}`,
          title: `Task ${index}`,
          status: index % 9 === 0 ? "done" : "todo",
          priority: PRIORITIES[index % 4] ?? 0,
          ...(due ? { due: { date: due } } : {}),
          tags: index % 2 ? ["work"] : [],
          order: index,
          assignees: index % 5 ? [] : ["bot-a"],
          drafts: [],
          owner: { kind: "user" },
          links: [],
          source: "ui",
          createdBy: USER,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        };
        insert.run(item.id, item.title, item.status, due ?? null, index, item.updatedAt, JSON.stringify(item));
      }
    });
    const spec: PlannerViewSpec = {
      name: "Work",
      scope: "global",
      layout: "list",
      query: { entities: ["task"], tags: ["work"], hideCompleted: true },
      group: "date",
    };
    const started = performance.now();
    const result = runPlannerViewSpec(planner, spec, { today: today() });
    const took = performance.now() - started;
    expect(result.total).toBe(2222);
    expect(took).toBeLessThan(400);
    const first = plannerViewRun(result, { viewId: null, limit: 100 });
    const second = plannerViewRun(result, { viewId: null, offset: 100, limit: 100 });
    expect(first.rows).toHaveLength(100);
    expect(first.more).toBe(true);
    expect(second.rows[0]?.entry.item.id).not.toBe(first.rows[0]?.entry.item.id);
  });
});

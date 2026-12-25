import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Effect, Result } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDatabaseHostMessage, AgentDatabaseHostProcess } from "./agent-database-protocol";
import type { AgentDatabaseCheck } from "./agent-database-rules";
import { AgentDatabaseSupervisor } from "./agent-database-supervisor";
import { AgentTables, type AgentTablesChange, touchedTables } from "./agent-tables";
import { CollectionReminders } from "./collection-reminders";
import { CollectionsStore } from "./collections-store";

const HOST = resolve(import.meta.dirname, "agent-database-host.ts");
const children: ChildProcess[] = [];
let root = "";
let tables: AgentTables;
let store: CollectionsStore;
const changes: AgentTablesChange[] = [];

function stdioHost(): AgentDatabaseHostProcess {
  const child = spawn("node", ["--disable-warning=ExperimentalWarning", HOST], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const listeners: ((message: AgentDatabaseHostMessage) => void)[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message: AgentDatabaseHostMessage = JSON.parse(line);
    for (const listener of listeners) listener(message);
  });
  return {
    send: (request) => child.stdin.write(`${JSON.stringify(request)}\n`),
    onMessage: (listener) => listeners.push(listener),
    onExit: (listener) => child.once("exit", (code) => listener(code)),
    kill: () => child.kill("SIGKILL"),
  };
}

async function run<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isFailure(result)) {
    const failure = result.failure;
    throw failure instanceof Error && "cause" in failure && failure.cause instanceof Error ? failure.cause : failure;
  }
  return result.success;
}

async function ok<A, E>(effect: Effect.Effect<AgentDatabaseCheck<A>, E>): Promise<A> {
  const result = await run(effect);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

async function refused<A, E>(effect: Effect.Effect<AgentDatabaseCheck<A>, E>): Promise<string> {
  const result = await run(effect);
  if (result.ok) throw new Error("expected a refusal");
  return result.message;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-collections-"));
  tables = new AgentTables({
    sharedRoot: root,
    agentExists: (id) => id === "agent-a" || id === "agent-b",
    supervisor: new AgentDatabaseSupervisor({ spawnHost: stdioHost }),
  });
  store = new CollectionsStore(tables);
  tables.onChanged((change) => changes.push(change));
});

afterAll(async () => {
  tables.dispose();
  await Promise.all(
    children
      .filter((child) => child.exitCode === null && child.signalCode === null)
      .map((child) => new Promise((done) => child.once("exit", done))),
  );
  await rm(root, { recursive: true, force: true });
});

describe("touched tables", () => {
  it("names the table a statement writes", () => {
    expect(touchedTables("INSERT INTO subs (name) VALUES (?)")).toEqual(["subs"]);
    expect(touchedTables('update "My Subs" set a = 1')).toEqual(["My Subs"]);
    expect(touchedTables("CREATE TABLE IF NOT EXISTS people (id)")).toEqual(["people"]);
    expect(touchedTables("WITH x AS (SELECT 1) DELETE FROM t")).toBeNull();
  });
});

describe("collections over the shared tables", () => {
  it("shows a bot's write with an event, and types its columns", async () => {
    changes.length = 0;
    await ok(
      tables.execute(
        "agent-a",
        "CREATE TABLE subscriptions (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL, renews_on TEXT, website TEXT)",
        [],
      ),
    );
    await ok(
      tables.execute(
        "agent-a",
        "INSERT INTO subscriptions (name, price, renews_on, website) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
        ["Netflix", 29, "2026-11-26", "netflix.com", "Adobe", 59, "2026-12-03", "adobe.com"],
      ),
    );
    expect(changes).toEqual([
      { tables: ["subscriptions"], source: "agent", agentId: "agent-a" },
      { tables: ["subscriptions"], source: "agent", agentId: "agent-a" },
    ]);
    const description = await run(store.describe("Subscriptions"));
    expect(description.name).toBe("subscriptions");
    expect(description.ownerAgentId).toBe("agent-a");
    expect(description.titleColumn).toBe("name");
    expect(description.editable).toBe(true);
    expect(description.columns.map((column) => [column.name, column.meta.type, column.inferred])).toEqual([
      ["id", "number", true],
      ["name", "text", true],
      ["price", "price", true],
      ["renews_on", "date", true],
      ["website", "url", true],
    ]);
    const page = await run(store.rows("subscriptions"));
    expect(page.rows.map((row) => row.cells[1])).toEqual(["Netflix", "Adobe"]);
    expect(page.complete).toBe(true);
  });

  it("hides and guards the sidecar tables", async () => {
    const listed = await ok(tables.list());
    expect(listed.map((table) => table.name)).toEqual(["subscriptions"]);
    expect(
      await refused(
        tables.execute("agent-a", "INSERT INTO _openbot_columns VALUES ('x', 'y', '{}', 'now', 'agent-a')", []),
      ),
    ).toMatch(/refused|not authorized/iu);
    expect(await refused(tables.execute("agent-a", "DROP TABLE _openbot_columns", []))).toMatch(
      /refused|not authorized/iu,
    );
    const read = await ok(tables.query("SELECT count(*) FROM _openbot_columns", []));
    expect(read.rows[0]?.[0]).toBe(0);
  });

  it("lets a user edit that query_data then reads", async () => {
    const page = await run(store.rows("subscriptions"));
    const netflix = page.rows.find((row) => row.cells[1] === "Netflix");
    if (!netflix) throw new Error("missing row");
    changes.length = 0;
    await run(store.update({ table: "subscriptions", key: netflix.key, column: "price", value: 15.49 }));
    expect(changes).toEqual([{ tables: ["subscriptions"], source: "user" }]);
    const read = await ok(tables.query("SELECT price FROM subscriptions WHERE name = ?", ["Netflix"]));
    expect(read.rows).toEqual([[15.49]]);
    const inserted = await run(store.insert({ table: "subscriptions", values: { name: "Figma" } }));
    expect(inserted.key).toBeGreaterThan(0);
    await run(store.remove({ table: "subscriptions", keys: [inserted.key ?? 0] }));
    const count = await ok(tables.query("SELECT count(*) FROM subscriptions", []));
    expect(count.rows).toEqual([[2]]);
  });

  it("keeps column types, formulas and the owner rule", async () => {
    await run(
      store.setColumnMeta(
        {
          table: "subscriptions",
          column: "renews_on",
          meta: { type: "date", repeat: { every: "month", interval: 1 }, showInCalendar: true },
        },
        { kind: "agent", agentId: "agent-a" },
      ),
    );
    const described = await run(
      store.setColumnMeta(
        { table: "subscriptions", column: "Yearly", meta: { type: "formula", formula: "{price} * 12" } },
        { kind: "user" },
      ),
    );
    const yearly = described.columns.find((column) => column.name === "Yearly");
    expect(yearly?.virtual).toBe(true);
    expect(described.columns.find((column) => column.name === "renews_on")?.inferred).toBe(false);
    await expect(
      run(
        store.setColumnMeta(
          { table: "subscriptions", column: "price", meta: { type: "price", currency: "EUR" } },
          { kind: "agent", agentId: "agent-b" },
        ),
      ),
    ).rejects.toThrow(/another agent/u);
    await expect(
      run(store.setColumnMeta({ table: "subscriptions", column: "nope", meta: { type: "text" } }, { kind: "user" })),
    ).rejects.toThrow(/no column/u);
  });

  it("feeds a renewal date to the calendar source, repeat included", async () => {
    const items = await run(store.calendar({ from: "2026-12-01", to: "2027-01-31" }));
    expect(items.map((item) => [item.title, item.date, item.repeats, item.label])).toEqual([
      ["Adobe", "2026-12-03", true, "$59"],
      ["Netflix", "2026-12-26", true, "$15.49"],
      ["Adobe", "2027-01-03", true, "$59"],
      ["Netflix", "2027-01-26", true, "$15.49"],
    ]);
  });

  it("makes a user collection that agents cannot drop, with an entry note", async () => {
    const created = await run(store.create({ name: "Warranties", template: "subscriptions" }));
    expect(created.ownerAgentId).toBe("user");
    expect(created.icon).toBe("💸");
    expect(created.columns.find((column) => column.name === "billing")?.meta.options?.length).toBe(3);
    expect(await refused(tables.remove("agent-a", "Warranties"))).toMatch(/another agent/u);
    const { key } = await run(store.insert({ table: "Warranties", values: { name: "Laptop", billing: "Yearly" } }));
    if (key === null) throw new Error("no key");
    await run(store.setEntryNote({ table: "Warranties", key, body: "Receipt in the drawer." }, { kind: "user" }));
    expect((await run(store.entryNote({ table: "Warranties", key }))).body).toBe("Receipt in the drawer.");
    await run(store.remove({ table: "Warranties", keys: [key] }));
    expect((await run(store.entryNote({ table: "Warranties", key }))).body).toBe("");
    const added = await run(store.addColumn({ table: "subscriptions", name: "seats", meta: { type: "number" } }));
    expect(added.columns.find((column) => column.name === "seats")?.inferred).toBe(false);
  });

  it("reads a 5,000-row table in pages", async () => {
    await ok(tables.execute("agent-a", "CREATE TABLE big (id INTEGER PRIMARY KEY, name TEXT, amount REAL)", []));
    await ok(
      tables.execute(
        "agent-a",
        "INSERT INTO big (name, amount) WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 5000) SELECT 'Row ' || x, x FROM n",
        [],
      ),
    );
    const page = await run(store.rows("big"));
    expect(page.rows).toHaveLength(5000);
    expect(page.complete).toBe(true);
    expect(page.rows.at(-1)?.cells[1]).toBe("Row 5000");
    expect(await run(store.version())).toBeGreaterThanOrEqual(0);
  });

  it("guesses Checkbox for a column that holds only 0/1, true/false or nothing", async () => {
    await ok(
      tables.execute(
        "agent-a",
        "CREATE TABLE flags (id INTEGER PRIMARY KEY, title TEXT, reimbursed INTEGER, shipped TEXT, seats INTEGER, empty INTEGER)",
        [],
      ),
    );
    await ok(
      tables.execute(
        "agent-a",
        "INSERT INTO flags (title, reimbursed, shipped, seats) VALUES ('a', 1, 'true', 2), ('b', 0, 'False', 1), ('c', NULL, NULL, 0)",
        [],
      ),
    );
    const types = Object.fromEntries(
      (await run(store.describe("flags"))).columns.map((column) => [column.name, column.meta.type]),
    );
    expect(types).toEqual({
      id: "number",
      title: "text",
      reimbursed: "checkbox",
      shipped: "checkbox",
      seats: "number",
      empty: "number",
    });
  });

  it("renames and deletes columns and keeps types, formulas, layouts and the title in step", async () => {
    await ok(
      tables.execute("agent-b", "CREATE TABLE gear (id INTEGER PRIMARY KEY, label TEXT, cost REAL, bought TEXT)", []),
    );
    await run(
      store.setColumnMeta(
        { table: "gear", column: "cost", meta: { type: "price", currency: "EUR" } },
        { kind: "user" },
      ),
    );
    await run(
      store.setColumnMeta(
        { table: "gear", column: "Yearly", meta: { type: "formula", formula: "{cost} * 12" } },
        { kind: "user" },
      ),
    );
    const described = await run(store.describe("gear"));
    const views = structuredClone(described.views);
    views.layouts.table.sort = { column: "cost", descending: true };
    views.layouts.table.hidden = ["bought"];
    await run(store.setViews({ table: "gear", views }));
    const renamed = await run(store.renameColumn({ table: "gear", column: "cost", to: "price" }));
    expect(renamed.columns.find((column) => column.name === "price")?.meta).toEqual({ type: "price", currency: "EUR" });
    expect(renamed.columns.find((column) => column.name === "Yearly")?.meta.formula).toBe("{price} * 12");
    expect(renamed.views.layouts.table.sort).toEqual({ column: "price", descending: true });
    const read = await ok(tables.query("SELECT price FROM gear", []));
    expect(read.columns).toEqual(["price"]);
    const dropped = await run(store.deleteColumn({ table: "gear", column: "bought" }));
    expect(dropped.columns.map((column) => column.name)).toEqual(["id", "label", "price", "Yearly"]);
    expect(dropped.views.layouts.table.hidden).toEqual([]);
    await expect(run(store.deleteColumn({ table: "gear", column: "id" }))).rejects.toThrow(/key/u);
    await ok(tables.execute("agent-b", 'ALTER TABLE gear RENAME COLUMN "price" TO "amount"', []));
    await expect
      .poll(
        async () => (await run(store.describe("gear"))).columns.find((column) => column.name === "amount")?.meta.type,
      )
      .toBe("price");
    await ok(tables.execute("agent-b", "ALTER TABLE gear RENAME TO equipment", []));
    const moved = await run(store.describe("equipment"));
    expect(moved.ownerAgentId).toBe("agent-b");
    expect(moved.columns.find((column) => column.name === "amount")?.meta).toEqual({ type: "price", currency: "EUR" });
  });

  it("sends each collection reminder once, when it is due", async () => {
    await run(
      store.setColumnMeta(
        {
          table: "subscriptions",
          column: "renews_on",
          meta: { type: "date", repeat: { every: "month", interval: 1 }, showInCalendar: true, remind: "1d" },
        },
        { kind: "user" },
      ),
    );
    const sent: string[] = [];
    const reminders = new CollectionReminders({
      collections: () => store,
      notify: ({ item, at }) => sent.push(`${item.title} ${item.date} at ${at}`),
      now: () => new Date(2026, 11, 25, 9, 30),
    });
    expect((await reminders.sweep()).length).toBe(1);
    expect(await reminders.sweep()).toEqual([]);
    expect(sent).toEqual(["Netflix 2026-12-26 at 2026-12-25T09:00"]);
    const early = new CollectionReminders({
      collections: () => store,
      notify: () => undefined,
      now: () => new Date(2026, 11, 25, 8, 59),
    });
    expect(await early.sweep()).toEqual([]);
    const read = await ok(tables.query("SELECT count(*) FROM _openbot_reminders", []));
    expect(read.rows).toEqual([[1]]);
  });
});

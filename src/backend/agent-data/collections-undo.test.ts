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
import { AgentTables, type AgentTablesChange } from "./agent-tables";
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

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-collections-undo-"));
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

// Fork (docs/fork/FEATURES.md, WP-UNDO): ⌘Z for the user's own Collections edits. A bot's execute_data is not
// on the stack, and an undo that would overwrite a bot's newer write is refused.

async function price(key: number): Promise<number | null | undefined> {
  const result = await ok(tables.query("SELECT price FROM subs WHERE _rowid_ = ?", [key]));
  const value = result.rows[0]?.[0];
  return typeof value === "number" || value === null ? value : undefined;
}

function keyOf(inserted: { key: number | null }): number {
  if (inserted.key === null) throw new Error("expected a row key");
  return inserted.key;
}

describe("undo for Collections edits", () => {
  it("edit a price cell, ⌘Z restores it, query_data sees the restored value, and redo brings it back", async () => {
    await run(store.create({ name: "subs", template: "subscriptions" }));
    const key = keyOf(await run(store.insert({ table: "subs", values: { name: "Netflix", price: 29 } })));
    await run(store.update({ table: "subs", key, column: "price", value: 35 }));
    expect(await price(key)).toBe(35);
    expect(store.undoState().undo?.label).toMatchObject({ verb: "editCell", title: "price", place: "subs" });

    const undone = await run(store.undoStep({}));
    expect(undone.status).toBe("undone");
    expect(await price(key)).toBe(29);

    const redone = await run(store.redoStep({}));
    expect(redone.status).toBe("redone");
    expect(await price(key)).toBe(35);
  });

  it("refuses to overwrite a bot's newer write, and never undoes the bot's own write", async () => {
    const key = keyOf(await run(store.insert({ table: "subs", values: { name: "Spotify", price: 10 } })));
    await run(store.update({ table: "subs", key, column: "price", value: 12 }));
    await ok(tables.execute("agent-a", "UPDATE subs SET price = 15 WHERE _rowid_ = ?", [key]));
    expect(await run(store.undoStep({}))).toMatchObject({ status: "refused", reason: "conflict" });
    expect(await price(key)).toBe(15);
  });

  it("brings removed rows back with their keys and entry notes; undoes an added row", async () => {
    const key = keyOf(await run(store.insert({ table: "subs", values: { name: "Adobe", price: 59 } })));
    await run(store.setEntryNote({ table: "subs", key, body: "Cancel in March" }, { kind: "user" }));
    await run(store.remove({ table: "subs", keys: [key] }));
    expect(await price(key)).toBeUndefined();
    await run(store.undoStep({}));
    expect(await price(key)).toBe(59);
    expect((await run(store.entryNote({ table: "subs", key }))).body).toBe("Cancel in March");
    await run(store.undoStep({}));
    expect((await run(store.entryNote({ table: "subs", key }))).body).toBe("");
    await run(store.undoStep({}));
    expect(await price(key)).toBeUndefined();
  });

  it("undoes property, layout and new-property changes", async () => {
    await run(
      store.setColumnMeta(
        { table: "subs", column: "price", meta: { type: "price", currency: "EUR" } },
        { kind: "user" },
      ),
    );
    expect((await run(store.describe("subs"))).columns.find((column) => column.name === "price")?.meta).toMatchObject({
      currency: "EUR",
    });
    await run(store.undoStep({}));
    expect((await run(store.describe("subs"))).columns.find((column) => column.name === "price")?.meta).toMatchObject({
      currency: "USD",
    });

    const before = (await run(store.describe("subs"))).views;
    await run(store.setViews({ table: "subs", views: { ...before, layout: "board" } }));
    expect((await run(store.describe("subs"))).views.layout).toBe("board");
    await run(store.undoStep({}));
    expect((await run(store.describe("subs"))).views.layout).toBe(before.layout);

    await run(store.addColumn({ table: "subs", name: "seats", meta: { type: "number" } }));
    expect((await run(store.describe("subs"))).columns.some((column) => column.name === "seats")).toBe(true);
    await run(store.undoStep({}));
    expect((await run(store.describe("subs"))).columns.some((column) => column.name === "seats")).toBe(false);
    expect(store.undoSteps(10)[0]).toMatchObject({ state: "undone", label: { verb: "addProperty", title: "seats" } });
  });
});

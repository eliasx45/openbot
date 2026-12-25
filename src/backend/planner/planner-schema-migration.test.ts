// @vitest-environment node
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { OpenBotDatabase } from "../openbot-database";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema, PLANNER_SCHEMA_VERSION, plannerSchemaVersions } from "./planner-schema";
import { PlannerStore } from "./planner-store";

const APPLIED_AT = "2026-11-29T00:00:00.000Z";
const PLANNER_TABLES = [
  "planner_change_refs",
  "planner_changes",
  "planner_events",
  "planner_habit_log", // Fork (WP-HABITS)
  "planner_magic_answers",
  "planner_magic_usage",
  "planner_notes",
  "planner_proposals",
  "planner_schema_migrations",
  "planner_settings",
  "planner_sync_links",
  "planner_sync_sources",
  "planner_tasks",
  "planner_views",
];

const directories: string[] = [];
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  databases.push(db);
  return db;
}

function start(db: DatabaseSync, appliedAt = APPLIED_AT): void {
  migrateOpenBotDatabase(db, { appliedAt, closedCleanly: true });
  applyPlannerSchema(db, appliedAt);
}

function plannerTables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'planner_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
    version: LATEST_SCHEMA_VERSION,
  });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

function schemaVersion71File(): string {
  const directory = mkdtempSync(join(tmpdir(), "planner-schema-"));
  directories.push(directory);
  const path = join(directory, "openbot.db");
  const db = open(path);
  db.exec("PRAGMA journal_mode = WAL");
  migrateOpenBotDatabase(db, { appliedAt: APPLIED_AT, throughVersion: 71 });
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 71 });
  db.prepare(`INSERT INTO projection_agent_memories
    (memory_id, agent_id, text, normalized_text, origin, source_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('memory-1', 'chief', 'Bill Acme 界', 'bill acme 界', 'manual', NULL, '2026-01-01', '2026-01-01', 2)`).run();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return path;
}

describe("planner schema", () => {
  it("is made after the numbered migrations of a new database, outside them", () => {
    const db = open(":memory:");
    migrateOpenBotDatabase(db, { appliedAt: APPLIED_AT });
    expect(plannerTables(db)).toEqual([]);
    applyPlannerSchema(db, APPLIED_AT);
    expect(plannerTables(db)).toEqual(PLANNER_TABLES);
    expect(plannerSchemaVersions(db)).toEqual(Array.from({ length: PLANNER_SCHEMA_VERSION }, (_, index) => index + 1));
    expectHealthy(db);
    const planner = new PlannerStore({ db: () => db, changed: () => undefined });
    planner.apply({ kind: "create", entity: "task", item: { title: "Works" } }, { kind: "user" });
    expect(planner.listTasks().tasks.map((task) => task.title)).toEqual(["Works"]);
  });

  it("upgrades a copy of a schema 71 database and keeps its data", () => {
    const original = schemaVersion71File();
    const copy = join(directories[0] ?? tmpdir(), "copy.db");
    copyFileSync(original, copy);
    const db = open(copy);
    expect(plannerTables(db)).toEqual([]);
    const before = db.prepare("SELECT * FROM projection_agent_memories ORDER BY memory_id").all();
    start(db);
    expect(plannerTables(db)).toEqual(PLANNER_TABLES);
    expect(db.prepare("SELECT * FROM projection_agent_memories ORDER BY memory_id").all()).toEqual(
      before.map((row) => ({ ...row, archived_at: null, last_used_at: null })),
    );
    expect(db.prepare("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1").get()).toEqual({
      version: LATEST_SCHEMA_VERSION,
    });
    expectHealthy(db);
    const fresh = open(":memory:");
    start(fresh);
    const schema = (target: DatabaseSync) =>
      target.prepare("SELECT type, name, sql FROM sqlite_master WHERE name LIKE 'planner_%' ORDER BY type, name").all();
    expect(schema(db)).toEqual(schema(fresh));
    const markers = db.prepare("SELECT * FROM planner_schema_migrations").all();
    start(db, "2026-12-01T00:00:00.000Z");
    expect(db.prepare("SELECT * FROM planner_schema_migrations").all()).toEqual(markers);
    const original71 = open(original);
    expect(plannerTables(original71)).toEqual([]);
  });

  it("is made by the app's start path on a schema 71 database, and keeps planner data across a restart", async () => {
    const path = schemaVersion71File();
    const root = join(path, "..");
    const first = new OpenBotDatabase(root);
    await runCauseEffect(first.initialize());
    expect(plannerTables(first.connection)).toEqual(PLANNER_TABLES);
    new PlannerStore({ db: () => first.connection, changed: () => undefined }).apply(
      { kind: "create", entity: "task", item: { title: "Survives" } },
      { kind: "user" },
    );
    first.close();
    const second = new OpenBotDatabase(root);
    await runCauseEffect(second.initialize());
    const planner = new PlannerStore({ db: () => second.connection, changed: () => undefined });
    expect(planner.listTasks().tasks.map((task) => task.title)).toEqual(["Survives"]);
    expect(planner.history()).toHaveLength(1);
    expectHealthy(second.connection);
    second.close();
  });

  it("rolls back the whole planner schema when a step fails, and retries at the next start", () => {
    const path = schemaVersion71File();
    const db = open(path);
    db.exec(`CREATE TABLE planner_schema_migrations (version INTEGER NOT NULL PRIMARY KEY, name TEXT NOT NULL,
      applied_at TEXT NOT NULL)`);
    db.exec(`CREATE TEMP TRIGGER planner_marker_fails BEFORE INSERT ON planner_schema_migrations
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
    expect(() => start(db)).toThrow("fixture failure");
    expect(plannerTables(db)).toEqual(["planner_schema_migrations"]);
    expect(db.isTransaction).toBe(false);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER planner_marker_fails");
    start(db);
    expect(plannerTables(db)).toEqual(PLANNER_TABLES);
    expectHealthy(db);
  });
});

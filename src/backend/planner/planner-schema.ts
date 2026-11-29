import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../database/sqlite-transaction";

const PLANNER_V1_SQL = `
  CREATE TABLE IF NOT EXISTS planner_tasks (
    task_id TEXT NOT NULL PRIMARY KEY CHECK(length(task_id) BETWEEN 1 AND 128),
    title TEXT NOT NULL CHECK(length(title) <= 500),
    status TEXT NOT NULL CHECK(status IN ('inbox', 'todo', 'in_progress', 'waiting', 'done', 'cancelled')),
    due_date TEXT CHECK(due_date IS NULL OR length(due_date) = 10),
    parent_id TEXT CHECK(parent_id IS NULL OR length(parent_id) BETWEEN 1 AND 128),
    owner_agent_id TEXT CHECK(owner_agent_id IS NULL OR length(owner_agent_id) BETWEEN 1 AND 128),
    sort_order REAL NOT NULL DEFAULT 0,
    trashed_at TEXT,
    updated_at TEXT NOT NULL,
    item_json TEXT NOT NULL CHECK(json_valid(item_json))
  );
  CREATE INDEX IF NOT EXISTS planner_tasks_open_due ON planner_tasks(due_date, sort_order)
    WHERE trashed_at IS NULL AND status NOT IN ('done', 'cancelled');
  CREATE INDEX IF NOT EXISTS planner_tasks_parent ON planner_tasks(parent_id) WHERE parent_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS planner_tasks_owner ON planner_tasks(owner_agent_id) WHERE owner_agent_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS planner_events (
    event_id TEXT NOT NULL PRIMARY KEY CHECK(length(event_id) BETWEEN 1 AND 128),
    title TEXT NOT NULL CHECK(length(title) <= 500),
    start_at TEXT NOT NULL CHECK(length(start_at) BETWEEN 10 AND 16),
    end_at TEXT NOT NULL CHECK(length(end_at) BETWEEN 10 AND 16),
    trashed_at TEXT,
    updated_at TEXT NOT NULL,
    item_json TEXT NOT NULL CHECK(json_valid(item_json))
  );
  CREATE INDEX IF NOT EXISTS planner_events_start ON planner_events(start_at) WHERE trashed_at IS NULL;
  CREATE TABLE IF NOT EXISTS planner_notes (
    note_id TEXT NOT NULL PRIMARY KEY CHECK(length(note_id) BETWEEN 1 AND 128),
    title TEXT NOT NULL CHECK(length(title) <= 500),
    note_date TEXT CHECK(note_date IS NULL OR length(note_date) = 10),
    trashed_at TEXT,
    updated_at TEXT NOT NULL,
    item_json TEXT NOT NULL CHECK(json_valid(item_json))
  );
  CREATE INDEX IF NOT EXISTS planner_notes_date ON planner_notes(note_date) WHERE note_date IS NOT NULL;
  CREATE TABLE IF NOT EXISTS planner_views (
    view_id TEXT NOT NULL PRIMARY KEY CHECK(length(view_id) BETWEEN 1 AND 128),
    name TEXT NOT NULL CHECK(length(name) <= 500),
    sort_order REAL NOT NULL DEFAULT 0,
    trashed_at TEXT,
    updated_at TEXT NOT NULL,
    item_json TEXT NOT NULL CHECK(json_valid(item_json))
  );
  CREATE TABLE IF NOT EXISTS planner_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    change_id TEXT NOT NULL UNIQUE CHECK(length(change_id) BETWEEN 1 AND 128),
    at TEXT NOT NULL,
    actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user', 'agent', 'sync')),
    agent_id TEXT CHECK(agent_id IS NULL OR length(agent_id) BETWEEN 1 AND 128),
    group_id TEXT NOT NULL CHECK(length(group_id) BETWEEN 1 AND 300),
    undoable INTEGER NOT NULL CHECK(undoable IN (0, 1)),
    undoes TEXT,
    undone_by TEXT,
    proposal_id TEXT,
    change_json TEXT NOT NULL CHECK(json_valid(change_json))
  );
  CREATE INDEX IF NOT EXISTS planner_changes_group ON planner_changes(group_id, seq);
  CREATE INDEX IF NOT EXISTS planner_changes_agent ON planner_changes(agent_id, seq) WHERE agent_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS planner_change_refs (
    seq INTEGER NOT NULL REFERENCES planner_changes(seq) ON DELETE CASCADE,
    item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 1 AND 128),
    PRIMARY KEY (item_id, seq)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS planner_proposals (
    proposal_id TEXT NOT NULL PRIMARY KEY CHECK(length(proposal_id) BETWEEN 1 AND 128),
    agent_id TEXT NOT NULL CHECK(length(agent_id) BETWEEN 1 AND 128),
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'approved', 'rejected')),
    created_at TEXT NOT NULL,
    proposal_json TEXT NOT NULL CHECK(json_valid(proposal_json))
  );
  CREATE INDEX IF NOT EXISTS planner_proposals_pending ON planner_proposals(created_at) WHERE state = 'pending';
  CREATE TABLE IF NOT EXISTS planner_settings (
    settings_key TEXT NOT NULL PRIMARY KEY CHECK(settings_key = 'settings'),
    settings_json TEXT NOT NULL CHECK(json_valid(settings_json))
  );
`;

interface PlannerSchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const PLANNER_SCHEMA_MIGRATIONS: readonly PlannerSchemaMigration[] = [
  { version: 1, name: "planner-core", sql: PLANNER_V1_SQL },
];

export const PLANNER_SCHEMA_VERSION = PLANNER_SCHEMA_MIGRATIONS.at(-1)?.version ?? 0;

const MARKER_SQL = `CREATE TABLE IF NOT EXISTS planner_schema_migrations (
  version INTEGER NOT NULL PRIMARY KEY CHECK(version >= 1),
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

export function plannerSchemaVersions(db: DatabaseSync): number[] {
  const table = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'planner_schema_migrations'")
    .get();
  if (!table) return [];
  return db
    .prepare("SELECT version FROM planner_schema_migrations ORDER BY version")
    .all()
    .map((row) => Number(row.version));
}

export function applyPlannerSchema(db: DatabaseSync, appliedAt: string): void {
  const applied = new Set(plannerSchemaVersions(db));
  const pending = PLANNER_SCHEMA_MIGRATIONS.filter((migration) => !applied.has(migration.version));
  if (pending.length === 0) return;
  withTransaction(db, () => {
    db.exec(MARKER_SQL);
    for (const migration of pending) {
      db.exec(migration.sql);
      db.prepare("INSERT INTO planner_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        appliedAt,
      );
    }
  });
}

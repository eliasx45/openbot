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

/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync", WP-SYNC): each sync source's settings and state, and
 * the links between a planner item and its outside copy (an imported event or reminder, or an OpenBot event
 * written to Apple Calendar or Google). Planner items stay the only data; these rows only say what is whose.
 * - `origin` `external`: the item came from outside. `openbot`: OpenBot's own item, written out.
 * - `remote_hash` / `local_hash`: fingerprints of the two sides at the last sync; `base_json`: the fields both
 *   sides agreed on then (a reminder's three-way merge).
 * - `state` `parked`: the source or list is off, the local copy is gone or in the trash and comes back when
 *   it is on again; `tombstone`: the user deleted the imported copy, so it is not imported again.
 */
const PLANNER_V2_SYNC_SQL = `
  CREATE TABLE IF NOT EXISTS planner_sync_sources (
    source TEXT NOT NULL PRIMARY KEY CHECK(length(source) BETWEEN 1 AND 128),
    config_json TEXT NOT NULL CHECK(json_valid(config_json)),
    state_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(state_json))
  );
  CREATE TABLE IF NOT EXISTS planner_sync_links (
    source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 128),
    external_id TEXT NOT NULL CHECK(length(external_id) BETWEEN 1 AND 1024),
    origin TEXT NOT NULL CHECK(origin IN ('external', 'openbot')),
    entity TEXT NOT NULL CHECK(entity IN ('task', 'event', 'view')),
    local_id TEXT NOT NULL CHECK(length(local_id) BETWEEN 1 AND 128),
    calendar_id TEXT,
    remote_hash TEXT,
    local_hash TEXT,
    base_json TEXT CHECK(base_json IS NULL OR json_valid(base_json)),
    state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active', 'parked', 'tombstone')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (source, external_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS planner_sync_links_local ON planner_sync_links(local_id, source);
`;

/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): where a saved view shows (global, a folder, a tag, or a page's tab), as
 * indexed columns, so the Tasks and Calendar tabs and the sidebar list read only their views.
 */
const PLANNER_V3_VIEWS_SQL = `
  ALTER TABLE planner_views ADD COLUMN scope TEXT NOT NULL DEFAULT 'global'
    CHECK(scope IN ('global', 'folder', 'tag', 'page'));
  ALTER TABLE planner_views ADD COLUMN page TEXT CHECK(page IS NULL OR length(page) BETWEEN 1 AND 64);
  UPDATE planner_views SET scope = coalesce(json_extract(item_json, '$.scope'), 'global'),
    page = json_extract(item_json, '$.page');
  CREATE INDEX IF NOT EXISTS planner_views_place ON planner_views(scope, page, sort_order) WHERE trashed_at IS NULL;
`;

/**
 * Fork (WP-MAGIC, "Magic Lines ✦"): answers cached per note and line hash (an AI answer, a value the user typed,
 * or a dismissal), and the per-note AI call counter of the cost guard. Derived data, not journaled: the note's
 * setup itself is on the note (undoable).
 */
const PLANNER_V4_MAGIC_LINES_SQL = `
  CREATE TABLE IF NOT EXISTS planner_magic_answers (
    note_id TEXT NOT NULL CHECK(length(note_id) BETWEEN 1 AND 128),
    line_hash TEXT NOT NULL CHECK(length(line_hash) BETWEEN 1 AND 64),
    answer_json TEXT CHECK(answer_json IS NULL OR json_valid(answer_json)),
    source TEXT NOT NULL CHECK(source IN ('ai', 'user', 'dismissed')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (note_id, line_hash)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS planner_magic_usage (
    note_id TEXT NOT NULL CHECK(length(note_id) BETWEEN 1 AND 128),
    day TEXT NOT NULL CHECK(length(day) = 10),
    calls INTEGER NOT NULL DEFAULT 0 CHECK(calls >= 0),
    PRIMARY KEY (note_id, day)
  ) WITHOUT ROWID;
`;

/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): one row per day a habit was checked off.
 * Written only by `PlannerStore.apply` (the `complete`, `habit` and `habit_log` ops), so it is journaled and
 * undone with its task. `planner_tasks_repeat` finds the habits among thousands of tasks without parsing each.
 */
const PLANNER_V5_HABITS_SQL = `
  CREATE TABLE IF NOT EXISTS planner_habit_log (
    task_id TEXT NOT NULL CHECK(length(task_id) BETWEEN 1 AND 128),
    day TEXT NOT NULL CHECK(length(day) = 10),
    done_at TEXT NOT NULL,
    late INTEGER NOT NULL DEFAULT 0 CHECK(late IN (0, 1)),
    agent_id TEXT CHECK(agent_id IS NULL OR length(agent_id) BETWEEN 1 AND 128),
    PRIMARY KEY (task_id, day)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS planner_habit_log_day ON planner_habit_log(day);
  CREATE INDEX IF NOT EXISTS planner_tasks_repeat ON planner_tasks(task_id)
    WHERE json_extract(item_json, '$.repeat') IS NOT NULL;
`;

interface PlannerSchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const PLANNER_SCHEMA_MIGRATIONS: readonly PlannerSchemaMigration[] = [
  { version: 1, name: "planner-core", sql: PLANNER_V1_SQL },
  { version: 2, name: "planner-sync", sql: PLANNER_V2_SYNC_SQL },
  { version: 3, name: "planner-views", sql: PLANNER_V3_VIEWS_SQL },
  { version: 4, name: "planner-magic-lines", sql: PLANNER_V4_MAGIC_LINES_SQL },
  { version: 5, name: "planner-habits", sql: PLANNER_V5_HABITS_SQL },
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

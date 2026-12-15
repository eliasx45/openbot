import type { DatabaseSync } from "node:sqlite";
import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { withTransaction } from "./database/sqlite-transaction";
import { MESSAGING_PINGS_SCHEMA_SQL } from "./migrations/0059-messaging-pings";
import type { OpenBotMigration } from "./migrations/migration";
import { MIGRATIONS } from "./migrations/registry";

const BASELINE_SCHEMA_VERSION = 8;

// Upstream's migration 70 (v0.81) adds `thread_activities_sequence` on the same columns as the fork's
// `thread_activities_thread`, and upstream's migration 73 (v0.81.3) adds `projection_turns_thread`,
// `projection_turns_provider_session` and `projection_turns_running` for the lookups of the fork's
// `turns_thread`, `turns_provider_session` and `turns_running` (SQLite picks upstream's for each). The fork's
// copies are dropped: equal indexes only slow every write.
const FORK_THREAD_CHILD_INDEX_SQL = `
  DROP INDEX IF EXISTS thread_activities_thread;
  DROP INDEX IF EXISTS turns_thread;
  DROP INDEX IF EXISTS turns_provider_session;
  DROP INDEX IF EXISTS turns_running;
`;

/** Indexes that the fork adds outside the numbered migrations (none since upstream's migration 73). */
export const FORK_SCHEMA_INDEX_NAMES: ReadonlySet<string> = new Set<string>();

export interface OpenBotMigrationOptions {
  appliedAt?: string;
  warn?: (message: string, error: unknown) => void;
  closedCleanly?: boolean;
  throughVersion?: number;
}

const logger = createOpenBotLogger("openbot-database-schema");

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? BASELINE_SCHEMA_VERSION;

export function openBotDatabaseHasSchema(db: DatabaseSync): boolean {
  return hasExistingSchema(db);
}

export function openBotDatabaseNeedsMigration(db: DatabaseSync): boolean {
  if (!hasExistingSchema(db)) return true;
  const currentVersion = latestAppliedVersion(readAppliedVersions(db));
  return MIGRATIONS.some((migration) => migration.version > currentVersion);
}

export function migrateOpenBotDatabase(db: DatabaseSync, options: OpenBotMigrationOptions = {}): void {
  if (applyOpenBotMigrations(db, options)) assertQuickCheck(db);
}

export function applyOpenBotMigrations(db: DatabaseSync, options: OpenBotMigrationOptions = {}): boolean {
  validateMigrationRegistry();
  const appliedAt = options.appliedAt ?? new Date().toISOString();
  const isNewDatabase = !hasExistingSchema(db);
  const appliedVersions = readAppliedVersions(db);
  validateAppliedVersions(appliedVersions);
  const currentVersion = latestAppliedVersion(appliedVersions);
  const throughVersion = options.throughVersion ?? LATEST_SCHEMA_VERSION;
  repairForkVersion59(db, currentVersion);
  const pending = MIGRATIONS.filter(
    (migration) => migration.version > currentVersion && migration.version <= throughVersion,
  );
  let violations: Map<string, number> | undefined;

  for (const migration of pending) {
    try {
      violations ??= readOldForeignKeyViolations(db);
      violations = runMigration(db, migration, appliedAt, violations);
    } catch (error) {
      logger.error(`OpenBot database migration to version ${migration.version} failed.`, toLogValue(error));
      throw new Error(`OpenBot database migration to version ${migration.version} failed.`, {
        cause: error,
      });
    }

    if (migration.vacuumAfterCommit && !isNewDatabase) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.exec("VACUUM");
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch (error) {
        const warn = options.warn ?? ((message: string, cause: unknown) => logger.warn(message, toLogValue(cause)));
        warn(`OpenBot database migration to version ${migration.version} succeeded, but VACUUM failed.`, error);
      }
    }
  }

  if (throughVersion >= LATEST_SCHEMA_VERSION) applyForkSchema(db);
  return pending.length > 0 || !options.closedCleanly;
}

/**
 * Fork: a database that the fork's own migration 59 (the thread child indexes, 6 Nov 2026) took to version
 * 59 never ran upstream's migration 59, the messaging pings table. Makes that table, as migration 59 would.
 */
function repairForkVersion59(db: DatabaseSync, currentVersion: number): void {
  if (currentVersion < 59) return;
  const table = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'projection_messaging_pings'")
    .get();
  if (!table) db.exec(MESSAGING_PINGS_SCHEMA_SQL);
}

/** Fork: the schema that the fork adds outside the numbered migrations. Each statement is IF NOT EXISTS. */
function applyForkSchema(db: DatabaseSync): void {
  db.exec(FORK_THREAD_CHILD_INDEX_SQL);
}

function validateMigrationRegistry(): void {
  let expectedVersion = BASELINE_SCHEMA_VERSION;
  for (const migration of MIGRATIONS) {
    if (!Number.isInteger(migration.version) || migration.version !== expectedVersion) {
      throw new Error(
        `OpenBot database migrations must be contiguous from version ${BASELINE_SCHEMA_VERSION}; expected ${expectedVersion}.`,
      );
    }
    expectedVersion += 1;
  }
}

function hasExistingSchema(db: DatabaseSync): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get(),
  );
}

function readAppliedVersions(db: DatabaseSync): number[] {
  const hasMigrationTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!hasMigrationTable) return [];
  return db
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map((row) => {
      if (!isDynamicRecord(row) || !isNumber(row.version) || !Number.isInteger(row.version)) {
        throw new Error("OpenBot database contains an invalid schema migration version.");
      }
      return row.version;
    });
}

export class NewerDatabaseError extends Error {
  constructor(databaseVersion: number, supportedVersion: number) {
    super(`OpenBot database version ${databaseVersion} is newer than this application supports (${supportedVersion}).`);
  }
}

export class DamagedDatabaseError extends Error {}

function validateAppliedVersions(versions: number[]): void {
  const newestVersion = versions.at(-1) ?? 0;
  if (newestVersion > LATEST_SCHEMA_VERSION) {
    throw new NewerDatabaseError(newestVersion, LATEST_SCHEMA_VERSION);
  }

  const baselineAndLater = versions.filter((version) => version >= BASELINE_SCHEMA_VERSION);
  if (baselineAndLater.length === 0) return;
  const applied = new Set(baselineAndLater);
  for (let version = BASELINE_SCHEMA_VERSION; version <= newestVersion; version += 1) {
    if (!applied.has(version)) {
      throw new Error(`OpenBot database migration history is missing version ${version}.`);
    }
  }
}

function latestAppliedVersion(versions: number[]): number {
  const baselineAndLater = versions.filter((version) => version >= BASELINE_SCHEMA_VERSION);
  return baselineAndLater.at(-1) ?? BASELINE_SCHEMA_VERSION - 1;
}

function runMigration(
  db: DatabaseSync,
  migration: OpenBotMigration,
  appliedAt: string,
  violationsBefore: ReadonlyMap<string, number>,
): Map<string, number> {
  if (migration.disableForeignKeys) db.exec("PRAGMA foreign_keys = OFF");
  try {
    return withTransaction(db, () => {
      migration.up(db, appliedAt);
      db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(migration.version, appliedAt);
      return assertForeignKeys(db, violationsBefore);
    });
  } finally {
    if (migration.disableForeignKeys) db.exec("PRAGMA foreign_keys = ON");
  }
}

function assertForeignKeys(db: DatabaseSync, before: ReadonlyMap<string, number>): Map<string, number> {
  const violations = readForeignKeyViolations(db);
  const added = [...violations]
    .map(([reference, count]) => [reference, count - (before.get(reference) ?? 0)] as const)
    .filter(([, count]) => count > 0);
  if (added.length > 0) {
    const total = added.reduce((sum, [, count]) => sum + count, 0);
    const references = added.map(([reference]) => reference).join(", ");
    throw new Error(`OpenBot database migration produced ${total} foreign-key violation(s) in ${references}.`);
  }
  return violations;
}

function readForeignKeyViolations(db: DatabaseSync): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of db.prepare("PRAGMA foreign_key_check").all()) {
    const reference = isDynamicRecord(row) ? `${String(row.table)} -> ${String(row.parent)}` : "unknown";
    counts.set(reference, (counts.get(reference) ?? 0) + 1);
  }
  return counts;
}

function readOldForeignKeyViolations(db: DatabaseSync): Map<string, number> {
  const violations = readForeignKeyViolations(db);
  if (violations.size > 0) {
    logger.warn("The OpenBot database has foreign-key violations from before this upgrade. They stay as they are.", {
      violations: Object.fromEntries(violations),
    });
  }
  return violations;
}

export function assertQuickCheck(db: DatabaseSync): void {
  assertQuickCheckResult(
    db
      .prepare("PRAGMA quick_check(20)")
      .all()
      .map((row) => (isDynamicRecord(row) ? row.quick_check : row)),
  );
}

export function assertQuickCheckResult(problems: readonly unknown[]): void {
  if (problems.length === 1 && problems[0] === "ok") return;
  logger.error("The OpenBot database failed its integrity check.", { problems });
  throw new DamagedDatabaseError(sourceText("error.backend.databaseIntegrity"));
}

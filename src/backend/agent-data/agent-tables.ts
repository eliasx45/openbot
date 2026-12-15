import { access, chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { COLLECTION_USER_OWNER } from "@openbot/contracts/collections";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { SharedTable } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema, Semaphore } from "effect";
import {
  AGENT_DATABASE_LIMITS,
  AGENT_DATABASE_METADATA_TABLE,
  type AgentDatabaseLimits,
  type AgentDatabaseParameter,
  type AgentDatabaseRows,
  type AgentDatabaseStatement,
  type AgentDatabaseValue,
} from "./agent-database-protocol";
import {
  type AgentDatabaseCheck,
  type AgentSchemaChange,
  checkAgentParameters,
  checkAgentSql,
  schemaChange,
} from "./agent-database-rules";
import type { AgentDatabaseSupervisor } from "./agent-database-supervisor";

export interface AgentTablesOptions {
  sharedRoot: string;
  supervisor: AgentDatabaseSupervisor;
}

export interface AgentTableSummary {
  name: string;
  ownerAgentId: string | null;
  rowCount: number | null;
  sql: string;
}

export interface AgentDatabaseQueryResult {
  columns: string[];
  rows: AgentDatabaseValue[][];
  truncated: boolean;
}

export interface AgentDatabaseWriteResult {
  changes: number;
  lastInsertRowid: number | null;
}

type AgentSchemaEdit =
  | { kind: "renameColumn"; table: string; from: string; to: string }
  | { kind: "dropColumn"; table: string; column: string }
  | { kind: "renameTable"; from: string; to: string };

export interface AgentTablesChange {
  tables: string[] | null;
  source: "agent" | "user";
  agentId?: string;
  schema?: AgentSchemaEdit;
}

const SIDECAR_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS _openbot_columns (table_name TEXT NOT NULL, column_name TEXT NOT NULL, meta TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (table_name, column_name))",
  "CREATE TABLE IF NOT EXISTS _openbot_collections (table_name TEXT PRIMARY KEY, icon TEXT, title_column TEXT, views TEXT, updated_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS _openbot_entry_notes (table_name TEXT NOT NULL, row_key INTEGER NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (table_name, row_key))",
  "CREATE TABLE IF NOT EXISTS _openbot_reminders (id TEXT PRIMARY KEY, table_name TEXT NOT NULL, sent_at TEXT NOT NULL)",
] as const;

const NAME = '("(?:[^"]|"")+"|`[^`]+`|\\[[^\\]]+\\]|[\\w$\\u0080-\\uffff]+)';
const RENAME_TABLE = new RegExp(String.raw`^\s*alter\s+table\s+${NAME}\s+rename\s+to\s+${NAME}\s*;?\s*$`, "iu");
const RENAME_COLUMN = new RegExp(
  String.raw`^\s*alter\s+table\s+${NAME}\s+rename\s+(?:column\s+)?${NAME}\s+to\s+${NAME}\s*;?\s*$`,
  "iu",
);
const DROP_COLUMN = new RegExp(String.raw`^\s*alter\s+table\s+${NAME}\s+drop\s+(?:column\s+)?${NAME}\s*;?\s*$`, "iu");

function unquoteName(name: string): string {
  if (name.startsWith('"')) return name.slice(1, -1).replaceAll('""', '"');
  if (name.startsWith("`") || name.startsWith("[")) return name.slice(1, -1);
  return name;
}

function schemaEdit(sql: string): AgentSchemaEdit | null {
  const table = RENAME_TABLE.exec(sql);
  if (table?.[1] && table[2]) return { kind: "renameTable", from: unquoteName(table[1]), to: unquoteName(table[2]) };
  const rename = RENAME_COLUMN.exec(sql);
  if (rename?.[1] && rename[2] && rename[3])
    return {
      kind: "renameColumn",
      table: unquoteName(rename[1]),
      from: unquoteName(rename[2]),
      to: unquoteName(rename[3]),
    };
  const drop = DROP_COLUMN.exec(sql);
  if (drop?.[1] && drop[2]) return { kind: "dropColumn", table: unquoteName(drop[1]), column: unquoteName(drop[2]) };
  return null;
}

function withSchema(change: AgentTablesChange, sql: string): AgentTablesChange {
  const schema = schemaEdit(sql);
  if (!schema) return change;
  const tables = schema.kind === "renameTable" ? [schema.from, schema.to] : change.tables;
  return { ...change, tables, schema };
}

const TOUCHED_TABLE =
  /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from|create\s+(?:temp\w*\s+)?(?:virtual\s+)?table(?:\s+if\s+not\s+exists)?|alter\s+table|drop\s+table(?:\s+if\s+exists)?)\s+("(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$\u0080-\uffff]+)/iu;

export function touchedTables(sql: string): string[] | null {
  const name = TOUCHED_TABLE.exec(sql)?.[1];
  if (!name) return null;
  if (name.startsWith('"')) return [name.slice(1, -1).replaceAll('""', '"')];
  if (name.startsWith("`") || name.startsWith("[")) return [name.slice(1, -1)];
  return [name];
}

const DIRECTORY = "Data";
const FILE_NAME = "agent-data.db";

const HIDDEN_TABLES = `name NOT LIKE 'sqlite~_%' ESCAPE '~' AND name NOT LIKE '~_openbot~_%' ESCAPE '~' AND name <> '${AGENT_DATABASE_METADATA_TABLE}'`;

export class AgentTables {
  readonly #directory: string;
  readonly #path: string;
  readonly #supervisor: AgentDatabaseSupervisor;
  readonly #schemaLock = Semaphore.makeUnsafe(1);
  #ready: Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> | null = null;
  readonly #listeners = new Set<(change: AgentTablesChange) => void>();

  constructor(options: AgentTablesOptions) {
    this.#directory = join(options.sharedRoot, DIRECTORY);
    this.#path = join(this.#directory, FILE_NAME);
    this.#supervisor = options.supervisor;
  }

  list(): Effect.Effect<AgentDatabaseCheck<AgentTableSummary[]>, AgentTablesError> {
    return this.#schemaLock.withPermit(this.#listWithSchemaLockHeld());
  }

  #listWithSchemaLockHeld(): Effect.Effect<AgentDatabaseCheck<AgentTableSummary[]>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentTableSummary[]>,
      AgentTablesError
    > {
      const ready = yield* this.#ensure();
      if (!ready.ok) return ready;

      const schema = yield* this.#catalogRows(
        `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES}`,
      );
      if (!schema.ok) return schema;

      const names = schema.value.map((row) => String(row[0]));
      const [owners, counts] = yield* Effect.all([this.#owners(), this.#rowCounts(names)], {
        concurrency: "unbounded",
      });
      return {
        ok: true,
        value: schema.value.map((row) => {
          const name = String(row[0]);
          return {
            name,
            ownerAgentId: owners.get(name) ?? null,
            rowCount: counts.get(name) ?? null,
            sql: row[1] === null ? "" : String(row[1]),
          };
        }),
      };
    });
  }

  listShared(): Effect.Effect<SharedTable[], AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<SharedTable[], AgentTablesError> {
      const tables = yield* this.list();
      if (!tables.ok)
        return yield* new AgentTablesError({ message: sourceText("error.backend.sharedDataUnavailable") });
      return tables.value.map(({ name, ownerAgentId, rowCount }) => ({ name, ownerAgentId, rowCount }));
    });
  }

  query(
    sql: string,
    parameters: AgentDatabaseParameter[],
    maxResultBytes: number = AGENT_DATABASE_LIMITS.maxResultBytes,
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseQueryResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseQueryResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "read");
      if (!checked.ok) return checked;
      const limit = Math.min(maxResultBytes, AGENT_DATABASE_LIMITS.maxResultBytes);
      const result = yield* this.#send({
        mode: "read",
        sql: checked.value,
        parameters,
        limits: { ...AGENT_DATABASE_LIMITS, maxResultBytes: limit, maxCellChars: limit },
      });
      if (!result.ok) return { ok: false, message: result.message };
      const { columns, rows, truncated } = result.value;
      return { ok: true, value: { columns, rows, truncated } };
    });
  }

  execute(
    agentId: string,
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "write");
      if (!checked.ok) return checked;
      const change = schemaChange(checked.value);
      const result =
        change === null
          ? yield* this.#write(checked.value, parameters, [])
          : yield* this.#schemaLock.withPermit(this.#changeSchema(agentId, change, checked.value, parameters));
      if (result.ok && (change !== null || result.value.changes > 0))
        this.#notify(withSchema({ tables: touchedTables(checked.value), source: "agent", agentId }, checked.value));
      return result;
    });
  }

  executeAsUser(
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "write");
      if (!checked.ok) return checked;
      const placeholders = checkAgentParameters(parameters, checked.value);
      if (!placeholders.ok) return placeholders;
      const change = schemaChange(checked.value);
      const result =
        change === null
          ? yield* this.#write(checked.value, placeholders.value, [])
          : yield* this.#schemaLock.withPermit(this.#changeSchemaAsUser(change, checked.value, placeholders.value));
      if (result.ok && (change !== null || result.value.changes > 0))
        this.#notify(withSchema({ tables: touchedTables(checked.value), source: "user" }, checked.value));
      return result;
    });
  }

  read(
    sql: string,
    parameters: AgentDatabaseParameter[],
    limits: Partial<AgentDatabaseLimits> = {},
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseQueryResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseQueryResult>,
      AgentTablesError
    > {
      const checked = yield* this.#prepare(sql, "read");
      if (!checked.ok) return checked;
      const result = yield* this.#send({ mode: "read", sql: checked.value, parameters, limits });
      if (!result.ok) return { ok: false, message: result.message };
      const { columns, rows, truncated } = result.value;
      return { ok: true, value: { columns, rows, truncated } };
    });
  }

  writeSidecar(
    sql: string,
    parameters: AgentDatabaseParameter[],
    change: AgentTablesChange | null,
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const ready = yield* this.#ensure();
      if (!ready.ok) return ready;
      const result = yield* this.#send({ mode: "write", sql, parameters, provision: true });
      if (!result.ok) return { ok: false, message: result.message };
      if (change) this.#notify(change);
      return { ok: true, value: { changes: result.value.changes, lastInsertRowid: result.value.lastInsertRowid } };
    });
  }

  dataVersion(): Effect.Effect<number, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<number, AgentTablesError> {
      const ready = yield* this.#ensure();
      if (!ready.ok) return 0;
      const result = yield* this.#send({ mode: "read", sql: "PRAGMA data_version" });
      if (!result.ok) return 0;
      const value = result.value.rows[0]?.[0];
      return typeof value === "number" ? value : 0;
    });
  }

  owners(): Effect.Effect<Map<string, string>, AgentTablesError> {
    return this.#owners();
  }

  onChanged(listener: (change: AgentTablesChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(change: AgentTablesChange): void {
    for (const listener of this.#listeners) {
      try {
        listener(change);
      } catch {}
    }
  }

  remove(agentId: string, name: string): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    const remove = Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<string>,
      AgentTablesError
    > {
      const table = yield* this.#find(name);
      if (!table.ok) return table;

      const owner = table.value.ownerAgentId;
      if (owner !== null && owner !== agentId) {
        return {
          ok: false,
          message: `${table.value.name} was created by another agent. Ask that agent to remove it, or the user can remove it in agent settings.`,
        };
      }
      const dropped = yield* this.#drop(table.value.name);
      if (dropped.ok) this.#notify({ tables: [table.value.name], source: "agent", agentId });
      return dropped;
    });
    return this.#schemaLock.withPermit(remove);
  }

  removeAsUser(name: string): Effect.Effect<void, AgentTablesError> {
    const remove = Effect.gen({ self: this }, function* (): Effect.fn.Return<void, AgentTablesError> {
      const table = yield* this.#find(name);
      if (!table.ok) return yield* new AgentTablesError({ message: table.message });
      const dropped = yield* this.#drop(table.value.name);
      if (!dropped.ok) return yield* new AgentTablesError({ message: dropped.message });
      this.#notify({ tables: [table.value.name], source: "user" });
    });
    return this.#schemaLock.withPermit(remove);
  }

  prewarm(): Effect.Effect<void> {
    return Effect.tryPromise(() => access(this.#path)).pipe(
      Effect.andThen(Effect.try(() => this.#supervisor.prewarm())),
      Effect.ignore,
    );
  }

  dispose(): void {
    this.#supervisor.dispose();
  }

  #changeSchema(
    agentId: string,
    change: AgentSchemaChange,
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const existing = yield* this.#tableNames();
      if (!existing.ok) return existing;
      if (change === "create" && existing.value.length >= INPUT_LIMITS.sharedTables) {
        return {
          ok: false,
          message: `There are already ${INPUT_LIMITS.sharedTables} tables. Add columns or rows to a table that exists, or remove one you created.`,
        };
      }
      const protectedTables = yield* this.#tablesNotOwnedBy(agentId);
      return yield* Effect.uninterruptible(
        Effect.gen({ self: this }, function* (): Effect.fn.Return<
          AgentDatabaseCheck<AgentDatabaseWriteResult>,
          AgentTablesError
        > {
          const result = yield* this.#write(sql, parameters, protectedTables);
          if (!result.ok) return result;
          yield* this.#followTableRename(sql);
          yield* this.#forgetRemovedTables();
          yield* this.#claimNewTables(agentId, existing.value);
          return result;
        }),
      );
    });
  }

  #changeSchemaAsUser(
    change: AgentSchemaChange,
    sql: string,
    parameters: AgentDatabaseParameter[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const existing = yield* this.#tableNames();
      if (!existing.ok) return existing;
      if (change === "create" && existing.value.length >= INPUT_LIMITS.sharedTables) {
        return {
          ok: false,
          message: `There are already ${INPUT_LIMITS.sharedTables} tables. Remove one before you make another.`,
        };
      }
      return yield* Effect.uninterruptible(
        Effect.gen({ self: this }, function* (): Effect.fn.Return<
          AgentDatabaseCheck<AgentDatabaseWriteResult>,
          AgentTablesError
        > {
          const result = yield* this.#write(sql, parameters, []);
          if (!result.ok) return result;
          yield* this.#followTableRename(sql);
          yield* this.#forgetRemovedTables();
          yield* this.#claimNewTables(COLLECTION_USER_OWNER, existing.value);
          return result;
        }),
      );
    });
  }

  #write(
    sql: string,
    parameters: AgentDatabaseParameter[],
    protectedTables: string[],
  ): Effect.Effect<AgentDatabaseCheck<AgentDatabaseWriteResult>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseWriteResult>,
      AgentTablesError
    > {
      const result = yield* this.#send({ mode: "write", sql, parameters, protectedTables });
      if (!result.ok) return { ok: false, message: result.message };
      const { changes, lastInsertRowid } = result.value;
      return { ok: true, value: { changes, lastInsertRowid } };
    });
  }

  #drop(name: string): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string>, AgentTablesError> {
      const result = yield* this.#send({ mode: "write", sql: `DROP TABLE "${quote(name)}"`, provision: true });
      if (!result.ok) return { ok: false, message: result.message };
      yield* this.#forgetRemovedTables();
      return { ok: true, value: name };
    });
  }

  #find(name: string): Effect.Effect<AgentDatabaseCheck<AgentTableSummary>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentTableSummary>,
      AgentTablesError
    > {
      const wanted = name.trim().toLowerCase();
      const tables = yield* this.#listWithSchemaLockHeld();
      if (!tables.ok) return tables;
      const table = tables.value.find((entry) => entry.name.toLowerCase() === wanted);
      if (!table) return { ok: false, message: `There is no table called ${name}.` };
      return { ok: true, value: table };
    });
  }

  #prepare(sql: string, mode: "read" | "write"): Effect.Effect<AgentDatabaseCheck<string>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string>, AgentTablesError> {
      const ready = yield* this.#ensure();
      if (!ready.ok) return ready;
      return checkAgentSql(sql, mode);
    });
  }

  #ensure(): Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> {
    return Effect.gen({ self: this }, function* () {
      this.#ready ??= yield* Effect.cached(this.#provision());
      return yield* this.#ready;
    });
  }

  #provision(): Effect.Effect<AgentDatabaseCheck<true>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<true>, AgentTablesError> {
      yield* tableIO(() => mkdir(this.#directory, { recursive: true, mode: 0o700 }));
      const created = yield* this.#send({
        mode: "write",
        provision: true,
        sql: `CREATE TABLE IF NOT EXISTS ${AGENT_DATABASE_METADATA_TABLE} (table_name TEXT PRIMARY KEY, owner_agent_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
      });
      if (!created.ok) {
        this.#ready = null;
        return { ok: false, message: created.message };
      }
      for (const statement of SIDECAR_SCHEMA) {
        const sidecar = yield* this.#send({ mode: "write", provision: true, sql: statement });
        if (!sidecar.ok) {
          this.#ready = null;
          return { ok: false, message: sidecar.message };
        }
      }
      yield* tableIO(() => chmod(this.#path, 0o600)).pipe(Effect.catch(() => Effect.void));
      return { ok: true, value: true };
    });
  }

  #followTableRename(sql: string): Effect.Effect<void, AgentTablesError> {
    return Effect.gen({ self: this }, function* () {
      const edit = schemaEdit(sql);
      if (edit?.kind !== "renameTable") return;
      for (const table of [
        AGENT_DATABASE_METADATA_TABLE,
        "_openbot_columns",
        "_openbot_collections",
        "_openbot_entry_notes",
        "_openbot_reminders",
      ])
        yield* this.#send({
          mode: "write",
          provision: true,
          sql: `UPDATE ${table} SET table_name = ? WHERE lower(table_name) = lower(?)`,
          parameters: [edit.to, edit.from],
        });
    });
  }

  #forgetRemovedTables(): Effect.Effect<void, AgentTablesError> {
    return Effect.gen({ self: this }, function* () {
      for (const table of [
        AGENT_DATABASE_METADATA_TABLE,
        "_openbot_columns",
        "_openbot_collections",
        "_openbot_entry_notes",
        "_openbot_reminders",
      ])
        yield* this.#send({
          mode: "write",
          provision: true,
          sql: `DELETE FROM ${table} WHERE table_name NOT IN (SELECT name FROM sqlite_master WHERE type = 'table')`,
        });
    });
  }

  #claimNewTables(agentId: string, existing: string[]): Effect.Effect<void, AgentTablesError> {
    return Effect.asVoid(
      this.#send({
        mode: "write",
        provision: true,
        sql: `INSERT OR IGNORE INTO ${AGENT_DATABASE_METADATA_TABLE} (table_name, owner_agent_id, created_at) SELECT name, ?, ? FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES} AND name NOT IN (SELECT value FROM json_each(?))`,
        parameters: [agentId, new Date().toISOString(), JSON.stringify(existing)],
      }),
    );
  }

  #catalogRows(sql: string, parameters: AgentDatabaseParameter[] = []) {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseValue[][]>,
      AgentTablesError
    > {
      const rows: AgentDatabaseValue[][] = [];
      for (;;) {
        const page = yield* this.#send({
          mode: "read",
          sql: `${sql} ORDER BY 1 LIMIT -1 OFFSET ?`,
          parameters: [...parameters, rows.length],
        });
        if (!page.ok) return page;
        rows.push(...page.value.rows);
        if (!page.value.truncated) return { ok: true, value: rows };
      }
    });
  }

  #tableNames(): Effect.Effect<AgentDatabaseCheck<string[]>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<AgentDatabaseCheck<string[]>, AgentTablesError> {
      const result = yield* this.#catalogRows(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND ${HIDDEN_TABLES}`,
      );
      if (!result.ok) return { ok: false, message: result.message };
      return { ok: true, value: result.value.map((row) => String(row[0])) };
    });
  }

  #owners(): Effect.Effect<Map<string, string>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<Map<string, string>, AgentTablesError> {
      const result = yield* this.#catalogRows(
        `SELECT table_name, owner_agent_id FROM ${AGENT_DATABASE_METADATA_TABLE}`,
      );
      const owners = new Map<string, string>();
      if (!result.ok) return owners;
      for (const row of result.value) {
        if (typeof row[0] === "string" && typeof row[1] === "string" && row[1].length > 0) owners.set(row[0], row[1]);
      }
      return owners;
    });
  }

  #tablesNotOwnedBy(agentId: string): Effect.Effect<string[], AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<string[], AgentTablesError> {
      const owners = yield* this.#owners();
      return [...owners].filter(([, owner]) => owner !== agentId).map(([table]) => table);
    });
  }

  #rowCounts(names: string[]): Effect.Effect<Map<string, number>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<Map<string, number>, AgentTablesError> {
      if (names.length === 0) return new Map();
      const sql = names
        .map((name) => `SELECT ? AS name, COUNT(*) AS row_count FROM "${quote(name)}"`)
        .join(" UNION ALL ");
      const result = yield* this.#catalogRows(sql, names);
      if (!result.ok) return new Map();
      const counts = new Map<string, number>();
      for (const row of result.value) {
        if (typeof row[0] === "string" && typeof row[1] === "number") counts.set(row[0], row[1]);
      }
      return counts;
    });
  }

  #send(request: {
    mode: "read" | "write";
    sql: string;
    parameters?: AgentDatabaseParameter[];
    protectedTables?: string[];
    provision?: boolean;
    limits?: Partial<AgentDatabaseLimits>;
  }): Effect.Effect<AgentDatabaseCheck<AgentDatabaseRows>, AgentTablesError> {
    return Effect.gen({ self: this }, function* (): Effect.fn.Return<
      AgentDatabaseCheck<AgentDatabaseRows>,
      AgentTablesError
    > {
      const statement: Omit<AgentDatabaseStatement, "id"> = {
        kind: "statement",
        databasePath: this.#path,
        mode: request.mode,
        provision: request.provision ?? false,
        protectedTables: request.protectedTables ?? [],
        sql: request.sql,
        parameters: request.parameters ?? [],
        limits: { ...AGENT_DATABASE_LIMITS, ...request.limits },
      };
      let outcome = yield* this.#supervisor.send(statement);
      if (!outcome.ok && outcome.failure.kind === "missing" && !statement.provision) {
        yield* this.#supervisor.send({ kind: "close", databasePath: this.#path });
        this.#ready = null;
        const ready = yield* this.#ensure();
        if (!ready.ok) return ready;
        outcome = yield* this.#supervisor.send(statement);
      }
      return outcome.ok ? { ok: true, value: outcome.result } : { ok: false, message: outcome.failure.message };
    });
  }
}

function quote(name: string): string {
  return name.replaceAll('"', '""');
}

class AgentTablesError extends Schema.TaggedError<AgentTablesError>()("AgentTablesError", { message: Schema.String }) {}

function tableIO<A>(operation: () => Promise<A>): Effect.Effect<A, AgentTablesError> {
  return Effect.tryPromise({
    try: operation,
    catch: (error) => new AgentTablesError({ message: error instanceof Error ? error.message : String(error) }),
  });
}

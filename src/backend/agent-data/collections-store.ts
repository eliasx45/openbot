import { randomUUID } from "node:crypto";
import type { UndoOutcome, UndoState, UndoStep } from "@openbot/contracts/app-undo";
import {
  formatPrice,
  guessTitleColumn,
  inferCollectionMeta,
  occurrencesBetween,
  parseCollectionDate,
  parsePrice,
  resolveRepeat,
} from "@openbot/contracts/collection-values";
import {
  COLLECTION_LAYOUTS,
  COLLECTION_LIMITS,
  COLLECTION_USER_OWNER,
  type CollectionCalendarItem,
  type CollectionCalendarQuery,
  type CollectionCell,
  type CollectionColumn,
  type CollectionDescription,
  type CollectionEntryNote,
  type CollectionInfo,
  type CollectionPropertyMeta,
  type CollectionPropertyType,
  type CollectionRow,
  type CollectionRowsPage,
  type CollectionTemplate,
  type CollectionViews,
  defaultCollectionViews,
  isCollectionPropertyMeta,
  isCollectionViews,
} from "@openbot/contracts/collections";
import { Effect, Result, Schema } from "effect";
import type { AgentDatabaseParameter, AgentDatabaseValue } from "./agent-database-protocol";
import type { AgentDatabaseCheck } from "./agent-database-rules";
import type { AgentTableSummary, AgentTables, AgentTablesChange } from "./agent-tables";
import {
  type CollectionsChange,
  type CollectionsNoteSnapshot,
  type CollectionsRowSnapshot,
  CollectionsUndoStack,
  collectionsStep,
} from "./collections-undo";

export class CollectionsFailed extends Schema.TaggedError<CollectionsFailed>()("CollectionsFailed", {
  cause: Schema.Unknown,
}) {}

export type CollectionActor = { kind: "user" } | { kind: "agent"; agentId: string };

const PAGE_ROWS = 2_000;
const READ_LIMITS = { maxRows: PAGE_ROWS, maxResultBytes: 8_000_000, maxCellChars: COLLECTION_LIMITS.text };
const KEY_COLUMN = "__openbot_key";
const DELETE_CHUNK = 90;

const SUBSCRIPTIONS: { name: string; sql: string; meta: CollectionPropertyMeta }[] = [
  { name: "price", sql: "REAL", meta: { type: "price", currency: "USD", summary: "sum" } },
  {
    name: "billing",
    sql: "TEXT",
    meta: {
      type: "select",
      options: [
        { name: "Monthly", color: "blue" },
        { name: "Yearly", color: "purple" },
        { name: "Weekly", color: "amber" },
      ],
    },
  },
  {
    name: "renews",
    sql: "TEXT",
    meta: {
      type: "date",
      repeatColumn: "billing",
      repeat: { every: "month", interval: 1 },
      showInCalendar: true,
      remind: "1d",
    },
  },
  {
    name: "category",
    sql: "TEXT",
    meta: {
      type: "select",
      options: [
        { name: "Streaming", color: "red" },
        { name: "Software", color: "orange" },
        { name: "Music", color: "pink" },
        { name: "News", color: "teal" },
        { name: "Fitness", color: "green" },
        { name: "Other", color: "purple" },
      ],
    },
  },
  { name: "active", sql: "INTEGER", meta: { type: "checkbox" } },
  { name: "website", sql: "TEXT", meta: { type: "url" } },
];

function fail(message: string): CollectionsFailed {
  return new CollectionsFailed({ cause: new Error(message) });
}

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function cellOf(value: AgentDatabaseValue | undefined): CollectionCell {
  if (value === undefined || value === null) return null;
  if (typeof value === "object") return null;
  return value;
}

function sqlTypeFor(type: CollectionPropertyType) {
  if (type === "number" || type === "price") return "REAL";
  if (type === "checkbox") return "INTEGER";
  return "TEXT";
}

interface StoredColumn {
  name: string;
  sqlType: string;
  primaryKey: boolean;
  notNull: boolean;
  hasDefault: boolean;
}

interface TableShape {
  summary: AgentTableSummary;
  stored: StoredColumn[];
  description: CollectionDescription;
}

export class CollectionsStore {
  readonly #tables: AgentTables;
  /** Fork (WP-UNDO): the user's own edits, for ⌘Z. Agents' writes are not on it. */
  readonly #undo: CollectionsUndoStack;

  constructor(tables: AgentTables, now?: () => Date) {
    this.#tables = tables;
    tables.onChanged((change) => {
      const edit = change.schema;
      if (change.source !== "agent" || !edit || edit.kind === "renameTable") return;
      void Effect.runPromise(Effect.ignore(this.#followColumn(edit, change)));
    });
    this.#undo = new CollectionsUndoStack(now);
  }

  onChanged(listener: (change: AgentTablesChange) => void): () => void {
    return this.#tables.onChanged(listener);
  }

  list(): Effect.Effect<CollectionInfo[], CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const tables = yield* this.#check(this.#tables.list());
      const extras = yield* this.#collectionRows();
      return tables.map((table) => ({
        name: table.name,
        ownerAgentId: table.ownerAgentId,
        rowCount: table.rowCount,
        icon: extras.get(table.name)?.icon ?? null,
      }));
    });
  }

  describe(name: string): Effect.Effect<CollectionDescription, CollectionsFailed> {
    return Effect.map(this.#shape(name), (shape) => shape.description);
  }

  rows(name: string): Effect.Effect<CollectionRowsPage, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(name);
      const dataVersion = yield* this.version();
      const stored = shape.stored.map((column) => column.name);
      const all = yield* this.#readAll(shape, stored);
      return { table: shape.description.name, rows: all.rows, complete: all.complete, dataVersion };
    });
  }

  version(): Effect.Effect<number, CollectionsFailed> {
    return this.#tables.dataVersion().pipe(Effect.mapError((cause) => new CollectionsFailed({ cause })));
  }

  update(input: { table: string; key: number; column: string; value: CollectionCell }) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#editable(input.table);
      const column = yield* this.#storedColumn(shape, input.column);
      const table = shape.description.name;
      const before = yield* this.#readCell(table, input.key, column.name);
      yield* this.#userWrite(`UPDATE ${quote(table)} SET ${quote(column.name)} = ? WHERE _rowid_ = ?`, [
        input.value,
        input.key,
      ]);
      const after = yield* this.#readCell(table, input.key, column.name);
      if (before !== after)
        this.#undo.record({ kind: "cell", table, key: input.key, column: column.name, before, after });
    });
  }

  insert(input: { table: string; values: Record<string, CollectionCell> }) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#editable(input.table);
      const values = new Map<string, CollectionCell>();
      for (const [name, value] of Object.entries(input.values))
        values.set((yield* this.#storedColumn(shape, name)).name, value);
      for (const column of shape.stored) {
        if (values.has(column.name) || column.hasDefault) continue;
        if (column.primaryKey && /INT/iu.test(column.sqlType)) continue;
        if (column.primaryKey) values.set(column.name, randomUUID());
        else if (column.notNull) values.set(column.name, /INT|REAL|FLOA|DOUB|NUM|DEC/iu.test(column.sqlType) ? 0 : "");
      }
      const names = [...values.keys()];
      const sql =
        names.length === 0
          ? `INSERT INTO ${quote(shape.description.name)} DEFAULT VALUES`
          : `INSERT INTO ${quote(shape.description.name)} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`;
      const written = yield* this.#userWrite(sql, [...values.values()]);
      const columns = this.#rowColumns(shape);
      const inserted = written.lastInsertRowid;
      const [row] = inserted === null ? [] : yield* this.#readRows(shape.description.name, columns, [inserted]);
      if (row) this.#undo.record({ kind: "insert", table: shape.description.name, columns, row });
      return { key: written.lastInsertRowid };
    });
  }

  remove(input: { table: string; keys: number[] }) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#editable(input.table);
      const name = shape.description.name;
      const columns = this.#rowColumns(shape);
      const rows = yield* this.#readRows(name, columns, input.keys);
      const notes = yield* this.#readNotes(name, input.keys);
      for (let start = 0; start < input.keys.length; start += DELETE_CHUNK) {
        const chunk = input.keys.slice(start, start + DELETE_CHUNK);
        const marks = chunk.map(() => "?").join(", ");
        yield* this.#userWrite(`DELETE FROM ${quote(name)} WHERE _rowid_ IN (${marks})`, chunk);
        yield* this.#sidecar(
          `DELETE FROM _openbot_entry_notes WHERE table_name = ? AND row_key IN (${marks})`,
          [name, ...chunk],
          { tables: [name], source: "user" },
        );
      }
      if (rows.length > 0) this.#undo.record({ kind: "remove", table: name, columns, rows, notes });
    });
  }

  removeTable(table: string) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(table);
      yield* this.#tables
        .removeAsUser(shape.description.name)
        .pipe(Effect.mapError((cause) => new CollectionsFailed({ cause })));
    });
  }

  create(input: { name: string; template: CollectionTemplate }) {
    return Effect.gen({ self: this }, function* () {
      const name = input.name.trim();
      if (name.length === 0 || name.toLowerCase().startsWith("sqlite_") || name.toLowerCase().startsWith("_openbot_"))
        return yield* fail("Choose another name for the collection.");
      const existing = yield* this.#check(this.#tables.list());
      if (existing.some((table) => table.name.toLowerCase() === name.toLowerCase()))
        return yield* fail(`There is already a table called ${name}.`);
      const extra = input.template === "subscriptions" ? SUBSCRIPTIONS : [];
      const columns = [
        "id INTEGER PRIMARY KEY",
        "name TEXT NOT NULL DEFAULT ''",
        ...extra.map((column) => `${quote(column.name)} ${column.sql}`),
      ];
      yield* this.#userWrite(`CREATE TABLE ${quote(name)} (${columns.join(", ")})`, []);
      for (const column of extra) yield* this.#putMeta(name, column.name, column.meta, { kind: "user" });
      if (input.template === "subscriptions") yield* this.setIcon({ table: name, icon: "💸" }, false);
      return yield* this.describe(name);
    });
  }

  renameColumn(input: {
    table: string;
    column: string;
    to: string;
  }): Effect.Effect<CollectionDescription, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const to = input.to.trim();
      const column = shape.description.columns.find((entry) => entry.name.toLowerCase() === input.column.toLowerCase());
      if (!column) return yield* fail(`${table} has no column called ${input.column}.`);
      if (to.length === 0 || to === KEY_COLUMN) return yield* fail("Give the property a name.");
      if (to === column.name) return shape.description;
      if (shape.description.columns.some((entry) => entry !== column && entry.name.toLowerCase() === to.toLowerCase()))
        return yield* fail(`${table} already has a property called ${to}.`);
      if (!column.virtual)
        yield* this.#userWrite(`ALTER TABLE ${quote(table)} RENAME COLUMN ${quote(column.name)} TO ${quote(to)}`, []);
      yield* this.#followColumn(
        { kind: "renameColumn", table, from: column.name, to },
        { tables: [table], source: "user" },
      );
      return yield* this.describe(table);
    });
  }

  deleteColumn(input: { table: string; column: string }): Effect.Effect<CollectionDescription, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const column = shape.description.columns.find((entry) => entry.name.toLowerCase() === input.column.toLowerCase());
      if (!column) return yield* fail(`${table} has no column called ${input.column}.`);
      if (column.primaryKey) return yield* fail(`${column.name} is the key of ${table}, so it cannot be deleted.`);
      if (!column.virtual) yield* this.#userWrite(`ALTER TABLE ${quote(table)} DROP COLUMN ${quote(column.name)}`, []);
      yield* this.#followColumn(
        { kind: "dropColumn", table, column: column.name },
        { tables: [table], source: "user" },
      );
      return yield* this.describe(table);
    });
  }

  addColumn(input: { table: string; name: string; meta: CollectionPropertyMeta }) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const name = input.name.trim();
      if (name.length === 0 || name === KEY_COLUMN) return yield* fail("Give the property a name.");
      if (shape.description.columns.some((column) => column.name.toLowerCase() === name.toLowerCase()))
        return yield* fail(`${shape.description.name} already has a property called ${name}.`);
      if (input.meta.type !== "formula")
        yield* this.#userWrite(
          `ALTER TABLE ${quote(shape.description.name)} ADD COLUMN ${quote(name)} ${sqlTypeFor(input.meta.type)}`,
          [],
        );
      yield* this.#putMeta(shape.description.name, name, input.meta, { kind: "user" });
      if (input.meta.type !== "formula")
        this.#undo.record({
          kind: "addColumn",
          table: shape.description.name,
          column: name,
          meta: JSON.stringify(input.meta),
        });
      else
        this.#undo.record({
          kind: "meta",
          table: shape.description.name,
          column: name,
          before: null,
          after: JSON.stringify(input.meta),
        });
      return yield* this.describe(shape.description.name);
    });
  }

  setColumnMeta(
    input: { table: string; column: string; meta: CollectionPropertyMeta | null },
    actor: CollectionActor,
  ): Effect.Effect<CollectionDescription, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      if (actor.kind === "agent") {
        const owner = shape.summary.ownerAgentId;
        if (owner !== null && owner !== COLLECTION_USER_OWNER && owner !== actor.agentId)
          return yield* fail(
            `${table} was created by another agent. Ask that agent or the user to change how its columns show.`,
          );
      }
      const stored = shape.stored.find((column) => column.name.toLowerCase() === input.column.toLowerCase());
      const existing = shape.description.columns.find(
        (column) => column.name.toLowerCase() === input.column.toLowerCase(),
      );
      const name = stored?.name ?? existing?.name ?? input.column.trim();
      const metaBefore = yield* this.#readMeta(table, name);
      const recordMeta = () =>
        Effect.gen({ self: this }, function* () {
          if (actor.kind !== "user") return;
          const after = yield* this.#readMeta(table, name);
          if (after !== metaBefore) this.#undo.record({ kind: "meta", table, column: name, before: metaBefore, after });
        });
      if (input.meta === null) {
        yield* this.#sidecar(
          "DELETE FROM _openbot_columns WHERE table_name = ? AND column_name = ?",
          [table, name],
          this.#change(table, actor),
        );
        yield* recordMeta();
        return yield* this.describe(table);
      }
      if (!stored && input.meta.type !== "formula")
        return yield* fail(
          `${table} has no column called ${input.column}. Add it with ALTER TABLE first, or use type formula for a calculated column.`,
        );
      if (stored && input.meta.type === "formula")
        return yield* fail(`${name} stores values. A formula is a new calculated column with a name of its own.`);
      if (input.meta.type === "relation" && input.meta.relationTable) {
        const tables = yield* this.#check(this.#tables.list());
        if (!tables.some((entry) => entry.name.toLowerCase() === input.meta?.relationTable?.toLowerCase()))
          return yield* fail(`There is no table called ${input.meta.relationTable} to relate to.`);
      }
      yield* this.#putMeta(table, name, input.meta, actor);
      yield* recordMeta();
      return yield* this.describe(table);
    });
  }

  setViews(input: { table: string; views: CollectionViews }) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const before = yield* this.#readCollectionField(table, "views");
      const after = JSON.stringify(input.views);
      if (before !== after) this.#undo.record({ kind: "views", table, before, after });
      yield* this.#sidecar(
        "INSERT INTO _openbot_collections (table_name, views, updated_at) VALUES (?, ?, ?) ON CONFLICT (table_name) DO UPDATE SET views = excluded.views, updated_at = excluded.updated_at",
        [table, JSON.stringify(input.views), new Date().toISOString()],
        { tables: [table], source: "user" },
      );
    });
  }

  setViewsAsAgent(input: { table: string; views: CollectionViews }, agentId: string) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      yield* this.#sidecar(
        "INSERT INTO _openbot_collections (table_name, views, updated_at) VALUES (?, ?, ?) ON CONFLICT (table_name) DO UPDATE SET views = excluded.views, updated_at = excluded.updated_at",
        [table, JSON.stringify(input.views), new Date().toISOString()],
        { tables: [table], source: "agent", agentId },
      );
      return yield* this.describe(table);
    });
  }

  setIcon(input: { table: string; icon: string | null }, record = true) {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const before = yield* this.#readCollectionField(table, "icon");
      if (record && before !== input.icon) this.#undo.record({ kind: "icon", table, before, after: input.icon });
      yield* this.#sidecar(
        "INSERT INTO _openbot_collections (table_name, icon, updated_at) VALUES (?, ?, ?) ON CONFLICT (table_name) DO UPDATE SET icon = excluded.icon, updated_at = excluded.updated_at",
        [table, input.icon, new Date().toISOString()],
        { tables: [table], source: "user" },
      );
    });
  }

  entryNote(input: { table: string; key: number }): Effect.Effect<CollectionEntryNote, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const result = yield* this.#check(
        this.#tables.read(
          "SELECT body, updated_at FROM _openbot_entry_notes WHERE table_name = ? AND row_key = ?",
          [table, input.key],
          { maxCellChars: COLLECTION_LIMITS.note },
        ),
      );
      const row = result.rows[0];
      return {
        table,
        key: input.key,
        body: typeof row?.[0] === "string" ? row[0] : "",
        updatedAt: typeof row?.[1] === "string" ? row[1] : null,
      };
    });
  }

  setEntryNote(
    input: { table: string; key: number; body: string },
    actor: CollectionActor,
  ): Effect.Effect<CollectionEntryNote, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(input.table);
      const table = shape.description.name;
      const exists = yield* this.#check(
        this.#tables.read(`SELECT 1 FROM ${quote(table)} WHERE _rowid_ = ?`, [input.key]),
      );
      if (exists.rows.length === 0) return yield* fail(`${table} has no entry with key ${input.key}.`);
      const now = new Date().toISOString();
      const by = actor.kind === "agent" ? actor.agentId : COLLECTION_USER_OWNER;
      if (actor.kind === "user") {
        const [previous] = yield* this.#readNotes(table, [input.key]);
        const before = previous?.body ?? null;
        const after = input.body.length === 0 ? null : input.body;
        if (before !== after) this.#undo.record({ kind: "note", table, key: input.key, before, after });
      }
      if (input.body.length === 0)
        yield* this.#sidecar(
          "DELETE FROM _openbot_entry_notes WHERE table_name = ? AND row_key = ?",
          [table, input.key],
          this.#change(table, actor),
        );
      else
        yield* this.#sidecar(
          "INSERT INTO _openbot_entry_notes (table_name, row_key, body, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (table_name, row_key) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
          [table, input.key, input.body, now, by],
          this.#change(table, actor),
        );
      return { table, key: input.key, body: input.body, updatedAt: input.body.length === 0 ? null : now };
    });
  }

  calendar(query: CollectionCalendarQuery): Effect.Effect<CollectionCalendarItem[], CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      if (query.to < query.from) return [];
      const metaRows = yield* this.#check(
        this.#tables.read("SELECT table_name, column_name, meta FROM _openbot_columns", [], { maxRows: 5_000 }),
      );
      const tables = new Set<string>();
      for (const row of metaRows.rows) {
        const meta = parseMeta(row[2]);
        if (meta?.type === "date" && meta.showInCalendar && typeof row[0] === "string") tables.add(row[0]);
      }
      const items: CollectionCalendarItem[] = [];
      for (const table of tables) {
        const shape = yield* Effect.option(this.#shape(table));
        if (shape._tag === "None" || !shape.value.description.editable) continue;
        const description = shape.value.description;
        const dateColumns = description.columns.filter(
          (column) => !column.virtual && column.meta.type === "date" && column.meta.showInCalendar,
        );
        const price = description.columns.find((column) => !column.virtual && column.meta.type === "price");
        const select = description.columns.find((column) => !column.virtual && column.meta.type === "select");
        const stored = shape.value.stored.map((column) => column.name);
        const index = new Map(stored.map((name, position) => [name, position]));
        const all = yield* this.#readAll(shape.value, stored);
        for (const row of all.rows) {
          const lookup = (name: string) => {
            const position = index.get(name);
            return position === undefined ? undefined : row.cells[position];
          };
          const title = description.titleColumn ? lookup(description.titleColumn) : null;
          const label = labelFor(price, select, lookup);
          for (const column of dateColumns) {
            const date = parseCollectionDate(lookup(column.name));
            if (!date) continue;
            const repeat = resolveRepeat(column.meta, lookup);
            for (const day of occurrencesBetween(date.date, repeat, query.from, query.to)) {
              items.push({
                id: `${description.name}:${row.key}:${column.name}:${day}`,
                table: description.name,
                key: row.key,
                column: column.name,
                title: title === null || title === undefined || title === "" ? description.name : String(title),
                date: day,
                time: date.time,
                repeats: repeat !== null,
                label,
                remind: column.meta.remind ?? "none",
                icon: description.icon,
              });
              if (items.length >= COLLECTION_LIMITS.calendarItems) return sortItems(items);
            }
          }
        }
      }
      return sortItems(items);
    });
  }

  #guessCheckboxes(table: string, columns: CollectionColumn[]): Effect.Effect<void, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const candidates = columns.filter(
        (column) =>
          column.inferred && !column.primaryKey && (column.meta.type === "number" || column.meta.type === "text"),
      );
      if (candidates.length === 0) return;
      const parts = candidates.flatMap((column) => {
        const name = quote(column.name);
        return [
          `SUM(CASE WHEN ${name} IS NULL OR ${name} IN (0, 1) OR lower(CAST(${name} AS TEXT)) IN ('0', '1', 'true', 'false') THEN 0 ELSE 1 END)`,
          `COUNT(${name})`,
        ];
      });
      const result = yield* this.#check(this.#tables.read(`SELECT ${parts.join(", ")} FROM ${quote(table)}`, []));
      const row = result.rows[0] ?? [];
      candidates.forEach((column, index) => {
        const others = row[index * 2];
        const filled = row[index * 2 + 1];
        if (others === 0 && typeof filled === "number" && filled > 0) column.meta = { type: "checkbox" };
      });
    });
  }

  #followColumn(
    edit:
      | { kind: "renameColumn"; table: string; from: string; to: string }
      | { kind: "dropColumn"; table: string; column: string },
    change: AgentTablesChange,
  ): Effect.Effect<void, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const old = (edit.kind === "renameColumn" ? edit.from : edit.column).toLowerCase();
      const next = edit.kind === "renameColumn" ? edit.to : null;
      const same = (name: string | null | undefined) => typeof name === "string" && name.toLowerCase() === old;
      const tableName = yield* this.#check(
        this.#tables.read(
          "SELECT table_name FROM _openbot_columns WHERE lower(table_name) = lower(?) UNION SELECT table_name FROM _openbot_collections WHERE lower(table_name) = lower(?)",
          [edit.table, edit.table],
        ),
      );
      const tables = tableName.rows.map((row) => String(row[0]));
      for (const table of tables) {
        const metaRows = yield* this.#check(
          this.#tables.read("SELECT column_name, meta FROM _openbot_columns WHERE table_name = ?", [table], {
            maxRows: 1_000,
          }),
        );
        for (const row of metaRows.rows) {
          const name = String(row[0]);
          const meta = parseMeta(row[1]);
          if (same(name)) {
            if (next === null)
              yield* this.#sidecar(
                "DELETE FROM _openbot_columns WHERE table_name = ? AND column_name = ?",
                [table, name],
                change,
              );
            else
              yield* this.#sidecar(
                "UPDATE _openbot_columns SET column_name = ? WHERE table_name = ? AND column_name = ?",
                [next, table, name],
                change,
              );
            continue;
          }
          if (!meta) continue;
          const updated = followMeta(meta, old, next);
          if (updated)
            yield* this.#sidecar(
              "UPDATE _openbot_columns SET meta = ? WHERE table_name = ? AND column_name = ?",
              [JSON.stringify(updated), table, name],
              change,
            );
        }
        const extras = (yield* this.#collectionRows()).get(table);
        if (!extras) continue;
        const title = same(extras.titleColumn) ? next : extras.titleColumn;
        const views = extras.views ? followViews(extras.views, old, next) : null;
        yield* this.#sidecar(
          "UPDATE _openbot_collections SET title_column = ?, views = COALESCE(?, views) WHERE table_name = ?",
          [title, views ? JSON.stringify(views) : null, table],
          change,
        );
      }
    });
  }

  /** Fork (WP-UNDO): what ⌘Z and ⇧⌘Z would do in Collections now (the user's own edits only). */
  undoState(): UndoState {
    const undo = this.#undo.undoTarget();
    const redo = this.#undo.redoTarget();
    return {
      undo: undo ? collectionsStep(undo, "done") : null,
      undoAt: undo?.at ?? null,
      redo: redo ? collectionsStep(redo, "undone") : null,
      redoAt: redo?.undoneAt ?? null,
      lastChangeAt: this.#undo.lastChangeAt,
      keptSync: [],
    };
  }

  undoSteps(limit: number): UndoStep[] {
    return this.#undo.steps(limit);
  }

  /** ⌘Z: write back what the edit replaced, unless a bot (or anything else) changed it since. */
  undoStep(input: { id?: string | undefined }): Effect.Effect<UndoOutcome, CollectionsFailed> {
    return this.#takeBack(input.id, false);
  }

  redoStep(input: { id?: string | undefined }): Effect.Effect<UndoOutcome, CollectionsFailed> {
    return this.#takeBack(input.id, true);
  }

  #takeBack(id: string | undefined, redo: boolean): Effect.Effect<UndoOutcome, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const entry = redo ? this.#undo.redoTarget(id) : this.#undo.undoTarget(id);
      if (!entry)
        return {
          status: "refused",
          reason: "nothing",
          message: redo ? "There is nothing to redo." : "There is nothing to undo.",
          keptSync: [],
        } satisfies UndoOutcome;
      const step = collectionsStep(entry, redo ? "undone" : "done");
      const from = redo ? "before" : "after";
      const matches = yield* Effect.catch(this.#matches(entry.change, from), () => Effect.succeed(false));
      if (!matches)
        return {
          status: "refused",
          reason: "conflict",
          message: `${entry.change.table} changed since then (a bot or another edit). ${redo ? "Redo" : "Undo"} is not possible.`,
          step,
          keptSync: [],
        } satisfies UndoOutcome;
      const written = yield* Effect.result(this.#writeSide(entry.change, redo ? "after" : "before"));
      if (Result.isFailure(written))
        return {
          status: "refused",
          reason: "failed",
          message: failureText(written.failure),
          step,
          keptSync: [],
        } satisfies UndoOutcome;
      if (redo) this.#undo.markRedone(entry);
      else this.#undo.markUndone(entry);
      return {
        status: redo ? "redone" : "undone",
        step: { ...step, state: redo ? "done" : "undone" },
        keptSync: [],
      } satisfies UndoOutcome;
    });
  }

  #matches(change: CollectionsChange, side: "before" | "after"): Effect.Effect<boolean, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const table = change.table;
      switch (change.kind) {
        case "cell":
          return (yield* this.#readCell(table, change.key, change.column)) === change[side];
        case "insert": {
          const [row] = yield* this.#readRows(table, change.columns, [change.row.key]);
          return side === "after" ? row !== undefined && sameRow(row, change.row) : row === undefined;
        }
        case "remove": {
          const rows = yield* this.#readRows(
            table,
            change.columns,
            change.rows.map((row) => row.key),
          );
          if (side === "after") return rows.length === 0;
          return rows.length === change.rows.length && change.rows.every((row, index) => sameRow(rows[index], row));
        }
        case "meta":
          return (yield* this.#readMeta(table, change.column)) === change[side];
        case "addColumn": {
          const shape = yield* this.#shape(table);
          const exists = shape.stored.some((column) => column.name.toLowerCase() === change.column.toLowerCase());
          if (side === "before") return !exists;
          if (!exists) return false;
          const used = yield* this.#check(
            this.#tables.read(`SELECT 1 FROM ${quote(table)} WHERE ${quote(change.column)} IS NOT NULL LIMIT 1`, []),
          );
          return used.rows.length === 0;
        }
        case "views":
          return (yield* this.#readCollectionField(table, "views")) === change[side];
        case "icon":
          return (yield* this.#readCollectionField(table, "icon")) === change[side];
        case "note": {
          const [note] = yield* this.#readNotes(table, [change.key]);
          return (note?.body ?? null) === change[side];
        }
      }
    });
  }

  #writeSide(change: CollectionsChange, side: "before" | "after"): Effect.Effect<void, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const table = change.table;
      const touched: AgentTablesChange = { tables: [table], source: "user" };
      switch (change.kind) {
        case "cell":
          yield* this.#userWrite(`UPDATE ${quote(table)} SET ${quote(change.column)} = ? WHERE _rowid_ = ?`, [
            change[side],
            change.key,
          ]);
          return;
        case "insert":
          if (side === "before")
            yield* this.#userWrite(`DELETE FROM ${quote(table)} WHERE _rowid_ = ?`, [change.row.key]);
          else yield* this.#insertRows(table, change.columns, [change.row]);
          return;
        case "remove":
          if (side === "after") {
            for (const row of change.rows)
              yield* this.#userWrite(`DELETE FROM ${quote(table)} WHERE _rowid_ = ?`, [row.key]);
            for (const note of change.notes)
              yield* this.#sidecar(
                "DELETE FROM _openbot_entry_notes WHERE table_name = ? AND row_key = ?",
                [table, note.key],
                touched,
              );
            return;
          }
          yield* this.#insertRows(table, change.columns, change.rows);
          for (const note of change.notes)
            yield* this.#sidecar(
              "INSERT OR REPLACE INTO _openbot_entry_notes (table_name, row_key, body, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)",
              [table, note.key, note.body, note.updatedAt, note.updatedBy],
              touched,
            );
          return;
        case "meta":
          yield* this.#writeMeta(table, change.column, change[side]);
          return;
        case "addColumn":
          if (side === "before") {
            yield* this.#userWrite(`ALTER TABLE ${quote(table)} DROP COLUMN ${quote(change.column)}`, []);
            yield* this.#writeMeta(table, change.column, null);
            return;
          }
          {
            const meta = parseMeta(change.meta);
            yield* this.#userWrite(
              `ALTER TABLE ${quote(table)} ADD COLUMN ${quote(change.column)} ${sqlTypeFor(meta?.type ?? "text")}`,
              [],
            );
            yield* this.#writeMeta(table, change.column, change.meta);
          }
          return;
        case "views":
        case "icon": {
          const field = change.kind;
          yield* this.#sidecar(
            `INSERT INTO _openbot_collections (table_name, ${field}, updated_at) VALUES (?, ?, ?) ON CONFLICT (table_name) DO UPDATE SET ${field} = excluded.${field}, updated_at = excluded.updated_at`,
            [table, change[side], new Date().toISOString()],
            touched,
          );
          return;
        }
        case "note": {
          const body = change[side];
          if (body === null)
            yield* this.#sidecar(
              "DELETE FROM _openbot_entry_notes WHERE table_name = ? AND row_key = ?",
              [table, change.key],
              touched,
            );
          else
            yield* this.#sidecar(
              "INSERT INTO _openbot_entry_notes (table_name, row_key, body, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (table_name, row_key) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
              [table, change.key, body, new Date().toISOString(), COLLECTION_USER_OWNER],
              touched,
            );
          return;
        }
      }
    });
  }

  #writeMeta(table: string, column: string, meta: string | null) {
    const touched: AgentTablesChange = { tables: [table], source: "user" };
    return meta === null
      ? this.#sidecar("DELETE FROM _openbot_columns WHERE table_name = ? AND column_name = ?", [table, column], touched)
      : this.#sidecar(
          "INSERT INTO _openbot_columns (table_name, column_name, meta, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (table_name, column_name) DO UPDATE SET meta = excluded.meta, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
          [table, column, meta, new Date().toISOString(), COLLECTION_USER_OWNER],
          touched,
        );
  }

  /** The stored columns a row snapshot keeps; `rowid` first when no INTEGER PRIMARY KEY column is the row id. */
  #rowColumns(shape: TableShape): string[] {
    const alias = shape.stored.some((column) => column.primaryKey && /^INTEGER$/iu.test(column.sqlType.trim()));
    return [...(alias ? [] : ["rowid"]), ...shape.stored.map((column) => column.name)];
  }

  #readRows(
    table: string,
    columns: readonly string[],
    keys: readonly number[],
  ): Effect.Effect<CollectionsRowSnapshot[], CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const rows = new Map<number, CollectionsRowSnapshot>();
      for (let start = 0; start < keys.length; start += DELETE_CHUNK) {
        const chunk = keys.slice(start, start + DELETE_CHUNK);
        const result = yield* this.#check(
          this.#tables.read(
            `SELECT _rowid_ AS ${KEY_COLUMN}, ${columns.map((name) => (name === "rowid" ? "rowid" : quote(name))).join(", ")} FROM ${quote(table)} WHERE _rowid_ IN (${chunk.map(() => "?").join(", ")})`,
            chunk,
            READ_LIMITS,
          ),
        );
        for (const row of result.rows) {
          const key = row[0];
          if (typeof key === "number") rows.set(key, { key, values: row.slice(1).map(cellOf) });
        }
      }
      return keys.flatMap((key) => {
        const row = rows.get(key);
        return row ? [row] : [];
      });
    });
  }

  #insertRows(table: string, columns: readonly string[], rows: readonly CollectionsRowSnapshot[]) {
    return Effect.gen({ self: this }, function* () {
      const names = columns.map((name) => (name === "rowid" ? "rowid" : quote(name))).join(", ");
      const marks = columns.map(() => "?").join(", ");
      for (const row of rows)
        yield* this.#userWrite(`INSERT INTO ${quote(table)} (${names}) VALUES (${marks})`, row.values);
    });
  }

  #readCell(table: string, key: number, column: string): Effect.Effect<CollectionCell, CollectionsFailed> {
    return Effect.map(
      this.#check(
        this.#tables.read(`SELECT ${quote(column)} FROM ${quote(table)} WHERE _rowid_ = ?`, [key], READ_LIMITS),
      ),
      (result) => cellOf(result.rows[0]?.[0]),
    );
  }

  #readMeta(table: string, column: string): Effect.Effect<string | null, CollectionsFailed> {
    return Effect.map(
      this.#check(
        this.#tables.read(
          "SELECT meta FROM _openbot_columns WHERE table_name = ? AND lower(column_name) = lower(?)",
          [table, column],
          { maxCellChars: 200_000 },
        ),
      ),
      (result) => {
        const value = result.rows[0]?.[0];
        return typeof value === "string" ? value : null;
      },
    );
  }

  #readCollectionField(table: string, field: "views" | "icon"): Effect.Effect<string | null, CollectionsFailed> {
    return Effect.map(
      this.#check(
        this.#tables.read(`SELECT ${field} FROM _openbot_collections WHERE table_name = ?`, [table], {
          maxCellChars: 200_000,
          maxResultBytes: 4_000_000,
        }),
      ),
      (result) => {
        const value = result.rows[0]?.[0];
        return typeof value === "string" ? value : null;
      },
    );
  }

  #readNotes(table: string, keys: readonly number[]): Effect.Effect<CollectionsNoteSnapshot[], CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const notes: CollectionsNoteSnapshot[] = [];
      for (let start = 0; start < keys.length; start += DELETE_CHUNK) {
        const chunk = keys.slice(start, start + DELETE_CHUNK);
        const result = yield* this.#check(
          this.#tables.read(
            `SELECT row_key, body, updated_at, updated_by FROM _openbot_entry_notes WHERE table_name = ? AND row_key IN (${chunk.map(() => "?").join(", ")})`,
            [table, ...chunk],
            { maxCellChars: COLLECTION_LIMITS.note, maxRows: DELETE_CHUNK },
          ),
        );
        for (const row of result.rows)
          if (typeof row[0] === "number" && typeof row[1] === "string")
            notes.push({
              key: row[0],
              body: row[1],
              updatedAt: typeof row[2] === "string" ? row[2] : new Date().toISOString(),
              updatedBy: typeof row[3] === "string" ? row[3] : COLLECTION_USER_OWNER,
            });
      }
      return notes;
    });
  }

  #change(table: string, actor: CollectionActor): AgentTablesChange {
    return actor.kind === "agent"
      ? { tables: [table], source: "agent", agentId: actor.agentId }
      : { tables: [table], source: "user" };
  }

  #putMeta(table: string, column: string, meta: CollectionPropertyMeta, actor: CollectionActor) {
    return this.#sidecar(
      "INSERT INTO _openbot_columns (table_name, column_name, meta, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (table_name, column_name) DO UPDATE SET meta = excluded.meta, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      [
        table,
        column,
        JSON.stringify(meta),
        new Date().toISOString(),
        actor.kind === "agent" ? actor.agentId : COLLECTION_USER_OWNER,
      ],
      this.#change(table, actor),
    );
  }

  #readAll(
    shape: TableShape,
    columns: string[],
  ): Effect.Effect<{ rows: CollectionRow[]; complete: boolean }, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const table = shape.description.name;
      const select = [`_rowid_ AS ${KEY_COLUMN}`, ...columns.map(quote)].join(", ");
      const rows: CollectionRow[] = [];
      if (!shape.description.editable) {
        const result = yield* this.#check(
          this.#tables.read(`SELECT ${columns.map(quote).join(", ")} FROM ${quote(table)}`, [], READ_LIMITS),
        );
        result.rows.forEach((row, index) => {
          rows.push({ key: index, cells: row.map(cellOf) });
        });
        return { rows, complete: !result.truncated };
      }
      let after = Number.MIN_SAFE_INTEGER;
      for (;;) {
        const result = yield* this.#check(
          this.#tables.read(
            `SELECT ${select} FROM ${quote(table)} WHERE _rowid_ > ? ORDER BY _rowid_ LIMIT ${PAGE_ROWS}`,
            [after],
            READ_LIMITS,
          ),
        );
        for (const row of result.rows) {
          const key = row[0];
          if (typeof key !== "number") continue;
          rows.push({ key, cells: row.slice(1).map(cellOf) });
          after = key;
        }
        if (rows.length >= COLLECTION_LIMITS.rows)
          return { rows: rows.slice(0, COLLECTION_LIMITS.rows), complete: false };
        if (result.rows.length === 0 || (!result.truncated && result.rows.length < PAGE_ROWS))
          return { rows, complete: true };
      }
    });
  }

  #shape(name: string): Effect.Effect<TableShape, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const wanted = name.trim().toLowerCase();
      const tables = yield* this.#check(this.#tables.list());
      const summary = tables.find((table) => table.name.toLowerCase() === wanted);
      if (!summary) return yield* fail(`There is no table called ${name}.`);
      const info = yield* this.#check(
        this.#tables.read('SELECT name, type, pk, "notnull", dflt_value FROM pragma_table_info(?)', [summary.name]),
      );
      const stored: StoredColumn[] = info.rows.map((row) => ({
        name: String(row[0]),
        sqlType: typeof row[1] === "string" ? row[1] : "",
        primaryKey: typeof row[2] === "number" && row[2] > 0,
        notNull: row[3] === 1,
        hasDefault: row[4] !== null,
      }));
      const metaRows = yield* this.#check(
        this.#tables.read("SELECT column_name, meta FROM _openbot_columns WHERE table_name = ?", [summary.name], {
          maxRows: 1_000,
        }),
      );
      const metas = new Map<string, CollectionPropertyMeta>();
      for (const row of metaRows.rows) {
        const meta = parseMeta(row[1]);
        if (typeof row[0] === "string" && meta) metas.set(row[0].toLowerCase(), meta);
      }
      const columns: CollectionColumn[] = stored.map((column) => {
        const meta = metas.get(column.name.toLowerCase());
        return {
          name: column.name,
          sqlType: column.sqlType,
          primaryKey: column.primaryKey,
          virtual: false,
          inferred: meta === undefined,
          meta: meta && meta.type !== "formula" ? meta : inferCollectionMeta(column.name, column.sqlType),
        };
      });
      yield* this.#guessCheckboxes(summary.name, columns);
      const storedNames = new Set(stored.map((column) => column.name.toLowerCase()));
      for (const row of metaRows.rows) {
        const meta = parseMeta(row[1]);
        if (typeof row[0] !== "string" || meta?.type !== "formula" || storedNames.has(row[0].toLowerCase())) continue;
        columns.push({ name: row[0], sqlType: "", primaryKey: false, virtual: true, inferred: false, meta });
      }
      const extras = (yield* this.#collectionRows()).get(summary.name);
      const titleColumn =
        extras?.titleColumn && storedNames.has(extras.titleColumn.toLowerCase())
          ? extras.titleColumn
          : guessTitleColumn(stored);
      const editable = !/\bWITHOUT\s+ROWID\b/iu.test(summary.sql);
      return {
        summary,
        stored,
        description: {
          name: summary.name,
          ownerAgentId: summary.ownerAgentId,
          rowCount: summary.rowCount,
          icon: extras?.icon ?? null,
          columns,
          titleColumn,
          editable,
          views: extras?.views ?? defaultCollectionViews(),
        },
      };
    });
  }

  #collectionRows(): Effect.Effect<
    Map<string, { icon: string | null; titleColumn: string | null; views: CollectionViews | null }>,
    CollectionsFailed
  > {
    return Effect.gen({ self: this }, function* () {
      const result = yield* this.#check(
        this.#tables.read("SELECT table_name, icon, title_column, views FROM _openbot_collections", [], {
          maxRows: 1_000,
          maxCellChars: 200_000,
          maxResultBytes: 4_000_000,
        }),
      );
      const extras = new Map<
        string,
        { icon: string | null; titleColumn: string | null; views: CollectionViews | null }
      >();
      for (const row of result.rows) {
        if (typeof row[0] !== "string") continue;
        let views: CollectionViews | null = null;
        if (typeof row[3] === "string") {
          try {
            const parsed = JSON.parse(row[3]);
            if (isCollectionViews(parsed)) views = parsed;
          } catch {}
        }
        extras.set(row[0], {
          icon: typeof row[1] === "string" ? row[1] : null,
          titleColumn: typeof row[2] === "string" ? row[2] : null,
          views,
        });
      }
      return extras;
    });
  }

  #editable(name: string): Effect.Effect<TableShape, CollectionsFailed> {
    return Effect.gen({ self: this }, function* () {
      const shape = yield* this.#shape(name);
      if (!shape.description.editable)
        return yield* fail(`${shape.description.name} has no row ids (WITHOUT ROWID), so it can only be read here.`);
      return shape;
    });
  }

  #storedColumn(shape: TableShape, name: string): Effect.Effect<StoredColumn, CollectionsFailed> {
    const column = shape.stored.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    return column
      ? Effect.succeed(column)
      : Effect.fail(fail(`${shape.description.name} has no column called ${name}.`));
  }

  #userWrite(sql: string, parameters: AgentDatabaseParameter[]) {
    return this.#check(this.#tables.executeAsUser(sql, parameters));
  }

  claimReminder(id: string, table: string): Effect.Effect<boolean, CollectionsFailed> {
    return Effect.map(
      this.#sidecar(
        "INSERT OR IGNORE INTO _openbot_reminders (id, table_name, sent_at) VALUES (?, ?, ?)",
        [id, table, new Date().toISOString()],
        null,
      ),
      (written) => written.changes === 1,
    );
  }

  #sidecar(sql: string, parameters: AgentDatabaseParameter[], change: AgentTablesChange | null) {
    return this.#check(this.#tables.writeSidecar(sql, parameters, change));
  }

  #check<A, E>(operation: Effect.Effect<AgentDatabaseCheck<A>, E>): Effect.Effect<A, CollectionsFailed> {
    return operation.pipe(
      Effect.mapError((cause) => new CollectionsFailed({ cause })),
      Effect.flatMap((checked) => (checked.ok ? Effect.succeed(checked.value) : Effect.fail(fail(checked.message)))),
    );
  }
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function followMeta(meta: CollectionPropertyMeta, old: string, next: string | null): CollectionPropertyMeta | null {
  let changed = false;
  const updated: CollectionPropertyMeta = { ...meta };
  if (meta.repeatColumn && meta.repeatColumn.toLowerCase() === old) {
    updated.repeatColumn = next;
    changed = true;
  }
  if (meta.formula && next !== null) {
    const pattern = new RegExp(`\\{\\s*${escapeRegExp(old)}\\s*\\}`, "giu");
    const formula = meta.formula.replace(pattern, `{${next}}`);
    if (formula !== meta.formula) {
      updated.formula = formula;
      changed = true;
    }
  }
  return changed ? updated : null;
}

function followViews(views: CollectionViews, old: string, next: string | null): CollectionViews {
  const same = (name: string | null | undefined) => typeof name === "string" && name.toLowerCase() === old;
  const layouts = { ...views.layouts };
  for (const layout of COLLECTION_LAYOUTS) {
    const config = views.layouts[layout];
    layouts[layout] = {
      ...config,
      filters: config.filters.flatMap((filter) =>
        same(filter.column) ? (next === null ? [] : [{ ...filter, column: next }]) : [filter],
      ),
      groupBy: same(config.groupBy) ? next : config.groupBy,
      sort:
        config.sort && same(config.sort.column)
          ? next === null
            ? null
            : { ...config.sort, column: next }
          : config.sort,
      hidden: config.hidden.flatMap((name) => (same(name) ? (next === null ? [] : [next]) : [name])),
    };
  }
  return { ...views, layouts };
}

function sameRow(left: CollectionsRowSnapshot | undefined, right: CollectionsRowSnapshot): boolean {
  return (
    left !== undefined &&
    left.values.length === right.values.length &&
    left.values.every((value, index) => value === right.values[index])
  );
}

function failureText(failure: CollectionsFailed): string {
  const cause = failure.cause;
  return cause instanceof Error ? cause.message : "The change could not be written back.";
}

function parseMeta(value: AgentDatabaseValue | undefined): CollectionPropertyMeta | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return isCollectionPropertyMeta(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function labelFor(
  price: CollectionColumn | undefined,
  select: CollectionColumn | undefined,
  lookup: (name: string) => CollectionCell | undefined,
): string | null {
  if (price) {
    const value = parsePrice(lookup(price.name), price.meta.currency ?? "USD");
    if (value) return formatPrice(value.amount, value.currency, price.meta.decimals);
  }
  if (select) {
    const value = lookup(select.name);
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function sortItems(items: CollectionCalendarItem[]): CollectionCalendarItem[] {
  return items.sort((a, b) =>
    a.date === b.date
      ? (a.time ?? "").localeCompare(b.time ?? "") || a.title.localeCompare(b.title)
      : a.date < b.date
        ? -1
        : 1,
  );
}

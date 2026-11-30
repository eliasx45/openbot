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
  COLLECTION_USER_OWNER,
  type CollectionCalendarItem,
  type CollectionCell,
  type CollectionColumn,
  type CollectionDescription,
  type CollectionPropertyMeta,
  type CollectionRow,
  type CollectionViews,
  defaultCollectionViews,
  type SharedTablesChangedEvent,
} from "@openbot/contracts/collections";
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface MockCollectionsOptions {
  expenseRows?: number;
}

interface MockTable {
  name: string;
  ownerAgentId: string | null;
  icon: string | null;
  columns: CollectionColumn[];
  rows: CollectionRow[];
  views: CollectionViews;
  notes: Map<number, string>;
  nextKey: number;
}

function stored(name: string, sqlType: string, meta?: CollectionPropertyMeta): CollectionColumn {
  return {
    name,
    sqlType,
    primaryKey: name === "id",
    virtual: false,
    inferred: meta === undefined,
    meta: meta ?? inferCollectionMeta(name, sqlType),
  };
}

function seedTables(options: MockCollectionsOptions): MockTable[] {
  const subscriptions: MockTable = {
    name: "subscriptions",
    ownerAgentId: "research",
    icon: "💸",
    columns: [
      stored("id", "INTEGER"),
      stored("name", "TEXT"),
      stored("price", "REAL", { type: "price", currency: "USD", summary: "sum" }),
      stored("billing", "TEXT", {
        type: "select",
        options: [
          { name: "Monthly", color: "blue" },
          { name: "Yearly", color: "purple" },
          { name: "Weekly", color: "amber" },
        ],
      }),
      stored("renews", "TEXT", {
        type: "date",
        repeatColumn: "billing",
        repeat: { every: "month", interval: 1 },
        showInCalendar: true,
        remind: "1d",
      }),
      stored("category", "TEXT", {
        type: "select",
        options: [
          { name: "Streaming", color: "red" },
          { name: "Software", color: "orange" },
          { name: "Music", color: "pink" },
          { name: "AI", color: "teal" },
          { name: "Other", color: "purple" },
        ],
      }),
      stored("paid", "INTEGER", { type: "checkbox" }),
      stored("website", "TEXT", { type: "url" }),
      {
        name: "Yearly",
        sqlType: "",
        primaryKey: false,
        virtual: true,
        inferred: false,
        meta: { type: "formula", formula: "{price} * 12" },
      },
    ],
    rows: [
      ["Netflix", 9, "Monthly", "2026-11-30", "Streaming", 1, "netflix.com"],
      ["Sketch", 19, "Monthly", "2026-11-23", "Software", 0, "sketch.com"],
      ["X Premium", 50, "Yearly", "2026-11-26", "Other", 1, "x.com"],
      ["Figma", 9, "Monthly", "2026-11-30", "Software", 0, "figma.com"],
      ["Claude", 199, "Monthly", "2026-12-10", "AI", 1, "claude.com"],
      ["Spotify", 11.99, "Monthly", "2026-12-04", "Music", 1, "spotify.com"],
    ].map((cells, index) => ({ key: index + 1, cells: [index + 1, ...cells] })),
    views: defaultCollectionViews(),
    notes: new Map([[5, "Team plan. Renews on the 10th; ask finance before the price change."]]),
    nextKey: 7,
  };
  const count = options.expenseRows ?? 240;
  const categories = ["Travel", "Food", "Office", "Software", "Hardware"];
  const expenses: MockTable = {
    name: "expenses",
    ownerAgentId: "sales",
    icon: "🧾",
    columns: [
      stored("id", "INTEGER"),
      stored("title", "TEXT"),
      stored("amount", "REAL", { type: "price", currency: "USD", summary: "sum" }),
      stored("spent_on", "TEXT"),
      stored("category", "TEXT", {
        type: "select",
        options: categories.map((name, index) => ({
          name,
          color: (["blue", "green", "amber", "purple", "gray"] as const)[index] ?? "gray",
        })),
      }),
      stored("reimbursed", "INTEGER", { type: "checkbox" }),
    ],
    rows: Array.from({ length: count }, (_, index) => {
      const day = String((index % 28) + 1).padStart(2, "0");
      const month = String((index % 12) + 1).padStart(2, "0");
      return {
        key: index + 1,
        cells: [
          index + 1,
          `Expense ${index + 1}`,
          Math.round(((index * 37) % 500) + 4.5),
          `2026-${month}-${day}`,
          categories[index % categories.length] ?? null,
          index % 3 === 0 ? 1 : 0,
        ],
      };
    }),
    views: defaultCollectionViews(),
    notes: new Map(),
    nextKey: count + 1,
  };
  const reading: MockTable = {
    name: "Reading list",
    ownerAgentId: COLLECTION_USER_OWNER,
    icon: "📚",
    columns: [stored("id", "INTEGER"), stored("name", "TEXT"), stored("author", "TEXT"), stored("url", "TEXT")],
    rows: [
      { key: 1, cells: [1, "The Design of Everyday Things", "Don Norman", null] },
      { key: 2, cells: [2, "Thinking in Systems", "Donella Meadows", null] },
    ],
    views: defaultCollectionViews(),
    notes: new Map(),
    nextKey: 3,
  };
  return [subscriptions, expenses, reading];
}

export function mockCollections(
  options: MockCollectionsOptions,
  emit: (event: SharedTablesChangedEvent) => void,
): OpenBotDesktopApi["collections"] {
  const tables = seedTables(options);
  let version = 1;
  const find = (name: string): MockTable => {
    const table = tables.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (!table) throw new Error(`There is no table called ${name}.`);
    return table;
  };
  const storedColumns = (table: MockTable) => table.columns.filter((column) => !column.virtual);
  const describe = (table: MockTable): CollectionDescription => ({
    name: table.name,
    ownerAgentId: table.ownerAgentId,
    rowCount: table.rows.length,
    icon: table.icon,
    columns: structuredClone(table.columns),
    titleColumn: guessTitleColumn(storedColumns(table)),
    editable: true,
    views: structuredClone(table.views),
  });
  const changed = (table: MockTable) => {
    version += 1;
    emit({ type: "shared-tables-changed", tables: [table.name], source: "user" });
  };
  const index = (table: MockTable, column: string) => {
    const position = storedColumns(table).findIndex((entry) => entry.name.toLowerCase() === column.toLowerCase());
    if (position < 0) throw new Error(`${table.name} has no column called ${column}.`);
    return position;
  };
  return {
    undoState: async () => ({ undo: null, undoAt: null, redo: null, redoAt: null, lastChangeAt: null, keptSync: [] }),
    undoStep: async () => ({
      status: "refused",
      reason: "nothing",
      message: "There is nothing to undo.",
      keptSync: [],
    }),
    redoStep: async () => ({
      status: "refused",
      reason: "nothing",
      message: "There is nothing to redo.",
      keptSync: [],
    }),
    steps: async () => [],
    list: async () =>
      tables.map((table) => ({
        name: table.name,
        ownerAgentId: table.ownerAgentId,
        rowCount: table.rows.length,
        icon: table.icon,
      })),
    describe: async ({ table }) => describe(find(table)),
    rows: async ({ table }) => {
      const found = find(table);
      return { table: found.name, rows: structuredClone(found.rows), complete: true, dataVersion: version };
    },
    version: async () => version,
    update: async ({ table, key, column, value }) => {
      const found = find(table);
      const position = index(found, column);
      const row = found.rows.find((entry) => entry.key === key);
      if (!row) throw new Error("That entry is gone.");
      row.cells[position] = value;
      changed(found);
    },
    insert: async ({ table, values }) => {
      const found = find(table);
      const key = found.nextKey;
      found.nextKey += 1;
      const cells: CollectionCell[] = storedColumns(found).map((column) =>
        column.primaryKey ? key : (values[column.name] ?? null),
      );
      found.rows.push({ key, cells });
      changed(found);
      return { key };
    },
    remove: async ({ table, keys }) => {
      const found = find(table);
      const gone = new Set(keys);
      found.rows = found.rows.filter((row) => !gone.has(row.key));
      changed(found);
    },
    create: async ({ name, template }) => {
      if (tables.some((table) => table.name.toLowerCase() === name.toLowerCase()))
        throw new Error(`There is already a table called ${name}.`);
      const base = seedTables({ expenseRows: 0 })[0];
      const table: MockTable = {
        name,
        ownerAgentId: COLLECTION_USER_OWNER,
        icon: template === "subscriptions" ? "💸" : null,
        columns:
          template === "subscriptions" && base
            ? base.columns.filter((column) => !column.virtual)
            : [stored("id", "INTEGER"), stored("name", "TEXT")],
        rows: [],
        views: defaultCollectionViews(),
        notes: new Map(),
        nextKey: 1,
      };
      tables.push(table);
      changed(table);
      return describe(table);
    },
    removeTable: async ({ table }) => {
      const found = find(table);
      tables.splice(tables.indexOf(found), 1);
      changed(found);
    },
    addColumn: async ({ table, name, meta }) => {
      const found = find(table);
      if (meta.type === "formula")
        found.columns.push({ name, sqlType: "", primaryKey: false, virtual: true, inferred: false, meta });
      else {
        const virtualAt = found.columns.findIndex((column) => column.virtual);
        const column = stored(name, meta.type === "number" || meta.type === "price" ? "REAL" : "TEXT", meta);
        if (virtualAt < 0) found.columns.push(column);
        else found.columns.splice(virtualAt, 0, column);
        for (const row of found.rows) row.cells.push(null);
      }
      changed(found);
      return describe(found);
    },
    setColumnMeta: async ({ table, column, meta }) => {
      const found = find(table);
      const existing = found.columns.find((entry) => entry.name.toLowerCase() === column.toLowerCase());
      if (!existing) {
        if (meta?.type !== "formula") throw new Error(`${found.name} has no column called ${column}.`);
        found.columns.push({ name: column, sqlType: "", primaryKey: false, virtual: true, inferred: false, meta });
      } else if (meta === null && existing.virtual) found.columns.splice(found.columns.indexOf(existing), 1);
      else {
        existing.meta = meta ?? inferCollectionMeta(existing.name, existing.sqlType);
        existing.inferred = meta === null;
      }
      changed(found);
      return describe(found);
    },
    renameColumn: async ({ table, column, to }) => {
      const found = find(table);
      const existing = found.columns.find((entry) => entry.name.toLowerCase() === column.toLowerCase());
      if (!existing) throw new Error(`${found.name} has no column called ${column}.`);
      if (found.columns.some((entry) => entry !== existing && entry.name.toLowerCase() === to.toLowerCase()))
        throw new Error(`${found.name} already has a property called ${to}.`);
      existing.name = to;
      changed(found);
      return describe(found);
    },
    deleteColumn: async ({ table, column }) => {
      const found = find(table);
      const index = found.columns.findIndex((entry) => entry.name.toLowerCase() === column.toLowerCase());
      const existing = found.columns[index];
      if (!existing) throw new Error(`${found.name} has no column called ${column}.`);
      if (!existing.virtual) {
        const position = storedColumns(found).indexOf(existing);
        for (const row of found.rows) row.cells.splice(position, 1);
      }
      found.columns.splice(index, 1);
      changed(found);
      return describe(found);
    },
    setViews: async ({ table, views }) => {
      find(table).views = structuredClone(views);
    },
    setIcon: async ({ table, icon }) => {
      const found = find(table);
      found.icon = icon;
      changed(found);
    },
    entryNote: async ({ table, key }) => {
      const found = find(table);
      return { table: found.name, key, body: found.notes.get(key) ?? "", updatedAt: null };
    },
    setEntryNote: async ({ table, key, body }) => {
      const found = find(table);
      if (body.length === 0) found.notes.delete(key);
      else found.notes.set(key, body);
      return { table: found.name, key, body, updatedAt: new Date().toISOString() };
    },
    calendar: async ({ from, to }) => {
      const items: CollectionCalendarItem[] = [];
      for (const table of tables) {
        const columns = storedColumns(table);
        const title = guessTitleColumn(columns);
        const price = columns.find((column) => column.meta.type === "price");
        for (const column of columns) {
          if (column.meta.type !== "date" || !column.meta.showInCalendar) continue;
          for (const row of table.rows) {
            const lookup = (name: string) => row.cells[columns.findIndex((entry) => entry.name === name)];
            const date = parseCollectionDate(lookup(column.name));
            if (!date) continue;
            const repeat = resolveRepeat(column.meta, lookup);
            const amount = price ? parsePrice(lookup(price.name), price.meta.currency ?? "USD") : null;
            for (const day of occurrencesBetween(date.date, repeat, from, to))
              items.push({
                id: `${table.name}:${row.key}:${column.name}:${day}`,
                table: table.name,
                key: row.key,
                column: column.name,
                title: String((title ? lookup(title) : null) ?? table.name),
                date: day,
                time: date.time,
                repeats: repeat !== null,
                label: amount ? formatPrice(amount.amount, amount.currency) : null,
                remind: column.meta.remind ?? "none",
                icon: table.icon,
              });
          }
        }
      }
      return items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    },
  };
}

import {
  COLLECTION_COLORS,
  COLLECTION_FILTER_OPS,
  COLLECTION_LAYOUTS,
  COLLECTION_LIMITS,
  COLLECTION_PROPERTY_TYPES,
  COLLECTION_REMINDERS,
  COLLECTION_REPEAT_UNITS,
  COLLECTION_SUMMARIES,
  type CollectionDescription,
  type CollectionFilter,
  type CollectionPropertyMeta,
  type CollectionViewConfig,
} from "@openbot/contracts/collections";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { Effect, Result } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import type { CollectionsStore } from "../agent-data/collections-store";

const table = z.string().trim().min(1).max(INPUT_LIMITS.sharedTableName);
const column = z.string().trim().min(1).max(128);

const metaSchema = z.strictObject({
  type: z.enum(COLLECTION_PROPERTY_TYPES),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u, "Use an ISO 4217 code such as USD.")
    .optional()
    .describe("price: the default currency"),
  decimals: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .nullable()
    .optional(),
  repeat: z
    .strictObject({ every: z.enum(COLLECTION_REPEAT_UNITS), interval: z.number().int().min(1).max(60) })
    .nullable()
    .optional()
    .describe("date: every entry repeats like this"),
  repeatColumn: column
    .nullable()
    .optional()
    .describe("date: a select column whose value (Monthly, Yearly, Weekly…) sets each entry's repeat"),
  includeTime: z.boolean().optional(),
  showInCalendar: z.boolean().optional().describe("date: show the dates on the planner calendar"),
  remind: z.enum(COLLECTION_REMINDERS).optional(),
  options: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(COLLECTION_LIMITS.optionName),
        color: z.enum(COLLECTION_COLORS),
      }),
    )
    .max(COLLECTION_LIMITS.options)
    .optional()
    .describe("select: the options in order"),
  formula: z
    .string()
    .max(COLLECTION_LIMITS.formula)
    .optional()
    .describe("formula: e.g. {price} * 12; + - * / round abs min max sum"),
  relationTable: table.optional().describe("relation: the table it points to"),
  summary: z.enum(COLLECTION_SUMMARIES).optional(),
});

const filterSchema = z.strictObject({
  column,
  op: z.enum(COLLECTION_FILTER_OPS),
  value: z
    .union([z.string().max(500), z.number()])
    .nullable()
    .optional(),
  value2: z.number().nullable().optional(),
  values: z.array(z.string().max(500)).max(COLLECTION_LIMITS.values).optional(),
});

const describeSchema = z.strictObject({ table });
const columnMetaSchema = z.strictObject({
  table,
  column: column.describe("an existing column, or a new name for a formula column"),
  meta: metaSchema.nullable().describe("null resets the column to its guessed type"),
});
const viewSchema = z.strictObject({
  table,
  layout: z.enum(COLLECTION_LAYOUTS),
  show: z.boolean().optional().describe("make this the layout the page opens on"),
  filters: z.array(filterSchema).max(COLLECTION_LIMITS.filters).optional(),
  match: z.enum(["all", "any"]).optional(),
  groupBy: column.nullable().optional(),
  sort: z.strictObject({ column, descending: z.boolean() }).nullable().optional(),
  hidden: z.array(column).max(COLLECTION_LIMITS.hidden).optional(),
});
const entryNoteSchema = z.strictObject({
  table,
  key: z.number().int().describe("the entry's rowid"),
  body: z.string().max(COLLECTION_LIMITS.note).describe("Markdown; empty removes the note"),
});

export const COLLECTION_TOOL_DEFINITIONS = [
  {
    name: "table_describe",
    description:
      "Describe a shared table as the Collections page shows it: each column's property type (price with currency, date with repeat and calendar flag, select with coloured options, formula, links), its layouts with filters, grouping and sort, and how to write each type with execute_data.",
    shape: describeSchema.shape,
  },
  {
    name: "table_set_column_meta",
    description:
      "Set how a shared table column shows and adds up on the Collections page: its property type, currency, select options, date repeat, calendar and reminder, summary, or a formula column. Values stay in the table. Works on your own tables and the user's.",
    shape: columnMetaSchema.shape,
  },
  {
    name: "table_set_view",
    description:
      "Set one layout (table, list, cards, board) of a shared table on the Collections page: its filters, grouping, sort and hidden columns, and whether the page opens on it.",
    shape: viewSchema.shape,
  },
  {
    name: "table_set_entry_note",
    description:
      "Write the note of one entry (row, by rowid) of a shared table, shown under the entry on the Collections page. Read notes with query_data on _openbot_entry_notes.",
    shape: entryNoteSchema.shape,
  },
] as const;

const COLLECTION_TOOL_NAMES: ReadonlySet<string> = new Set(COLLECTION_TOOL_DEFINITIONS.map((tool) => tool.name));

const WRITE_HINTS: Record<string, string> = {
  price: "a number in the column currency, or text such as '12.50 EUR' for another currency",
  date: "YYYY-MM-DD, or YYYY-MM-DDTHH:MM for a time; a repeating date stores its first date",
  select: "one option name as text",
  checkbox: "1 or 0",
  tasks: 'a JSON array of planner task ids, e.g. ["tsk_…"]',
  events: "a JSON array of planner event ids",
  notes: "a JSON array of planner note ids",
  relation: "a JSON array of rowids in the related table",
  formula: "calculated, not stored",
};

function described(description: CollectionDescription) {
  return {
    table: description.name,
    owner: description.ownerAgentId,
    rows: description.rowCount,
    titleColumn: description.titleColumn,
    editable: description.editable,
    columns: description.columns.map((entry) => ({
      name: entry.name,
      sqlType: entry.sqlType,
      stored: !entry.virtual,
      guessed: entry.inferred,
      ...entry.meta,
      ...(WRITE_HINTS[entry.meta.type] ? { write: WRITE_HINTS[entry.meta.type] } : {}),
    })),
    views: description.views,
    entryNotes: "query_data: SELECT row_key, body FROM _openbot_entry_notes WHERE table_name = ?",
  };
}

class CollectionInputError extends Error {}

function filterOf(filter: z.infer<typeof filterSchema>): CollectionFilter {
  const result: CollectionFilter = { column: filter.column, op: filter.op };
  if (filter.value !== undefined) result.value = filter.value;
  if (filter.value2 !== undefined) result.value2 = filter.value2;
  if (filter.values !== undefined) result.values = filter.values;
  return result;
}

function parse<T>(schema: z.ZodType<T>, args: unknown): Effect.Effect<T, CollectionInputError> {
  const parsed = schema.safeParse(args ?? {});
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail(
        new CollectionInputError(
          parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
        ),
      );
}

function compact(meta: z.infer<typeof metaSchema>): CollectionPropertyMeta {
  const result: CollectionPropertyMeta = { type: meta.type };
  if (meta.currency !== undefined) result.currency = meta.currency;
  if (meta.decimals !== undefined) result.decimals = meta.decimals;
  if (meta.repeat !== undefined) result.repeat = meta.repeat;
  if (meta.repeatColumn !== undefined) result.repeatColumn = meta.repeatColumn;
  if (meta.includeTime !== undefined) result.includeTime = meta.includeTime;
  if (meta.showInCalendar !== undefined) result.showInCalendar = meta.showInCalendar;
  if (meta.remind !== undefined) result.remind = meta.remind;
  if (meta.options !== undefined) result.options = meta.options;
  if (meta.formula !== undefined) result.formula = meta.formula;
  if (meta.relationTable !== undefined) result.relationTable = meta.relationTable;
  if (meta.summary !== undefined) result.summary = meta.summary;
  return result;
}

function failureMessage(cause: unknown): string {
  if (cause instanceof CollectionInputError) return cause.message;
  if (cause instanceof Error && "cause" in cause && cause.cause instanceof Error) return cause.cause.message;
  if (cause instanceof Error) return cause.message;
  return "The shared tables are unavailable.";
}

export const handleCollectionTool = Effect.fn("CollectionTools.handle")(function* (
  tool: string,
  args: unknown,
  agentId: string,
  collections: CollectionsStore | null,
) {
  if (!COLLECTION_TOOL_NAMES.has(tool)) return null;
  if (!collections) return openBotToolFailure("Shared data is unavailable.");
  const agent = { kind: "agent", agentId } as const;
  const operation = Effect.gen(function* () {
    switch (tool) {
      case "table_describe": {
        const input = yield* parse(describeSchema, args);
        return described(yield* collections.describe(input.table));
      }
      case "table_set_column_meta": {
        const input = yield* parse(columnMetaSchema, args);
        const meta = input.meta === null ? null : compact(input.meta);
        return described(yield* collections.setColumnMeta({ table: input.table, column: input.column, meta }, agent));
      }
      case "table_set_view": {
        const input = yield* parse(viewSchema, args);
        const current = yield* collections.describe(input.table);
        const before = current.views.layouts[input.layout];
        const next: CollectionViewConfig = {
          filters: input.filters?.map(filterOf) ?? before.filters,
          match: input.match ?? before.match,
          groupBy: input.groupBy === undefined ? before.groupBy : input.groupBy,
          sort: input.sort === undefined ? before.sort : input.sort,
          hidden: input.hidden ?? before.hidden,
        };
        const views = {
          layout: input.show ? input.layout : current.views.layout,
          layouts: { ...current.views.layouts, [input.layout]: next },
        };
        return described(yield* collections.setViewsAsAgent({ table: input.table, views }, agentId));
      }
      default: {
        const input = yield* parse(entryNoteSchema, args);
        return yield* collections.setEntryNote(input, agent);
      }
    }
  });
  const result = yield* Effect.result(operation);
  return Result.isFailure(result)
    ? openBotToolFailure(failureMessage(result.failure))
    : openBotToolResult(result.success);
});

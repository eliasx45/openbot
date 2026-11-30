import { INPUT_LIMITS } from "./input-limits";
import { isBoundedString, isIdentifier } from "./ipc-bounded-values";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const COLLECTION_PROPERTY_TYPES = [
  "text",
  "number",
  "price",
  "date",
  "select",
  "checkbox",
  "url",
  "email",
  "phone",
  "formula",
  "relation",
  "tasks",
  "events",
  "notes",
] as const;
export type CollectionPropertyType = (typeof COLLECTION_PROPERTY_TYPES)[number];

export const COLLECTION_LINK_TYPES = [
  "relation",
  "tasks",
  "events",
  "notes",
] as const satisfies readonly CollectionPropertyType[];
export type CollectionLinkType = (typeof COLLECTION_LINK_TYPES)[number];

export const COLLECTION_NUMERIC_TYPES = [
  "number",
  "price",
  "formula",
] as const satisfies readonly CollectionPropertyType[];

export const COLLECTION_LAYOUTS = ["table", "list", "cards", "board"] as const;
export type CollectionLayout = (typeof COLLECTION_LAYOUTS)[number];

export const COLLECTION_REPEAT_UNITS = ["day", "week", "month", "year"] as const;
export type CollectionRepeatUnit = (typeof COLLECTION_REPEAT_UNITS)[number];

export const COLLECTION_REMINDERS = ["none", "day", "1d", "3d", "1w", "1m"] as const;
export type CollectionReminder = (typeof COLLECTION_REMINDERS)[number];

export const COLLECTION_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink"] as const;
export type CollectionColor = (typeof COLLECTION_COLORS)[number];

export const COLLECTION_SUMMARIES = [
  "none",
  "count",
  "count_empty",
  "count_filled",
  "percent_filled",
  "count_unique",
  "checked",
  "unchecked",
  "percent_checked",
  "sum",
  "average",
  "median",
  "min",
  "max",
  "range",
] as const;
export type CollectionSummary = (typeof COLLECTION_SUMMARIES)[number];

export const COLLECTION_FILTER_OPS = [
  "contains",
  "not_contains",
  "is",
  "is_not",
  "empty",
  "not_empty",
  "gt",
  "lt",
  "between",
  "checked",
  "unchecked",
  "any_of",
  "none_of",
  "past",
  "today",
  "this_week",
  "this_month",
  "next_7_days",
  "next_30_days",
  "upcoming",
] as const;
export type CollectionFilterOp = (typeof COLLECTION_FILTER_OPS)[number];

export const COLLECTION_TEMPLATES = ["blank", "subscriptions"] as const;
export type CollectionTemplate = (typeof COLLECTION_TEMPLATES)[number];

export const COLLECTION_LIMITS = {
  options: 50,
  optionName: 60,
  formula: 500,
  currency: 3,
  filters: 20,
  hidden: 200,
  values: 50,
  note: 100_000,
  keys: 500,
  rows: 50_000,
  calendarDays: 400,
  calendarItems: 5_000,
  icon: 16,
  text: 10_000,
} as const;

export const COLLECTION_USER_OWNER = "user";

export const COLLECTION_SIDECAR_TABLES = [
  "_openbot_columns",
  "_openbot_collections",
  "_openbot_entry_notes",
  "_openbot_reminders",
] as const;

export interface CollectionSelectOption {
  name: string;
  color: CollectionColor;
}

export interface CollectionRepeat {
  every: CollectionRepeatUnit;
  interval: number;
}

export interface CollectionPropertyMeta {
  type: CollectionPropertyType;
  currency?: string;
  decimals?: number | null;
  repeat?: CollectionRepeat | null;
  repeatColumn?: string | null;
  includeTime?: boolean;
  showInCalendar?: boolean;
  remind?: CollectionReminder;
  options?: CollectionSelectOption[];
  formula?: string;
  relationTable?: string;
  summary?: CollectionSummary;
}

export interface CollectionColumn {
  name: string;
  sqlType: string;
  primaryKey: boolean;
  virtual: boolean;
  inferred: boolean;
  meta: CollectionPropertyMeta;
}

export interface CollectionFilter {
  column: string;
  op: CollectionFilterOp;
  value?: string | number | null;
  value2?: number | null;
  values?: string[];
}

export interface CollectionSort {
  column: string;
  descending: boolean;
}

export interface CollectionViewConfig {
  filters: CollectionFilter[];
  match: "all" | "any";
  groupBy: string | null;
  sort: CollectionSort | null;
  hidden: string[];
}

export interface CollectionViews {
  layout: CollectionLayout;
  layouts: Record<CollectionLayout, CollectionViewConfig>;
}

export interface CollectionInfo {
  name: string;
  ownerAgentId: string | null;
  rowCount: number | null;
  icon: string | null;
}

export interface CollectionDescription extends CollectionInfo {
  columns: CollectionColumn[];
  titleColumn: string | null;
  editable: boolean;
  views: CollectionViews;
}

export type CollectionCell = string | number | null;

export interface CollectionRow {
  key: number;
  cells: CollectionCell[];
}

export interface CollectionRowsPage {
  table: string;
  rows: CollectionRow[];
  complete: boolean;
  dataVersion: number;
}

export interface CollectionTableInput {
  table: string;
}

export interface CollectionUpdateInput {
  table: string;
  key: number;
  column: string;
  value: CollectionCell;
}

export interface CollectionInsertInput {
  table: string;
  values: Record<string, CollectionCell>;
}

export interface CollectionInsertResult {
  key: number | null;
}

export interface CollectionDeleteInput {
  table: string;
  keys: number[];
}

export interface CollectionCreateInput {
  name: string;
  template: CollectionTemplate;
}

export interface CollectionAddColumnInput {
  table: string;
  name: string;
  meta: CollectionPropertyMeta;
}

export interface CollectionColumnMetaInput {
  table: string;
  column: string;
  meta: CollectionPropertyMeta | null;
}

export interface CollectionRenameColumnInput {
  table: string;
  column: string;
  to: string;
}

export interface CollectionColumnInput {
  table: string;
  column: string;
}

export interface CollectionViewsInput {
  table: string;
  views: CollectionViews;
}

export interface CollectionIconInput {
  table: string;
  icon: string | null;
}

export interface CollectionEntryInput {
  table: string;
  key: number;
}

export interface CollectionEntryNote {
  table: string;
  key: number;
  body: string;
  updatedAt: string | null;
}

export interface CollectionEntryNoteInput {
  table: string;
  key: number;
  body: string;
}

export interface CollectionCalendarQuery {
  from: string;
  to: string;
}

export interface CollectionCalendarItem {
  id: string;
  table: string;
  key: number;
  column: string;
  title: string;
  date: string;
  time: string | null;
  repeats: boolean;
  label: string | null;
  remind: CollectionReminder;
  icon: string | null;
}

export interface SharedTablesChangedEvent {
  type: "shared-tables-changed";
  tables: string[] | null;
  source: "agent" | "user";
  agentId?: string;
}

export function defaultCollectionViewConfig(): CollectionViewConfig {
  return { filters: [], match: "all", groupBy: null, sort: null, hidden: [] };
}

export function defaultCollectionViews(): CollectionViews {
  return {
    layout: "table",
    layouts: {
      table: defaultCollectionViewConfig(),
      list: defaultCollectionViewConfig(),
      cards: defaultCollectionViewConfig(),
      board: defaultCollectionViewConfig(),
    },
  };
}

function isTableName(value: unknown): value is string {
  return isBoundedString(value, INPUT_LIMITS.sharedTableName) && value.trim().length > 0;
}

function isColumnName(value: unknown): value is string {
  return isBoundedString(value, 128) && value.trim().length > 0;
}

function isRowKey(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value);
}

export function isCollectionCell(value: unknown): value is CollectionCell {
  return (
    value === null || (isNumber(value) && Number.isFinite(value)) || isBoundedString(value, COLLECTION_LIMITS.text)
  );
}

function isOptional(value: unknown, guard: (value: unknown) => boolean): boolean {
  return value === undefined || guard(value);
}

function isNullable(value: unknown, guard: (value: unknown) => boolean): boolean {
  return value === undefined || value === null || guard(value);
}

export function isCollectionRepeat(value: unknown): value is CollectionRepeat {
  return (
    isDynamicRecord(value) &&
    isOneOf(COLLECTION_REPEAT_UNITS, value.every) &&
    isNumber(value.interval) &&
    Number.isInteger(value.interval) &&
    value.interval >= 1 &&
    value.interval <= 60
  );
}

function isSelectOption(value: unknown): value is CollectionSelectOption {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, COLLECTION_LIMITS.optionName) &&
    value.name.trim().length > 0 &&
    isOneOf(COLLECTION_COLORS, value.color)
  );
}

export function isCollectionPropertyMeta(value: unknown): value is CollectionPropertyMeta {
  return (
    isDynamicRecord(value) &&
    isOneOf(COLLECTION_PROPERTY_TYPES, value.type) &&
    isOptional(value.currency, (currency) => isString(currency) && /^[A-Z]{3}$/u.test(currency)) &&
    isNullable(value.decimals, (decimals) => isNumber(decimals) && [0, 1, 2].includes(decimals)) &&
    isNullable(value.repeat, isCollectionRepeat) &&
    isNullable(value.repeatColumn, isColumnName) &&
    isOptional(value.includeTime, isBoolean) &&
    isOptional(value.showInCalendar, isBoolean) &&
    isOptional(value.remind, (remind) => isOneOf(COLLECTION_REMINDERS, remind)) &&
    isOptional(
      value.options,
      (options) =>
        Array.isArray(options) && options.length <= COLLECTION_LIMITS.options && options.every(isSelectOption),
    ) &&
    isOptional(value.formula, (formula) => isBoundedString(formula, COLLECTION_LIMITS.formula)) &&
    isOptional(value.relationTable, isTableName) &&
    isOptional(value.summary, (summary) => isOneOf(COLLECTION_SUMMARIES, summary))
  );
}

function isCollectionFilter(value: unknown): value is CollectionFilter {
  return (
    isDynamicRecord(value) &&
    isColumnName(value.column) &&
    isOneOf(COLLECTION_FILTER_OPS, value.op) &&
    isNullable(value.value, (inner) => isNumber(inner) || isBoundedString(inner, 500)) &&
    isNullable(value.value2, isNumber) &&
    isOptional(
      value.values,
      (values) =>
        Array.isArray(values) &&
        values.length <= COLLECTION_LIMITS.values &&
        values.every((entry) => isBoundedString(entry, 500)),
    )
  );
}

export function isCollectionViewConfig(value: unknown): value is CollectionViewConfig {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.filters) &&
    value.filters.length <= COLLECTION_LIMITS.filters &&
    value.filters.every(isCollectionFilter) &&
    (value.match === "all" || value.match === "any") &&
    (value.groupBy === null || isColumnName(value.groupBy)) &&
    (value.sort === null ||
      (isDynamicRecord(value.sort) && isColumnName(value.sort.column) && isBoolean(value.sort.descending))) &&
    Array.isArray(value.hidden) &&
    value.hidden.length <= COLLECTION_LIMITS.hidden &&
    value.hidden.every(isColumnName)
  );
}

function hasEveryLayout(layouts: DynamicRecord): boolean {
  return COLLECTION_LAYOUTS.every((layout) => isCollectionViewConfig(layouts[layout]));
}

export function isCollectionViews(value: unknown): value is CollectionViews {
  return (
    isDynamicRecord(value) &&
    isOneOf(COLLECTION_LAYOUTS, value.layout) &&
    isDynamicRecord(value.layouts) &&
    hasEveryLayout(value.layouts)
  );
}

function isCollectionColumn(value: unknown): value is CollectionColumn {
  return (
    isDynamicRecord(value) &&
    isColumnName(value.name) &&
    isString(value.sqlType) &&
    isBoolean(value.primaryKey) &&
    isBoolean(value.virtual) &&
    isBoolean(value.inferred) &&
    isCollectionPropertyMeta(value.meta)
  );
}

export function isCollectionInfo(value: unknown): value is CollectionInfo {
  return (
    isDynamicRecord(value) &&
    isTableName(value.name) &&
    (value.ownerAgentId === null || isIdentifier(value.ownerAgentId)) &&
    (value.rowCount === null || isNumber(value.rowCount)) &&
    (value.icon === null || isBoundedString(value.icon, COLLECTION_LIMITS.icon))
  );
}

export function isCollectionDescription(value: unknown): value is CollectionDescription {
  return (
    isCollectionInfo(value) &&
    isDynamicRecord(value) &&
    Array.isArray(value.columns) &&
    value.columns.every(isCollectionColumn) &&
    (value.titleColumn === null || isColumnName(value.titleColumn)) &&
    isBoolean(value.editable) &&
    isCollectionViews(value.views)
  );
}

export function isCollectionRowsPage(value: unknown): value is CollectionRowsPage {
  return (
    isDynamicRecord(value) &&
    isTableName(value.table) &&
    Array.isArray(value.rows) &&
    value.rows.length <= COLLECTION_LIMITS.rows &&
    value.rows.every(
      (row) =>
        isDynamicRecord(row) && isRowKey(row.key) && Array.isArray(row.cells) && row.cells.every(isCollectionCell),
    ) &&
    isBoolean(value.complete) &&
    isNumber(value.dataVersion)
  );
}

export function isCollectionTableInput(value: unknown): value is CollectionTableInput {
  return isDynamicRecord(value) && isTableName(value.table);
}

export function isCollectionUpdateInput(value: unknown): value is CollectionUpdateInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    isRowKey(value.key) &&
    isColumnName(value.column) &&
    isCollectionCell(value.value)
  );
}

export function isCollectionInsertInput(value: unknown): value is CollectionInsertInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    isDynamicRecord(value.values) &&
    Object.keys(value.values).length <= 200 &&
    Object.entries(value.values).every(([name, cell]) => isColumnName(name) && isCollectionCell(cell))
  );
}

export function isCollectionInsertResult(value: unknown): value is CollectionInsertResult {
  return isDynamicRecord(value) && (value.key === null || isRowKey(value.key));
}

export function isCollectionDeleteInput(value: unknown): value is CollectionDeleteInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    Array.isArray(value.keys) &&
    value.keys.length > 0 &&
    value.keys.length <= COLLECTION_LIMITS.keys &&
    value.keys.every(isRowKey)
  );
}

export function isCollectionCreateInput(value: unknown): value is CollectionCreateInput {
  return isDynamicRecord(value) && isTableName(value.name) && isOneOf(COLLECTION_TEMPLATES, value.template);
}

export function isCollectionAddColumnInput(value: unknown): value is CollectionAddColumnInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    isColumnName(value.name) &&
    isCollectionPropertyMeta(value.meta)
  );
}

export function isCollectionColumnMetaInput(value: unknown): value is CollectionColumnMetaInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    isColumnName(value.column) &&
    (value.meta === null || isCollectionPropertyMeta(value.meta))
  );
}

export function isCollectionColumnInput(value: unknown): value is CollectionColumnInput {
  return isCollectionTableInput(value) && isDynamicRecord(value) && isColumnName(value.column);
}

export function isCollectionRenameColumnInput(value: unknown): value is CollectionRenameColumnInput {
  return isCollectionColumnInput(value) && isDynamicRecord(value) && isColumnName(value.to);
}

export function isCollectionViewsInput(value: unknown): value is CollectionViewsInput {
  return isCollectionTableInput(value) && isDynamicRecord(value) && isCollectionViews(value.views);
}

export function isCollectionIconInput(value: unknown): value is CollectionIconInput {
  return (
    isCollectionTableInput(value) &&
    isDynamicRecord(value) &&
    (value.icon === null || isBoundedString(value.icon, COLLECTION_LIMITS.icon))
  );
}

export function isCollectionEntryInput(value: unknown): value is CollectionEntryInput {
  return isCollectionTableInput(value) && isDynamicRecord(value) && isRowKey(value.key);
}

export function isCollectionEntryNoteInput(value: unknown): value is CollectionEntryNoteInput {
  return isCollectionEntryInput(value) && isDynamicRecord(value) && isBoundedString(value.body, COLLECTION_LIMITS.note);
}

export function isCollectionEntryNote(value: unknown): value is CollectionEntryNote {
  return (
    isCollectionEntryNoteInput(value) &&
    isDynamicRecord(value) &&
    (value.updatedAt === null || isString(value.updatedAt))
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export function isCollectionCalendarQuery(value: unknown): value is CollectionCalendarQuery {
  return (
    isDynamicRecord(value) && isString(value.from) && DATE.test(value.from) && isString(value.to) && DATE.test(value.to)
  );
}

export function isCollectionCalendarItem(value: unknown): value is CollectionCalendarItem {
  return (
    isDynamicRecord(value) &&
    isString(value.id) &&
    isTableName(value.table) &&
    isRowKey(value.key) &&
    isColumnName(value.column) &&
    isString(value.title) &&
    isString(value.date) &&
    DATE.test(value.date) &&
    (value.time === null || isString(value.time)) &&
    isBoolean(value.repeats) &&
    (value.label === null || isString(value.label)) &&
    isOneOf(COLLECTION_REMINDERS, value.remind) &&
    (value.icon === null || isString(value.icon))
  );
}

export function isSharedTablesChangedEvent(value: unknown): value is SharedTablesChangedEvent {
  return (
    isDynamicRecord(value) &&
    value.type === "shared-tables-changed" &&
    (value.tables === null ||
      (Array.isArray(value.tables) &&
        value.tables.length <= INPUT_LIMITS.sharedTables &&
        value.tables.every(isTableName))) &&
    (value.source === "agent" || value.source === "user") &&
    isOptional(value.agentId, isIdentifier)
  );
}

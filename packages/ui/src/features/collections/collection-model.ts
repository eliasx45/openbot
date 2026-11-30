import {
  addDays,
  type CompiledFormula,
  checkboxCell,
  compileFormula,
  dayNumber,
  defaultSummary,
  formatNumber,
  formatPrice,
  nextOccurrence,
  numericCell,
  type PriceValue,
  parseCollectionDate,
  parsePrice,
  type RecurringCost,
  recurringCosts,
  resolveRepeat,
  summarizeNumbers,
} from "@openbot/contracts/collection-values";
import type {
  CollectionCell,
  CollectionColor,
  CollectionColumn,
  CollectionDescription,
  CollectionFilter,
  CollectionLayout,
  CollectionRepeat,
  CollectionRow,
  CollectionSummary,
  CollectionViewConfig,
} from "@openbot/contracts/collections";

export interface CollectionLink {
  id: string;
  title: string | null;
}

export interface CollectionModel {
  description: CollectionDescription;
  columns: CollectionColumn[];
  visible: (config: CollectionViewConfig) => CollectionColumn[];
  title: CollectionColumn | null;
  value: (row: CollectionRow, column: CollectionColumn) => CollectionCell;
  number: (row: CollectionRow, column: CollectionColumn) => number | null;
  price: (row: CollectionRow, column: CollectionColumn) => PriceValue | null;
  repeat: (row: CollectionRow, column: CollectionColumn) => CollectionRepeat | null;
  formulaError: (column: CollectionColumn) => string | null;
}

export function createCollectionModel(description: CollectionDescription): CollectionModel {
  const stored = description.columns.filter((column) => !column.virtual);
  const position = new Map(stored.map((column, index) => [column.name, index]));
  const byName = new Map(description.columns.map((column) => [column.name.toLowerCase(), column]));
  const formulas = new Map<string, { compiled: CompiledFormula | null; error: string | null }>();
  const known = description.columns.map((column) => column.name);
  for (const column of description.columns) {
    if (column.meta.type !== "formula") continue;
    const compiled = compileFormula(column.meta.formula ?? "", known);
    formulas.set(
      column.name,
      compiled.ok
        ? { compiled: compiled.formula, error: null }
        : {
            compiled: null,
            error: "name" in compiled.error ? `${compiled.error.kind}:${compiled.error.name}` : compiled.error.kind,
          },
    );
  }
  const raw = (row: CollectionRow, name: string): CollectionCell | undefined => {
    const index = position.get(name);
    return index === undefined ? undefined : row.cells[index];
  };
  const evaluating = new Set<string>();
  const model: CollectionModel = {
    description,
    columns: description.columns,
    visible: (config) => {
      const hidden = new Set(config.hidden.map((name) => name.toLowerCase()));
      return description.columns.filter(
        (column) => !hidden.has(column.name.toLowerCase()) && !(column.primaryKey && column.meta.type === "number"),
      );
    },
    title: description.titleColumn ? (byName.get(description.titleColumn.toLowerCase()) ?? null) : null,
    value: (row, column) => {
      if (column.meta.type !== "formula") return raw(row, column.name) ?? null;
      const formula = formulas.get(column.name)?.compiled;
      if (!formula || evaluating.has(column.name)) return null;
      evaluating.add(column.name);
      try {
        return formula.evaluate((name) => {
          const target = byName.get(name.toLowerCase());
          return target ? model.number(row, target) : null;
        });
      } finally {
        evaluating.delete(column.name);
      }
    },
    number: (row, column) => {
      const cell = model.value(row, column);
      if (column.meta.type === "checkbox") return checkboxCell(cell) ? 1 : 0;
      if (column.meta.type === "price") return parsePrice(cell, column.meta.currency ?? "USD")?.amount ?? null;
      return numericCell(cell);
    },
    price: (row, column) => parsePrice(model.value(row, column), column.meta.currency ?? "USD"),
    repeat: (row, column) => resolveRepeat(column.meta, (name) => raw(row, name)),
    formulaError: (column) => formulas.get(column.name)?.error ?? null,
  };
  return model;
}

export function isEmptyCell(cell: CollectionCell | undefined): boolean {
  if (cell === null || cell === undefined) return true;
  if (typeof cell === "string") return cell.trim().length === 0 || cell.trim() === "[]";
  return false;
}

export function parseLinks(cell: CollectionCell | undefined): CollectionLink[] {
  if (cell === null || cell === undefined) return [];
  if (typeof cell === "number") return [{ id: String(cell), title: null }];
  const text = cell.trim();
  if (text.length === 0) return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed))
        return parsed.flatMap((entry): CollectionLink[] => {
          if (typeof entry === "string" || typeof entry === "number") return [{ id: String(entry), title: null }];
          if (typeof entry === "object" && entry !== null && "id" in entry) {
            const id = entry.id;
            const title = "title" in entry && typeof entry.title === "string" ? entry.title : null;
            return typeof id === "string" || typeof id === "number" ? [{ id: String(id), title }] : [];
          }
          return [];
        });
    } catch {
      return [];
    }
  }
  return text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((id) => ({ id, title: null }));
}

export function storedLinks(links: readonly CollectionLink[]): CollectionCell {
  if (links.length === 0) return null;
  return JSON.stringify(links.map((link) => (link.title ? { id: link.id, title: link.title } : link.id)));
}

const collators = new Map<string, Intl.Collator>();
function collator(): Intl.Collator {
  let found = collators.get("base");
  if (!found) {
    found = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
    collators.set("base", found);
  }
  return found;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let found = dateFormats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" });
    dateFormats.set(key, found);
  }
  return found;
}

export function formatCollectionDate(date: string, time: string | null, today: string): string {
  const instant = new Date(dayNumber(date) * 86_400_000);
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  const text = dateFormat(sameYear ? "short" : "long", {
    month: "short",
    day: "numeric",
    weekday: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(instant);
  return time ? `${text} ${time}` : text;
}

export function shownDate(
  model: CollectionModel,
  row: CollectionRow,
  column: CollectionColumn,
  today: string,
): { date: string; time: string | null; repeats: boolean } | null {
  const parsed = parseCollectionDate(model.value(row, column));
  if (!parsed) return null;
  const repeat = model.repeat(row, column);
  return {
    date: nextOccurrence(parsed.date, repeat, today) ?? parsed.date,
    time: parsed.time,
    repeats: repeat !== null,
  };
}

export function displayText(
  model: CollectionModel,
  row: CollectionRow,
  column: CollectionColumn,
  today: string,
): string {
  const cell = model.value(row, column);
  if (isEmptyCell(cell)) return "";
  switch (column.meta.type) {
    case "price": {
      const price = model.price(row, column);
      return price ? formatPrice(price.amount, price.currency, column.meta.decimals) : String(cell);
    }
    case "number":
    case "formula": {
      const value = model.number(row, column);
      return value === null ? String(cell ?? "") : formatNumber(value, column.meta.decimals);
    }
    case "date": {
      const shown = shownDate(model, row, column, today);
      return shown ? formatCollectionDate(shown.date, shown.time, today) : String(cell);
    }
    case "checkbox":
      return "";
    case "url":
      return String(cell)
        .replace(/^https?:\/\/(www\.)?/u, "")
        .replace(/\/$/u, "");
    case "relation":
    case "tasks":
    case "events":
    case "notes":
      return parseLinks(cell)
        .map((link) => link.title ?? link.id)
        .join(", ");
    default:
      return String(cell);
  }
}

export function optionColor(column: CollectionColumn, value: CollectionCell | undefined): CollectionColor {
  if (typeof value !== "string") return "gray";
  return column.meta.options?.find((option) => option.name.toLowerCase() === value.toLowerCase())?.color ?? "gray";
}

function sortKey(
  model: CollectionModel,
  row: CollectionRow,
  column: CollectionColumn,
  today: string,
): number | string | null {
  const cell = model.value(row, column);
  if (isEmptyCell(cell)) return null;
  switch (column.meta.type) {
    case "number":
    case "price":
    case "formula":
    case "checkbox":
      return model.number(row, column);
    case "date": {
      const shown = shownDate(model, row, column, today);
      return shown ? `${shown.date}T${shown.time ?? "00:00"}` : String(cell);
    }
    case "select": {
      const index = column.meta.options?.findIndex(
        (option) => option.name.toLowerCase() === String(cell).toLowerCase(),
      );
      return index === undefined || index < 0 ? 10_000 : index;
    }
    default:
      return displayText(model, row, column, today);
  }
}

function startOfWeek(today: string): string {
  const weekday = new Date(dayNumber(today) * 86_400_000).getUTCDay();
  return addDays(today, -((weekday + 6) % 7));
}

function matchesFilter(
  model: CollectionModel,
  row: CollectionRow,
  column: CollectionColumn,
  filter: CollectionFilter,
  today: string,
): boolean {
  const cell = model.value(row, column);
  const empty = isEmptyCell(cell);
  switch (filter.op) {
    case "empty":
      return empty;
    case "not_empty":
      return !empty;
    case "checked":
      return checkboxCell(cell);
    case "unchecked":
      return !checkboxCell(cell);
    case "contains":
    case "not_contains": {
      const needle = String(filter.value ?? "").toLowerCase();
      const found =
        displayText(model, row, column, today).toLowerCase().includes(needle) ||
        String(cell ?? "")
          .toLowerCase()
          .includes(needle);
      return filter.op === "contains" ? found : !found;
    }
    case "is":
    case "is_not": {
      const numeric = column.meta.type === "number" || column.meta.type === "price" || column.meta.type === "formula";
      const same = numeric
        ? model.number(row, column) === numericCell(filter.value ?? null)
        : String(cell ?? "").toLowerCase() === String(filter.value ?? "").toLowerCase();
      return filter.op === "is" ? same : !same;
    }
    case "gt":
    case "lt":
    case "between": {
      const value = model.number(row, column);
      const target = numericCell(filter.value ?? null);
      if (value === null || target === null) return false;
      if (filter.op === "gt") return value > target;
      if (filter.op === "lt") return value < target;
      return value >= target && value <= (filter.value2 ?? target);
    }
    case "any_of":
    case "none_of": {
      const wanted = new Set((filter.values ?? []).map((value) => value.toLowerCase()));
      const hit = typeof cell === "string" && wanted.has(cell.toLowerCase());
      return filter.op === "any_of" ? hit : !hit;
    }
    default: {
      const shown = shownDate(model, row, column, today);
      if (!shown) return false;
      const date = shown.date;
      switch (filter.op) {
        case "past":
          return date < today;
        case "today":
          return date === today;
        case "this_week": {
          const start = startOfWeek(today);
          return date >= start && date <= addDays(start, 6);
        }
        case "this_month":
          return date.slice(0, 7) === today.slice(0, 7);
        case "next_7_days":
          return date >= today && date <= addDays(today, 7);
        case "next_30_days":
          return date >= today && date <= addDays(today, 30);
        default:
          return date >= today;
      }
    }
  }
}

export interface CollectionGroup {
  id: string;
  label: string;
  color: CollectionColor | null;
  value: CollectionCell;
  rows: CollectionRow[];
}

export interface CollectionResult {
  rows: CollectionRow[];
  groups: CollectionGroup[] | null;
  groupColumn: CollectionColumn | null;
}

const NO_VALUE = "\u0000none";

export function boardColumn(model: CollectionModel, config: CollectionViewConfig): CollectionColumn | null {
  const chosen = config.groupBy ? model.columns.find((column) => column.name === config.groupBy) : undefined;
  return (
    chosen ??
    model.columns.find((column) => column.meta.type === "select") ??
    model.columns.find((column) => column.meta.type === "checkbox") ??
    null
  );
}

export function applyView(
  model: CollectionModel,
  rows: readonly CollectionRow[],
  config: CollectionViewConfig,
  layout: CollectionLayout,
  today: string,
): CollectionResult {
  const filters = config.filters
    .map((filter) => ({ filter, column: model.columns.find((column) => column.name === filter.column) }))
    .filter((entry): entry is { filter: CollectionFilter; column: CollectionColumn } => entry.column !== undefined);
  let shown =
    filters.length === 0
      ? [...rows]
      : rows.filter((row) =>
          config.match === "any"
            ? filters.some(({ filter, column }) => matchesFilter(model, row, column, filter, today))
            : filters.every(({ filter, column }) => matchesFilter(model, row, column, filter, today)),
        );
  const sortColumn = config.sort ? model.columns.find((column) => column.name === config.sort?.column) : undefined;
  if (sortColumn) {
    const direction = config.sort?.descending ? -1 : 1;
    const keys = new Map(shown.map((row) => [row.key, sortKey(model, row, sortColumn, today)]));
    const compare = collator();
    shown = shown.sort((a, b) => {
      const left = keys.get(a.key) ?? null;
      const right = keys.get(b.key) ?? null;
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
      return compare.compare(String(left), String(right)) * direction;
    });
  }
  const groupColumn =
    layout === "board"
      ? boardColumn(model, config)
      : config.groupBy
        ? (model.columns.find((column) => column.name === config.groupBy) ?? null)
        : null;
  if (!groupColumn) return { rows: shown, groups: null, groupColumn: null };
  const groups = new Map<string, CollectionGroup>();
  const ensure = (id: string, label: string, color: CollectionColor | null, value: CollectionCell) => {
    let group = groups.get(id);
    if (!group) {
      group = { id, label, color, value, rows: [] };
      groups.set(id, group);
    }
    return group;
  };
  if (groupColumn.meta.type === "select")
    for (const option of groupColumn.meta.options ?? [])
      ensure(option.name.toLowerCase(), option.name, option.color, option.name);
  if (groupColumn.meta.type === "checkbox") {
    ensure("1", "1", null, 1);
    ensure("0", "0", null, 0);
  }
  for (const row of shown) {
    const cell = model.value(row, groupColumn);
    if (groupColumn.meta.type === "checkbox") {
      const checked = checkboxCell(cell);
      ensure(checked ? "1" : "0", checked ? "1" : "0", null, checked ? 1 : 0).rows.push(row);
      continue;
    }
    if (isEmptyCell(cell)) {
      ensure(NO_VALUE, "", null, null).rows.push(row);
      continue;
    }
    if (groupColumn.meta.type === "date") {
      const shownValue = shownDate(model, row, groupColumn, today);
      const month = shownValue ? shownValue.date.slice(0, 7) : String(cell);
      ensure(month, month, null, null).rows.push(row);
      continue;
    }
    const label = displayText(model, row, groupColumn, today);
    ensure(
      label.toLowerCase(),
      label,
      groupColumn.meta.type === "select" ? optionColor(groupColumn, cell) : null,
      cell,
    ).rows.push(row);
  }
  const ordered = [...groups.values()];
  if (groupColumn.meta.type === "date")
    ordered.sort((a, b) => (a.id === NO_VALUE ? 1 : b.id === NO_VALUE ? -1 : a.id.localeCompare(b.id)));
  else if (groupColumn.meta.type !== "select" && groupColumn.meta.type !== "checkbox")
    ordered.sort((a, b) => (a.id === NO_VALUE ? 1 : b.id === NO_VALUE ? -1 : collator().compare(a.label, b.label)));
  else {
    const none = ordered.findIndex((group) => group.id === NO_VALUE);
    if (none >= 0) ordered.push(...ordered.splice(none, 1));
  }
  return { rows: shown, groups: ordered, groupColumn };
}

export function isNoValueGroup(group: CollectionGroup): boolean {
  return group.id === NO_VALUE;
}

export type SummaryValue =
  | { kind: "none" }
  | { kind: "number"; value: number; percent: boolean }
  | { kind: "prices"; values: PriceValue[] };

export function summaryKind(column: CollectionColumn): CollectionSummary {
  return column.meta.summary ?? defaultSummary(column.meta.type);
}

export function summarize(
  model: CollectionModel,
  rows: readonly CollectionRow[],
  column: CollectionColumn,
  kind: CollectionSummary = summaryKind(column),
): SummaryValue {
  if (kind === "none") return { kind: "none" };
  const cells = rows.map((row) => model.value(row, column));
  const filled = cells.filter((cell) => !isEmptyCell(cell)).length;
  switch (kind) {
    case "count":
      return { kind: "number", value: rows.length, percent: false };
    case "count_empty":
      return { kind: "number", value: rows.length - filled, percent: false };
    case "count_filled":
      return { kind: "number", value: filled, percent: false };
    case "percent_filled":
      return { kind: "number", value: rows.length === 0 ? 0 : (filled / rows.length) * 100, percent: true };
    case "count_unique":
      return {
        kind: "number",
        value: new Set(cells.filter((cell) => !isEmptyCell(cell)).map((cell) => String(cell).toLowerCase())).size,
        percent: false,
      };
    case "checked":
    case "unchecked":
    case "percent_checked": {
      const checked = cells.filter((cell) => checkboxCell(cell)).length;
      if (kind === "checked") return { kind: "number", value: checked, percent: false };
      if (kind === "unchecked") return { kind: "number", value: rows.length - checked, percent: false };
      return { kind: "number", value: rows.length === 0 ? 0 : (checked / rows.length) * 100, percent: true };
    }
    default: {
      if (column.meta.type === "price") {
        const byCurrency = new Map<string, number[]>();
        for (const row of rows) {
          const price = model.price(row, column);
          if (!price) continue;
          const list = byCurrency.get(price.currency) ?? [];
          list.push(price.amount);
          byCurrency.set(price.currency, list);
        }
        if (byCurrency.size === 0) byCurrency.set(column.meta.currency ?? "USD", []);
        return {
          kind: "prices",
          values: [...byCurrency].flatMap(([currency, amounts]) => {
            const value = summarizeNumbers(kind, amounts);
            return value === null ? [] : [{ amount: value, currency }];
          }),
        };
      }
      const numbers = rows.flatMap((row) => {
        const value = model.number(row, column);
        return value === null ? [] : [value];
      });
      const value = summarizeNumbers(kind, numbers);
      return value === null ? { kind: "none" } : { kind: "number", value, percent: false };
    }
  }
}

export function summaryText(value: SummaryValue, column: CollectionColumn): string | null {
  if (value.kind === "none") return null;
  if (value.kind === "prices")
    return value.values.map((price) => formatPrice(price.amount, price.currency, column.meta.decimals)).join(" · ");
  return value.percent
    ? `${Math.round(value.value)}%`
    : formatNumber(value.value, Number.isInteger(value.value) ? 0 : 2);
}

export function recurringTotals(model: CollectionModel, rows: readonly CollectionRow[]): RecurringCost[] {
  const price = model.columns.find((column) => column.meta.type === "price");
  const date = model.columns.find(
    (column) => column.meta.type === "date" && (column.meta.repeat || column.meta.repeatColumn),
  );
  if (!price || !date) return [];
  const entries: { price: PriceValue; repeat: CollectionRepeat }[] = [];
  for (const row of rows) {
    if (isEmptyCell(model.value(row, date))) continue;
    const amount = model.price(row, price);
    const repeat = model.repeat(row, date);
    if (amount && repeat) entries.push({ price: amount, repeat });
  }
  return recurringCosts(entries);
}

export function nextCalendarDate(
  model: CollectionModel,
  row: CollectionRow,
  today: string,
): { column: CollectionColumn; date: string; time: string | null; remind: boolean } | null {
  let best: { column: CollectionColumn; date: string; time: string | null; remind: boolean } | null = null;
  for (const column of model.columns) {
    if (column.meta.type !== "date" || !column.meta.showInCalendar) continue;
    const shown = shownDate(model, row, column, today);
    if (!shown || shown.date < today) continue;
    if (!best || shown.date < best.date)
      best = { column, date: shown.date, time: shown.time, remind: (column.meta.remind ?? "none") !== "none" };
  }
  return best;
}

export function tagStyle(color: CollectionColor): Record<string, string> {
  return {
    "--collection-tag-text": `var(--openbot-tag-${color}-text)`,
    "--collection-tag-soft": `var(--openbot-tag-${color}-soft)`,
  };
}

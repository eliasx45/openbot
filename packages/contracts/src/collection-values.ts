import type {
  CollectionCell,
  CollectionPropertyMeta,
  CollectionPropertyType,
  CollectionRepeat,
  CollectionSummary,
} from "./collections";

export interface PriceValue {
  amount: number;
  currency: string;
}

export interface CollectionDateValue {
  date: string;
  time: string | null;
}

const CURRENCY_SYMBOLS: readonly (readonly [string, string])[] = [
  ["R$", "BRL"],
  ["C$", "CAD"],
  ["A$", "AUD"],
  ["US$", "USD"],
  ["zł", "PLN"],
  ["Ft", "HUF"],
  ["kr", "SEK"],
  ["Kč", "CZK"],
  ["$", "USD"],
  ["€", "EUR"],
  ["£", "GBP"],
  ["¥", "JPY"],
  ["₹", "INR"],
  ["₩", "KRW"],
  ["₽", "RUB"],
  ["₺", "TRY"],
  ["₪", "ILS"],
];

const ISO_CURRENCY = /(?<![A-Za-z])([A-Za-z]{3})(?![A-Za-z])/u;
const SPACES = /[\s  ']/gu;

export function parseLocaleNumber(text: string): number | null {
  let value = text.replace(SPACES, "");
  if (value.length === 0) return null;
  const negative = /^[-−(]/u.test(value) || /\)$/u.test(value);
  value = value.replace(/^[-−+(]+|\)+$/gu, "");
  if (!/^[\d.,]+$/u.test(value) || !/\d/u.test(value)) return null;
  const lastDot = value.lastIndexOf(".");
  const lastComma = value.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? "." : ",";
    const group = decimal === "." ? "," : ".";
    value = value.replaceAll(group, "").replace(decimal, ".");
  } else if (lastComma >= 0) {
    const commas = value.split(",").length - 1;
    const after = value.length - lastComma - 1;
    value = commas > 1 || after === 3 ? value.replaceAll(",", "") : value.replace(",", ".");
  } else if (lastDot >= 0) {
    const dots = value.split(".").length - 1;
    if (dots > 1) value = value.replaceAll(".", "");
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
}

export function parsePrice(cell: CollectionCell | undefined, defaultCurrency: string): PriceValue | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? { amount: cell, currency: defaultCurrency } : null;
  let text = cell.trim();
  if (text.length === 0) return null;
  let currency: string | null = null;
  for (const [symbol, code] of CURRENCY_SYMBOLS) {
    if (text.includes(symbol)) {
      currency = code;
      text = text.replace(symbol, " ");
      break;
    }
  }
  const iso = ISO_CURRENCY.exec(text);
  if (iso?.[1]) {
    currency ??= iso[1].toUpperCase();
    text = text.replace(iso[1], " ");
  }
  const amount = parseLocaleNumber(text);
  if (amount === null) return null;
  return { amount, currency: currency ?? defaultCurrency };
}

export function storedPrice(input: string, columnCurrency: string): CollectionCell {
  const price = parsePrice(input, columnCurrency);
  if (!price) return input.trim().length === 0 ? null : input.trim();
  if (price.currency === columnCurrency) return price.amount;
  return `${roundTo(price.amount, 2)} ${price.currency}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(key: string, create: () => Intl.NumberFormat): Intl.NumberFormat {
  let found = formatters.get(key);
  if (!found) {
    found = create();
    formatters.set(key, found);
  }
  return found;
}

export function formatPrice(amount: number, currency: string, decimals?: number | null): string {
  const fraction = decimals ?? (Number.isInteger(roundTo(amount, 2)) ? 0 : 2);
  try {
    return formatter(`price:${currency}:${fraction}`, () =>
      Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: fraction,
        maximumFractionDigits: fraction,
      }),
    ).format(amount);
  } catch {
    return `${formatNumber(amount, fraction)} ${currency}`;
  }
}

export function formatNumber(value: number, decimals?: number | null): string {
  const fixed = decimals ?? null;
  return formatter(`number:${fixed ?? "auto"}`, () =>
    Intl.NumberFormat(undefined, {
      minimumFractionDigits: fixed ?? 0,
      maximumFractionDigits: fixed ?? 4,
    }),
  ).format(value);
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** Math.max(0, Math.min(10, Math.trunc(digits)));
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function numericCell(cell: CollectionCell | undefined): number | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  return parseLocaleNumber(cell.replace(/[^\d.,\s  '()+\-−]/gu, ""));
}

export function checkboxCell(cell: CollectionCell | undefined): boolean {
  if (cell === null || cell === undefined) return false;
  if (typeof cell === "number") return cell !== 0;
  return /^(1|true|yes|y|on|x|✓|checked|done)$/iu.test(cell.trim());
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/u;

function validDate(year: number, month: number, day: number): boolean {
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function parseCollectionDate(cell: CollectionCell | undefined): CollectionDateValue | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === "number") {
    if (!Number.isFinite(cell) || cell < 1e9) return null;
    const date = new Date(cell > 1e11 ? cell : cell * 1000);
    return { date: localDate(date), time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
  }
  const text = cell.trim();
  const only = DATE_ONLY.exec(text);
  if (only) {
    const [year, month, day] = [Number(only[1]), Number(only[2]), Number(only[3])];
    return validDate(year, month, day) ? { date: text, time: null } : null;
  }
  const local = LOCAL_DATE_TIME.exec(text);
  if (local) {
    const [year, month, day] = [Number(local[1]), Number(local[2]), Number(local[3])];
    if (!validDate(year, month, day) || Number(local[4]) > 23 || Number(local[5]) > 59) return null;
    return { date: `${local[1]}-${local[2]}-${local[3]}`, time: `${local[4]}:${local[5]}` };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/u.test(text)) {
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return null;
    return { date: localDate(date), time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
  }
  return null;
}

export function storedDate(value: CollectionDateValue): string {
  return value.time ? `${value.date}T${value.time}` : value.date;
}

export function dayNumber(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return Math.floor(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1) / 86_400_000);
}

export function dateFromDayNumber(day: number): string {
  const date = new Date(day * 86_400_000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addDays(date: string, days: number): string {
  return dateFromDayNumber(dayNumber(date) + days);
}

function monthStep(date: string, months: number): string | null {
  const [year, month, day] = date.split("-").map(Number);
  const index = (year ?? 1970) * 12 + ((month ?? 1) - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  if (!validDate(nextYear, nextMonth, day ?? 1)) return null;
  return `${String(nextYear).padStart(4, "0")}-${pad(nextMonth)}-${pad(day ?? 1)}`;
}

function stepDays(repeat: CollectionRepeat): number | null {
  if (repeat.every === "day") return repeat.interval;
  if (repeat.every === "week") return repeat.interval * 7;
  return null;
}

function stepMonths(repeat: CollectionRepeat): number {
  return repeat.every === "year" ? repeat.interval * 12 : repeat.interval;
}

function occurrenceAt(start: string, repeat: CollectionRepeat, index: number): string | null {
  const days = stepDays(repeat);
  if (days !== null) return addDays(start, days * index);
  return monthStep(start, stepMonths(repeat) * index);
}

function firstIndexNear(start: string, repeat: CollectionRepeat, target: string): number {
  const days = stepDays(repeat);
  const distance = dayNumber(target) - dayNumber(start);
  if (distance <= 0) return 0;
  if (days !== null) return Math.max(0, Math.floor(distance / days));
  const [sy, sm] = start.split("-").map(Number);
  const [ty, tm] = target.split("-").map(Number);
  const months = ((ty ?? 0) - (sy ?? 0)) * 12 + ((tm ?? 0) - (sm ?? 0));
  return Math.max(0, Math.floor(months / stepMonths(repeat)) - 1);
}

export function nextOccurrence(start: string, repeat: CollectionRepeat | null, today: string): string | null {
  if (!repeat) return start;
  if (start >= today) return start;
  for (let index = firstIndexNear(start, repeat, today), guard = 0; guard < 400; index += 1, guard += 1) {
    const candidate = occurrenceAt(start, repeat, index);
    if (candidate !== null && candidate >= today) return candidate;
  }
  return null;
}

export function occurrencesBetween(
  start: string,
  repeat: CollectionRepeat | null,
  from: string,
  to: string,
  limit = 400,
): string[] {
  if (!repeat) return start >= from && start <= to ? [start] : [];
  const dates: string[] = [];
  if (start > to) return dates;
  for (let index = firstIndexNear(start, repeat, from), guard = 0; guard < limit * 3; index += 1, guard += 1) {
    const candidate = occurrenceAt(start, repeat, index);
    if (candidate === null) continue;
    if (candidate > to) break;
    if (candidate >= from) dates.push(candidate);
    if (dates.length >= limit) break;
  }
  return dates;
}

const REPEAT_WORDS: readonly (readonly [RegExp, CollectionRepeat])[] = [
  [/bi-?weekly|fortnight|every 2 weeks/iu, { every: "week", interval: 2 }],
  [/semi-?annual|half-?year|every 6 months/iu, { every: "month", interval: 6 }],
  [/quarter/iu, { every: "month", interval: 3 }],
  [/daily|every day|per day|\bday\b/iu, { every: "day", interval: 1 }],
  [/weekly|every week|per week|\bweek\b/iu, { every: "week", interval: 1 }],
  [/monthly|every month|per month|\bmonth\b/iu, { every: "month", interval: 1 }],
  [/yearly|annual|every year|per year|\byear\b/iu, { every: "year", interval: 1 }],
];

export function repeatFromLabel(label: CollectionCell | undefined): CollectionRepeat | null {
  if (typeof label !== "string") return null;
  for (const [pattern, repeat] of REPEAT_WORDS) if (pattern.test(label)) return repeat;
  return null;
}

export function resolveRepeat(
  meta: CollectionPropertyMeta,
  lookup: (column: string) => CollectionCell | undefined,
): CollectionRepeat | null {
  if (meta.repeatColumn) {
    const fromColumn = repeatFromLabel(lookup(meta.repeatColumn));
    if (fromColumn) return fromColumn;
  }
  return meta.repeat ?? null;
}

export function perMonthFactor(repeat: CollectionRepeat): number {
  switch (repeat.every) {
    case "day":
      return 365.25 / 12 / repeat.interval;
    case "week":
      return 52.1775 / 12 / repeat.interval;
    case "month":
      return 1 / repeat.interval;
    case "year":
      return 1 / (12 * repeat.interval);
  }
}

export interface RecurringCost {
  currency: string;
  perMonth: number;
  perYear: number;
}

export function recurringCosts(entries: Iterable<{ price: PriceValue; repeat: CollectionRepeat }>): RecurringCost[] {
  const totals = new Map<string, number>();
  for (const { price, repeat } of entries) {
    totals.set(price.currency, (totals.get(price.currency) ?? 0) + price.amount * perMonthFactor(repeat));
  }
  return [...totals].map(([currency, perMonth]) => ({ currency, perMonth, perYear: perMonth * 12 }));
}

export function summariesFor(type: CollectionPropertyType): CollectionSummary[] {
  const common: CollectionSummary[] = ["none", "count", "count_empty", "count_filled", "percent_filled"];
  if (type === "checkbox") return [...common, "checked", "unchecked", "percent_checked"];
  if (type === "number" || type === "price" || type === "formula")
    return [...common, "count_unique", "sum", "average", "median", "min", "max", "range"];
  if (type === "relation" || type === "tasks" || type === "events" || type === "notes") return common;
  return [...common, "count_unique"];
}

export function defaultSummary(type: CollectionPropertyType): CollectionSummary {
  return type === "price" ? "sum" : "none";
}

export function summarizeNumbers(kind: CollectionSummary, values: readonly number[]): number | null {
  if (values.length === 0) return kind === "sum" ? 0 : null;
  switch (kind) {
    case "sum":
      return values.reduce((total, value) => total + value, 0);
    case "average":
      return values.reduce((total, value) => total + value, 0) / values.length;
    case "median": {
      const sorted = [...values].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? (sorted[middle] ?? null)
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
    }
    case "min":
      return values.reduce((low, value) => Math.min(low, value), Number.POSITIVE_INFINITY);
    case "max":
      return values.reduce((high, value) => Math.max(high, value), Number.NEGATIVE_INFINITY);
    case "range": {
      let low = Number.POSITIVE_INFINITY;
      let high = Number.NEGATIVE_INFINITY;
      for (const value of values) {
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
      return high - low;
    }
    default:
      return null;
  }
}

const NUMERIC_SQL = /INT|REAL|FLOA|DOUB|NUM|DEC/iu;

export function inferCollectionMeta(name: string, sqlType: string): CollectionPropertyMeta {
  const lower = name.toLowerCase();
  const type = sqlType.toUpperCase();
  if (/BOOL/u.test(type) || /^(is|has)_/u.test(lower)) return { type: "checkbox" };
  if (
    /DATE|TIME/u.test(type) ||
    /(^|_)(date|due|deadline|renews?|renewal|birthday|expires?)($|_)|_(at|on)$/u.test(lower)
  )
    return { type: "date" };
  if (NUMERIC_SQL.test(type) && /price|cost|amount|fee|total|salary|revenue|spend|budget|usd|eur/u.test(lower))
    return { type: "price", currency: /eur/u.test(lower) ? "EUR" : "USD", summary: "sum" };
  if (NUMERIC_SQL.test(type)) return { type: "number" };
  if (/(^|_)(url|website|link|homepage|site)($|_)/u.test(lower)) return { type: "url" };
  if (/e-?mail/u.test(lower)) return { type: "email" };
  if (/phone|mobile|(^|_)tel($|_)/u.test(lower)) return { type: "phone" };
  return { type: "text" };
}

export function guessTitleColumn(
  columns: readonly { name: string; sqlType: string; primaryKey: boolean }[],
): string | null {
  const named = columns.find((column) => /^(name|title|label|subject|item|entry)$/iu.test(column.name));
  if (named) return named.name;
  const text = columns.find(
    (column) => !column.primaryKey && (column.sqlType === "" || /CHAR|TEXT|CLOB/iu.test(column.sqlType)),
  );
  return text?.name ?? columns[0]?.name ?? null;
}

export type FormulaError =
  | { kind: "empty" }
  | { kind: "unknown_property"; name: string }
  | { kind: "unknown_function"; name: string }
  | { kind: "missing_bracket" }
  | { kind: "syntax"; at: number };

type FormulaNode =
  | { kind: "number"; value: number }
  | { kind: "ref"; name: string }
  | { kind: "negate"; operand: FormulaNode }
  | { kind: "binary"; operator: "+" | "-" | "*" | "/"; left: FormulaNode; right: FormulaNode }
  | { kind: "call"; name: FormulaFunction; args: FormulaNode[] };

type FormulaToken =
  | { kind: "number"; value: number; at: number }
  | { kind: "ref"; name: string; at: number }
  | { kind: "ident"; name: string; at: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/"; at: number }
  | { kind: "open" | "close" | "comma"; at: number };

const FORMULA_FUNCTIONS = ["round", "abs", "min", "max", "sum"] as const;
type FormulaFunction = (typeof FORMULA_FUNCTIONS)[number];

export interface CompiledFormula {
  refs: string[];
  evaluate(lookup: (name: string) => number | null): number | null;
}

class FormulaFailure extends Error {
  constructor(readonly error: FormulaError) {
    super(error.kind);
  }
}

function tokenize(source: string): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source.charAt(index);
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (char === "{") {
      const end = source.indexOf("}", index + 1);
      if (end < 0) throw new FormulaFailure({ kind: "missing_bracket" });
      tokens.push({ kind: "ref", name: source.slice(index + 1, end).trim(), at: index });
      index = end + 1;
      continue;
    }
    if (char === "}") throw new FormulaFailure({ kind: "missing_bracket" });
    if (/[\d.]/u.test(char)) {
      const match = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/iu.exec(source.slice(index));
      const text = match?.[0] ?? "";
      const value = Number(text);
      if (text.length === 0 || !Number.isFinite(value)) throw new FormulaFailure({ kind: "syntax", at: index });
      tokens.push({ kind: "number", value, at: index });
      index += text.length;
      continue;
    }
    if (/[A-Za-z_]/u.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(source.slice(index));
      const name = match?.[0] ?? char;
      tokens.push({ kind: "ident", name: name.toLowerCase(), at: index });
      index += name.length;
      continue;
    }
    const operator =
      char === "+"
        ? "+"
        : char === "-" || char === "−"
          ? "-"
          : char === "*" || char === "×"
            ? "*"
            : char === "/" || char === "÷"
              ? "/"
              : null;
    if (operator) tokens.push({ kind: "op", value: operator, at: index });
    else if (char === "(") tokens.push({ kind: "open", at: index });
    else if (char === ")") tokens.push({ kind: "close", at: index });
    else if (char === ",") tokens.push({ kind: "comma", at: index });
    else throw new FormulaFailure({ kind: "syntax", at: index });
    index += 1;
  }
  return tokens;
}

function parseTokens(tokens: FormulaToken[], sourceLength: number): FormulaNode {
  let position = 0;
  const peek = () => tokens[position];
  const at = () => peek()?.at ?? sourceLength;

  const expression = (): FormulaNode => {
    let left = term();
    for (let token = peek(); token?.kind === "op" && (token.value === "+" || token.value === "-"); token = peek()) {
      position += 1;
      left = { kind: "binary", operator: token.value, left, right: term() };
    }
    return left;
  };
  const term = (): FormulaNode => {
    let left = unary();
    for (let token = peek(); token?.kind === "op" && (token.value === "*" || token.value === "/"); token = peek()) {
      position += 1;
      left = { kind: "binary", operator: token.value, left, right: unary() };
    }
    return left;
  };
  const unary = (): FormulaNode => {
    const token = peek();
    if (token?.kind === "op" && (token.value === "-" || token.value === "+")) {
      position += 1;
      const operand = unary();
      return token.value === "-" ? { kind: "negate", operand } : operand;
    }
    return primary();
  };
  const primary = (): FormulaNode => {
    const token = peek();
    if (!token) throw new FormulaFailure(position === 0 ? { kind: "empty" } : { kind: "syntax", at: at() });
    position += 1;
    if (token.kind === "number") return { kind: "number", value: token.value };
    if (token.kind === "ref") return { kind: "ref", name: token.name };
    if (token.kind === "open") {
      const inner = expression();
      if (peek()?.kind !== "close") throw new FormulaFailure({ kind: "missing_bracket" });
      position += 1;
      return inner;
    }
    if (token.kind === "ident") {
      const name = FORMULA_FUNCTIONS.find((candidate) => candidate === token.name);
      if (!name) throw new FormulaFailure({ kind: "unknown_function", name: token.name });
      if (peek()?.kind !== "open") throw new FormulaFailure({ kind: "syntax", at: at() });
      position += 1;
      const args: FormulaNode[] = [];
      if (peek()?.kind !== "close") {
        args.push(expression());
        while (peek()?.kind === "comma") {
          position += 1;
          args.push(expression());
        }
      }
      if (peek()?.kind !== "close") throw new FormulaFailure({ kind: "missing_bracket" });
      position += 1;
      if (args.length === 0 || ((name === "round" || name === "abs") && args.length > (name === "round" ? 2 : 1)))
        throw new FormulaFailure({ kind: "syntax", at: token.at });
      return { kind: "call", name, args };
    }
    throw new FormulaFailure({ kind: "syntax", at: token.at });
  };

  if (tokens.length === 0) throw new FormulaFailure({ kind: "empty" });
  const root = expression();
  const rest = peek();
  if (rest)
    throw new FormulaFailure(rest.kind === "close" ? { kind: "missing_bracket" } : { kind: "syntax", at: rest.at });
  return root;
}

function collectRefs(node: FormulaNode, into: Set<string>): void {
  switch (node.kind) {
    case "ref":
      into.add(node.name);
      return;
    case "negate":
      collectRefs(node.operand, into);
      return;
    case "binary":
      collectRefs(node.left, into);
      collectRefs(node.right, into);
      return;
    case "call":
      for (const arg of node.args) collectRefs(arg, into);
      return;
    default:
      return;
  }
}

class DivideByZero extends Error {}

function run(node: FormulaNode, lookup: (name: string) => number | null): number {
  switch (node.kind) {
    case "number":
      return node.value;
    case "ref":
      return lookup(node.name) ?? 0;
    case "negate":
      return -run(node.operand, lookup);
    case "binary": {
      const left = run(node.left, lookup);
      const right = run(node.right, lookup);
      if (node.operator === "+") return left + right;
      if (node.operator === "-") return left - right;
      if (node.operator === "*") return left * right;
      if (right === 0) throw new DivideByZero();
      return left / right;
    }
    case "call": {
      const args = node.args.map((arg) => run(arg, lookup));
      switch (node.name) {
        case "round":
          return roundTo(args[0] ?? 0, args[1] ?? 0);
        case "abs":
          return Math.abs(args[0] ?? 0);
        case "min":
          return Math.min(...args);
        case "max":
          return Math.max(...args);
        case "sum":
          return args.reduce((total, value) => total + value, 0);
      }
    }
  }
}

export function compileFormula(
  source: string,
  knownProperties: readonly string[],
): { ok: true; formula: CompiledFormula } | { ok: false; error: FormulaError } {
  try {
    const root = parseTokens(tokenize(source), source.length);
    const refs = new Set<string>();
    collectRefs(root, refs);
    const known = new Map(knownProperties.map((name) => [name.toLowerCase(), name]));
    const resolved = new Map<string, string>();
    for (const ref of refs) {
      const name = known.get(ref.toLowerCase());
      if (!name) return { ok: false, error: { kind: "unknown_property", name: ref } };
      resolved.set(ref, name);
    }
    return {
      ok: true,
      formula: {
        refs: [...resolved.values()],
        evaluate: (lookup) => {
          try {
            const value = run(root, (name) => lookup(resolved.get(name) ?? name));
            return Number.isFinite(value) ? value : null;
          } catch (error) {
            if (error instanceof DivideByZero) return null;
            throw error;
          }
        },
      },
    };
  } catch (error) {
    if (error instanceof FormulaFailure) return { ok: false, error: error.error };
    throw error;
  }
}

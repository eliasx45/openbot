/**
 * Fork (WP-MAGIC, Magic Lines ✦): the built-in calculator. No AI, no network: it answers only when the whole
 * line is a calculation (Woday's docs, "The built-in calculator (always on)"):
 *
 * - arithmetic and percentages: `25*18+120`, `250 + 15%`, `15% of 80`, `(3+4)^2`;
 * - units of one kind: `5 km in miles`, `2 cups in ml`, `70 F in C`, `2 h 30 min + 45 min`;
 * - money: `120 EUR in USD`, `$40 + €15 in usd` (the day's rates when the host has them, else built-in ones, then
 *   the answer is an estimate);
 * - dates and durations: `today + 10 days`, `friday + 3 weeks`, `2026-12-24 - today`.
 *
 * A line that ends with `=` asks for the result inline (the ghost the editor shows after the caret; Tab writes
 * it), and a line that already ends with `= <result>` is done. Shared by the editor and the agent tools.
 */

import { isDynamicRecord } from "./runtime-values";

export interface MagicCalcContext {
  /** Today, `YYYY-MM-DD` in the user's time zone. */
  today: string;
  /** Units of each currency per 1 USD (ECB rates rebased), and whether they are today's. */
  rates?: MagicRates | null | undefined;
  /** Locale for dates and numbers. */
  locale?: string | undefined;
}

export interface MagicRates {
  /** ISO date the rates are for. */
  date: string;
  /** Units of each currency per 1 USD, e.g. `{ EUR: 0.92, HUF: 362 }`. */
  perUsd: Record<string, number>;
}

export interface MagicCalcResult {
  /** `result`: show `= …` at the line end; `ghost`: the line ends with `=`, show the result after the caret. */
  kind: "result" | "ghost";
  /** What the answer shows, such as `5 800`, `3.11 mi`, `Thu, Dec 10`. */
  text: string;
  /** For the note's totals: a number in `unit` (time in minutes, money as the currency code). */
  value?: number | undefined;
  unit?: string | undefined;
  /** Money from built-in rates (no rates for today): shown with `~`. */
  estimate?: boolean | undefined;
}

/** `done`: the line already ends with its result (`12*450+4000= 9 400`). */
export type MagicCalcOutcome = MagicCalcResult | { kind: "done" } | { kind: "partial" } | null;

/** Built-in fallback rates (units per 1 USD), used offline or before the day's rates arrive. */
export const MAGIC_FALLBACK_RATES: MagicRates = {
  date: "2026-11-01",
  perUsd: {
    USD: 1,
    EUR: 0.92,
    GBP: 0.78,
    HUF: 362,
    JPY: 151,
    CHF: 0.88,
    CAD: 1.38,
    AUD: 1.53,
    CNY: 7.2,
    SEK: 10.6,
    NOK: 10.9,
    DKK: 6.86,
    PLN: 3.98,
    CZK: 23.3,
    INR: 84,
    BRL: 5.7,
    MXN: 20.1,
    TRY: 34.5,
    KRW: 1390,
    ZAR: 18,
    NZD: 1.68,
    SGD: 1.34,
    HKD: 7.78,
  },
};

interface Unit {
  dim: "length" | "mass" | "volume" | "time" | "temp" | "data" | "energy" | "area" | "speed" | "money";
  /** Base units per 1 of this unit (money: filled from the rates). */
  factor: number;
  /** How the answer writes it. */
  label: string;
  /** Calendar months and years move dates by the calendar. */
  calendar?: "month" | "year";
  code?: string;
}

const u = (dim: Unit["dim"], factor: number, label: string, extra: Partial<Unit> = {}): Unit => ({
  dim,
  factor,
  label,
  ...extra,
});

const UNIT_LIST: [string[], Unit][] = [
  [["mm", "millimeter", "millimeters", "millimetre", "millimetres"], u("length", 0.001, "mm")],
  [["cm", "centimeter", "centimeters", "centimetre", "centimetres"], u("length", 0.01, "cm")],
  [["m", "meter", "meters", "metre", "metres"], u("length", 1, "m")],
  [["km", "kilometer", "kilometers", "kilometre", "kilometres"], u("length", 1000, "km")],
  [["in", "inch", "inches", '"'], u("length", 0.0254, "in")],
  [["ft", "foot", "feet", "'"], u("length", 0.3048, "ft")],
  [["yd", "yard", "yards"], u("length", 0.9144, "yd")],
  [["mi", "mile", "miles"], u("length", 1609.344, "mi")],
  [["nmi", "nautical mile", "nautical miles"], u("length", 1852, "nmi")],
  [["mg", "milligram", "milligrams"], u("mass", 0.001, "mg")],
  [["g", "gram", "grams", "gr"], u("mass", 1, "g")],
  [["kg", "kilo", "kilos", "kilogram", "kilograms"], u("mass", 1000, "kg")],
  [["t", "tonne", "tonnes", "ton", "tons"], u("mass", 1_000_000, "t")],
  [["oz", "ounce", "ounces"], u("mass", 28.349523125, "oz")],
  [["lb", "lbs", "pound", "pounds"], u("mass", 453.59237, "lb")],
  [["st", "stone", "stones"], u("mass", 6350.29318, "st")],
  [["ml", "milliliter", "milliliters", "millilitre", "millilitres"], u("volume", 0.001, "ml")],
  [["cl", "centiliter", "centiliters"], u("volume", 0.01, "cl")],
  [["dl", "deciliter", "deciliters"], u("volume", 0.1, "dl")],
  [["l", "liter", "liters", "litre", "litres"], u("volume", 1, "l")],
  [["tsp", "teaspoon", "teaspoons"], u("volume", 0.00492892, "tsp")],
  [["tbsp", "tablespoon", "tablespoons"], u("volume", 0.0147868, "tbsp")],
  [["cup", "cups"], u("volume", 0.24, "cups")],
  [["floz", "fl oz", "fluid ounce", "fluid ounces"], u("volume", 0.0295735, "fl oz")],
  [["pt", "pint", "pints"], u("volume", 0.473176, "pt")],
  [["qt", "quart", "quarts"], u("volume", 0.946353, "qt")],
  [["gal", "gallon", "gallons"], u("volume", 3.78541, "gal")],
  [["s", "sec", "secs", "second", "seconds"], u("time", 1 / 60, "s")],
  [["min", "mins", "minute", "minutes"], u("time", 1, "min")],
  [["h", "hr", "hrs", "hour", "hours"], u("time", 60, "h")],
  [["d", "day", "days"], u("time", 1440, "days")],
  [["wk", "wks", "week", "weeks"], u("time", 10_080, "weeks")],
  [["month", "months"], u("time", 43_830, "months", { calendar: "month" })],
  [["yr", "yrs", "year", "years"], u("time", 525_960, "years", { calendar: "year" })],
  [["c", "°c", "celsius"], u("temp", 1, "°C")],
  [["f", "°f", "fahrenheit"], u("temp", 1, "°F")],
  [["k", "kelvin"], u("temp", 1, "K")],
  [["b", "byte", "bytes"], u("data", 1, "B")],
  [["kb", "kilobyte", "kilobytes"], u("data", 1e3, "KB")],
  [["mb", "megabyte", "megabytes"], u("data", 1e6, "MB")],
  [["gb", "gigabyte", "gigabytes"], u("data", 1e9, "GB")],
  [["tb", "terabyte", "terabytes"], u("data", 1e12, "TB")],
  [["kcal", "calorie", "calories", "cal"], u("energy", 1, "kcal")],
  [["kj", "kilojoule", "kilojoules"], u("energy", 1 / 4.184, "kJ")],
  [["m2", "m²", "sqm"], u("area", 1, "m²")],
  [["km2", "km²"], u("area", 1e6, "km²")],
  [["ft2", "ft²", "sqft"], u("area", 0.09290304, "ft²")],
  [["ha", "hectare", "hectares"], u("area", 10_000, "ha")],
  [["acre", "acres"], u("area", 4046.8564224, "acres")],
  [["kmh", "km/h", "kph"], u("speed", 1, "km/h")],
  [["mph"], u("speed", 1.609344, "mph")],
  [["m/s"], u("speed", 3.6, "m/s")],
  [["knot", "knots", "kn"], u("speed", 1.852, "kn")],
];

/** Currency words and symbols → ISO code. `Ft` (forint) is case-sensitive so `ft` stays feet. */
const CURRENCY_WORDS: Record<string, string> = {
  usd: "USD",
  dollar: "USD",
  dollars: "USD",
  $: "USD",
  eur: "EUR",
  euro: "EUR",
  euros: "EUR",
  "€": "EUR",
  gbp: "GBP",
  "£": "GBP",
  sterling: "GBP",
  huf: "HUF",
  forint: "HUF",
  forints: "HUF",
  jpy: "JPY",
  yen: "JPY",
  "¥": "JPY",
  chf: "CHF",
  franc: "CHF",
  francs: "CHF",
  cad: "CAD",
  aud: "AUD",
  cny: "CNY",
  yuan: "CNY",
  rmb: "CNY",
  sek: "SEK",
  nok: "NOK",
  dkk: "DKK",
  pln: "PLN",
  zloty: "PLN",
  czk: "CZK",
  inr: "INR",
  rupee: "INR",
  rupees: "INR",
  "₹": "INR",
  brl: "BRL",
  mxn: "MXN",
  try: "TRY",
  lira: "TRY",
  krw: "KRW",
  won: "KRW",
  "₩": "KRW",
  zar: "ZAR",
  nzd: "NZD",
  sgd: "SGD",
  hkd: "HKD",
};
const CASED_CURRENCY: Record<string, string> = { Ft: "HUF", Kč: "CZK", zł: "PLN", kr: "SEK" };

const UNITS = new Map<string, Unit>();
for (const [names, unit] of UNIT_LIST) for (const name of names) UNITS.set(name, unit);

/** Display label of an ISO currency in answers and totals (Woday: `-50 $`, `4 500 000 Ft`). */
export const MAGIC_CURRENCY_LABEL: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  HUF: "Ft",
  JPY: "¥",
  INR: "₹",
  KRW: "₩",
};

/** A unit the model or the user wrote, normalised for totals: money → ISO code, time → `min`, energy → `kcal`. */
export function magicNormalizeUnit(raw: string | null | undefined): { unit: string; factor: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const cased = CASED_CURRENCY[trimmed];
  if (cased) return { unit: cased, factor: 1 };
  const lower = trimmed.toLowerCase();
  const money =
    CURRENCY_WORDS[lower] ??
    (/^[a-z]{3}$/u.test(lower) && MAGIC_FALLBACK_RATES.perUsd[lower.toUpperCase()] ? lower.toUpperCase() : null);
  if (money) return { unit: money, factor: 1 };
  const unit = UNITS.get(lower);
  if (unit?.dim === "time") return { unit: "min", factor: unit.factor };
  if (unit?.dim === "energy") return { unit: "kcal", factor: unit.factor };
  if (unit) return { unit: unit.label, factor: 1 };
  return { unit: trimmed.length > 12 ? trimmed.slice(0, 12) : trimmed, factor: 1 };
}

// ---------- numbers ----------

const GROUP = " ";

/** `1045` → `1 045` (Woday groups with a space), at most 2 decimals (more for tiny numbers). */
export function formatMagicNumber(value: number): string {
  if (!Number.isFinite(value)) return "∞";
  const abs = Math.abs(value);
  if (abs >= 1e15) return `${value < 0 ? "-" : ""}${abs.toExponential(3)}`;
  const digits = abs !== 0 && abs < 0.01 ? 4 : abs < 10_000 ? 2 : 0;
  let fixed = abs.toFixed(digits);
  if (digits > 0) fixed = fixed.replace(/\.?0+$/u, "");
  const [whole = "0", fraction] = fixed.split(".");
  const grouped = whole.length > 3 ? whole.replace(/\B(?=(\d{3})+(?!\d))/gu, GROUP) : whole;
  const sign = value < 0 && Number(fixed) !== 0 ? "-" : "";
  return `${sign}${grouped}${fraction ? `.${fraction}` : ""}`;
}

/** Minutes as Woday writes durations: `45 min`, `2 h`, `2 h 15 min`. */
export function formatMagicDuration(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  const abs = Math.abs(minutes);
  if (abs < 60) return `${sign}${formatMagicNumber(abs)} min`;
  const hours = Math.floor(abs / 60);
  const rest = Math.round(abs - hours * 60);
  return rest === 0 || rest === 60
    ? `${sign}${formatMagicNumber(rest === 60 ? hours + 1 : hours)} h`
    : `${sign}${formatMagicNumber(hours)} h ${rest} min`;
}

/**
 * A value with its (normalised) unit as an answer shows it: `~280 kcal`, `-50 $`, `120 min`. A total shows
 * time as hours and minutes (`2 h 45 min`).
 */
export function formatMagicValue(value: number, unit: string | undefined, estimate = false, total = false): string {
  const tilde = estimate ? "~" : "";
  if (!unit) return `${tilde}${formatMagicNumber(value)}`;
  if (unit === "min") return `${tilde}${total ? formatMagicDuration(value) : `${formatMagicNumber(value)} min`}`;
  const label = MAGIC_CURRENCY_LABEL[unit] ?? unit;
  return `${tilde}${formatMagicNumber(value)} ${label}`;
}

// ---------- dates ----------

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

function dateOf(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

function addCalendar(day: number, months: number): number {
  const date = new Date(day * 86_400_000);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), last));
  return Math.round(target.getTime() / 86_400_000);
}

export function formatMagicDate(date: string, today: string, locale = "en-US"): string {
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

// ---------- tokens ----------

type Token = { t: "num"; v: number } | { t: "word"; v: string; raw: string } | { t: "op"; v: string };

const OPERATORS = new Set(["+", "-", "*", "/", "^", "%", "(", ")", "="]);

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let index = 0;
  const text = input.replace(/[×✕]/gu, "*").replace(/÷/gu, "/").replace(/[−–]/gu, "-");
  while (index < text.length) {
    const rest = text.slice(index);
    const space = /^\s+/u.exec(rest);
    if (space) {
      index += space[0].length;
      continue;
    }
    const iso = /^\d{4}-\d{2}-\d{2}(?![\d])/u.exec(rest);
    if (iso) {
      tokens.push({ t: "word", v: iso[0], raw: iso[0] });
      index += iso[0].length;
      continue;
    }
    // 1,234.5 · 1 234 (no-break group) · .5 · 1.5e3
    const number = /^(?:\d{1,3}(?:[,   ]\d{3})+|\d+)?(?:\.\d+)?(?:e[+-]?\d+)?/iu.exec(rest);
    if (number && number[0] !== "" && /\d/u.test(number[0]) && !/^e/iu.test(number[0])) {
      const value = Number(number[0].replace(/[,   ]/gu, ""));
      if (!Number.isFinite(value)) return null;
      // A k/m suffix: 12k, 1.5m (not when a unit word follows: "5 m" is metres, "5m" too, so only k)
      const suffix = /^k(?![a-zA-Z])/u.exec(text.slice(index + number[0].length));
      tokens.push({ t: "num", v: suffix ? value * 1000 : value });
      index += number[0].length + (suffix ? 1 : 0);
      continue;
    }
    const char = rest[0] ?? "";
    if (OPERATORS.has(char)) {
      tokens.push({ t: "op", v: char });
      index += 1;
      continue;
    }
    const symbol = /^[$€£¥₹₩"']/u.exec(rest);
    if (symbol) {
      tokens.push({ t: "word", v: symbol[0], raw: symbol[0] });
      index += 1;
      continue;
    }
    const word = /^°?[\p{L}][\p{L}\d²/]*\.?/u.exec(rest);
    if (word) {
      const raw = word[0].replace(/\.$/u, "");
      tokens.push({ t: "word", v: raw.toLowerCase(), raw });
      index += word[0].length;
      continue;
    }
    return null;
  }
  return tokens;
}

// ---------- values ----------

type Value =
  | { k: "num"; v: number; unit?: Unit | undefined; pct?: boolean; money?: string | undefined }
  | { k: "date"; day: number };

class CalcError extends Error {}

function fail(): never {
  throw new CalcError("not a calculation");
}

interface Parser {
  tokens: Token[];
  at: number;
  ctx: MagicCalcContext;
  /** Something calculator-like happened (an operator, a unit conversion, a date). */
  operated: boolean;
  usedFallbackRates: boolean;
}

function peek(p: Parser, offset = 0): Token | undefined {
  return p.tokens[p.at + offset];
}

function isOp(token: Token | undefined, op: string): boolean {
  return token?.t === "op" && token.v === op;
}

function isWord(token: Token | undefined, ...words: string[]): boolean {
  return token?.t === "word" && words.includes(token.v);
}

function rates(p: Parser): Record<string, number> {
  const today = p.ctx.rates;
  if (today && Object.keys(today.perUsd).length > 0) {
    if (today.date !== p.ctx.today) p.usedFallbackRates = true;
    return today.perUsd;
  }
  p.usedFallbackRates = true;
  return MAGIC_FALLBACK_RATES.perUsd;
}

function currencyOf(token: Token | undefined): string | null {
  if (token?.t !== "word") return null;
  return CASED_CURRENCY[token.raw] ?? CURRENCY_WORDS[token.v] ?? null;
}

/** A unit word (one or two words: "fl oz", "nautical miles"). Returns the unit and how many tokens it took. */
function unitAt(p: Parser, offset = 0): { unit: Unit; size: number } | null {
  const first = peek(p, offset);
  if (first?.t !== "word") return null;
  const second = peek(p, offset + 1);
  if (second?.t === "word") {
    const pair = UNITS.get(`${first.v} ${second.v}`);
    if (pair) return { unit: pair, size: 2 };
  }
  // A lone "in", "t", "c", "f", "k", "s", "d" right after a number only when nothing else reads better.
  const unit = UNITS.get(first.v);
  if (!unit) return null;
  return { unit, size: 1 };
}

function dateWord(p: Parser): number | null {
  const token = peek(p);
  if (token?.t !== "word") return null;
  const today = dayNumber(p.ctx.today);
  const relative: Record<string, number> = { today: 0, now: 0, tomorrow: 1, yesterday: -1 };
  const shift = relative[token.v];
  if (shift !== undefined) {
    p.at++;
    return today + shift;
  }
  if (/^\d{4}-\d{2}-\d{2}$/u.test(token.v)) {
    const parsed = Date.parse(`${token.v}T00:00:00Z`);
    if (Number.isNaN(parsed)) return null;
    p.at++;
    return Math.round(parsed / 86_400_000);
  }
  const weekday = WEEKDAYS.findIndex((day) => day === token.v || day.slice(0, 3) === token.v);
  if (weekday >= 0 && token.v.length >= 3) {
    p.at++;
    const current = new Date(today * 86_400_000).getUTCDay();
    const ahead = (weekday - current + 7) % 7 || 7;
    return today + ahead;
  }
  const month = MONTHS.findIndex((name) => token.v.startsWith(name) && token.v.length >= 3);
  const next = peek(p, 1);
  if (month >= 0 && next?.t === "num" && Number.isInteger(next.v) && next.v >= 1 && next.v <= 31) {
    p.at += 2;
    return monthDay(p.ctx.today, month, next.v);
  }
  return null;
}

function monthDay(today: string, month: number, day: number): number {
  const year = Number(today.slice(0, 4));
  const candidate = Math.round(Date.UTC(year, month, day) / 86_400_000);
  return candidate < dayNumber(today) - 180 ? Math.round(Date.UTC(year + 1, month, day) / 86_400_000) : candidate;
}

function primary(p: Parser): Value {
  const token = peek(p);
  if (!token) fail();
  if (isOp(token, "(")) {
    p.at++;
    const inner = expression(p);
    if (!isOp(peek(p), ")")) fail();
    p.at++;
    return withUnit(p, inner);
  }
  const date = dateWord(p);
  if (date !== null) return { k: "date", day: date };
  // $40, €15
  const prefix = currencyOf(token);
  if (prefix && token.t === "word" && /^[$€£¥₹₩]$/u.test(token.raw) && peek(p, 1)?.t === "num") {
    p.at++;
    const amount = peek(p);
    p.at++;
    return { k: "num", v: amount?.t === "num" ? amount.v : 0, money: prefix };
  }
  if (token.t === "num") {
    p.at++;
    // "24 dec"
    const word = peek(p);
    if (word?.t === "word" && Number.isInteger(token.v) && token.v >= 1 && token.v <= 31) {
      const month = MONTHS.findIndex((name) => word.v.startsWith(name) && word.v.length >= 3);
      if (month >= 0 && !UNITS.has(word.v)) {
        p.at++;
        return { k: "date", day: monthDay(p.ctx.today, month, token.v) };
      }
    }
    return withUnit(p, { k: "num", v: token.v });
  }
  fail();
}

/** A number followed by a unit or currency word; `2 h 30 min` sums its parts. */
function withUnit(p: Parser, value: Value): Value {
  if (value.k !== "num" || value.unit || value.money) return value;
  const money = currencyOf(peek(p));
  if (money) {
    p.at++;
    return { ...value, money };
  }
  const found = unitAt(p);
  if (!found) return value;
  // "in" after a number is a conversion when a unit follows it ("5 km in miles" handled by the caller).
  if (found.unit.label === "in" && (unitAt(p, 1) || currencyOf(peek(p, 1)))) return value;
  p.at += found.size;
  let total = value.v * found.unit.factor;
  let last = found.unit;
  // 2 h 30 min, 5 ft 11 in
  while (peek(p)?.t === "num") {
    const save = p.at;
    const amount = peek(p);
    p.at++;
    const part = unitAt(p);
    if (amount?.t !== "num" || !part || part.unit.dim !== found.unit.dim || part.unit.dim === "temp") {
      p.at = save;
      break;
    }
    p.at += part.size;
    total += amount.v * part.unit.factor;
    last = part.unit;
  }
  const unit = last.factor < found.unit.factor && found.unit.dim === "time" ? last : found.unit;
  return { k: "num", v: total / unit.factor, unit };
}

function postfix(p: Parser): Value {
  let value = primary(p);
  if (isOp(peek(p), "%")) {
    p.at++;
    if (value.k !== "num") fail();
    value = { ...value, pct: true };
    p.operated = true;
    if (isWord(peek(p), "of", "off")) {
      const off = isWord(peek(p), "off");
      p.at++;
      const base = unary(p);
      if (base.k !== "num") fail();
      const share = (base.v * value.v) / 100;
      return { ...base, v: off ? base.v - share : share, pct: false };
    }
  }
  return value;
}

function unary(p: Parser): Value {
  if (isOp(peek(p), "-")) {
    p.at++;
    const value = unary(p);
    if (value.k !== "num") fail();
    return { ...value, v: -value.v };
  }
  if (isOp(peek(p), "+")) {
    p.at++;
    return unary(p);
  }
  return postfix(p);
}

function power(p: Parser): Value {
  const base = unary(p);
  if (isOp(peek(p), "^")) {
    p.at++;
    p.operated = true;
    const exponent = power(p);
    if (base.k !== "num" || exponent.k !== "num" || base.unit || exponent.unit || base.money) fail();
    return { k: "num", v: base.v ** exponent.v };
  }
  return base;
}

function toBase(value: Value & { k: "num" }, p: Parser): number {
  if (value.money) return value.v / (rates(p)[value.money] ?? fail());
  return value.unit ? value.v * value.unit.factor : value.v;
}

function sameKind(a: Value & { k: "num" }, b: Value & { k: "num" }): boolean {
  if (a.money || b.money) return Boolean(a.money && b.money);
  if (a.unit || b.unit) return Boolean(a.unit && b.unit && a.unit.dim === b.unit.dim && a.unit.dim !== "temp");
  return true;
}

function term(p: Parser): Value {
  let left = power(p);
  for (;;) {
    const token = peek(p);
    if (!isOp(token, "*") && !isOp(token, "/")) return left;
    p.at++;
    p.operated = true;
    const right = power(p);
    if (left.k !== "num" || right.k !== "num") fail();
    const r = right.pct ? right.v / 100 : right.v;
    if (token?.t === "op" && token.v === "*") {
      if ((left.unit || left.money) && (right.unit || right.money)) fail();
      left = { k: "num", v: left.v * r, unit: left.unit ?? right.unit, money: left.money ?? right.money };
    } else {
      if (r === 0) fail();
      if ((left.unit || left.money) && (right.unit || right.money)) {
        if (!sameKind(left, right)) fail();
        left = { k: "num", v: toBase(left, p) / toBase(right, p) };
      } else if (right.unit || right.money) fail();
      else left = { k: "num", v: left.v / r, unit: left.unit, money: left.money };
    }
  }
}

function addDays(date: number, value: Value & { k: "num" }, sign: number): number {
  if (value.unit?.dim !== "time") fail();
  if (value.unit.calendar === "month") return addCalendar(date, sign * Math.round(value.v));
  if (value.unit.calendar === "year") return addCalendar(date, sign * 12 * Math.round(value.v));
  return date + Math.round((sign * value.v * value.unit.factor) / 1440);
}

function expression(p: Parser): Value {
  let left = term(p);
  for (;;) {
    const token = peek(p);
    if (!isOp(token, "+") && !isOp(token, "-")) return left;
    p.at++;
    p.operated = true;
    const sign = token?.t === "op" && token.v === "-" ? -1 : 1;
    const right = term(p);
    if (left.k === "date") {
      if (right.k === "date") {
        if (sign > 0) fail();
        left = { k: "num", v: left.day - right.day, unit: UNITS.get("days") };
      } else left = { k: "date", day: addDays(left.day, right, sign) };
      continue;
    }
    if (right.k === "date") {
      if (sign < 0) fail();
      left = { k: "date", day: addDays(right.day, left, 1) };
      continue;
    }
    if (right.pct && !left.pct) {
      left = { ...left, v: left.v * (1 + (sign * right.v) / 100) };
      continue;
    }
    if (left.money && right.money && left.money !== right.money) {
      const perUsd = rates(p);
      const leftRate = perUsd[left.money] ?? fail();
      const rightRate = perUsd[right.money] ?? fail();
      left = { k: "num", v: left.v + (sign * right.v * leftRate) / rightRate, money: left.money };
      continue;
    }
    if ((left.unit || left.money) && (right.unit || right.money)) {
      if (!sameKind(left, right)) fail();
      const unit = left.unit;
      if (unit && right.unit) {
        const smaller = right.unit.factor < unit.factor && unit.dim === "time" ? right.unit : unit;
        const total = left.v * unit.factor + sign * right.v * right.unit.factor;
        left = { k: "num", v: total / smaller.factor, unit: smaller };
      } else left = { ...left, v: left.v + sign * right.v };
      continue;
    }
    left = {
      k: "num",
      v: left.v + sign * right.v,
      unit: left.unit ?? right.unit,
      money: left.money ?? right.money,
    };
  }
}

function convertTemp(value: number, from: string, to: string): number {
  const celsius = from === "°F" ? ((value - 32) * 5) / 9 : from === "K" ? value - 273.15 : value;
  return to === "°F" ? (celsius * 9) / 5 + 32 : to === "K" ? celsius + 273.15 : celsius;
}

interface Computed {
  text: string;
  value?: number;
  unit?: string;
  estimate?: boolean;
}

function present(value: Value, p: Parser, converted: boolean): Computed {
  if (value.k === "date") {
    const date = dateOf(value.day);
    return { text: formatMagicDate(date, p.ctx.today, p.ctx.locale) };
  }
  if (value.money)
    return {
      text: `${formatMagicNumber(value.v)} ${value.money}`,
      value: value.v,
      unit: value.money,
      ...(p.usedFallbackRates ? { estimate: true } : {}),
    };
  if (value.unit) {
    if (value.unit.dim === "time") {
      const minutes = value.v * value.unit.factor;
      if (!converted && !value.unit.calendar && value.unit.label !== "days" && value.unit.label !== "weeks")
        return { text: formatMagicDuration(minutes), value: minutes, unit: "min" };
      const label = value.unit.label === "days" && Math.abs(value.v) === 1 ? "day" : value.unit.label;
      const text = `${formatMagicNumber(value.v)} ${label}`;
      // Days between dates and calendar spans are not time spent: they stay out of the minutes total.
      return ["s", "min", "h"].includes(value.unit.label) ? { text, value: minutes, unit: "min" } : { text };
    }
    if (value.unit.dim === "energy")
      return {
        text: `${formatMagicNumber(value.v)} ${value.unit.label}`,
        value: value.v * value.unit.factor,
        unit: "kcal",
      };
    return { text: `${formatMagicNumber(value.v)} ${value.unit.label}`, value: value.v, unit: value.unit.label };
  }
  return { text: formatMagicNumber(value.v), value: value.v };
}

function convert(value: Value, p: Parser): Value {
  if (value.k !== "num") fail();
  const money = currencyOf(peek(p));
  if (money) {
    p.at++;
    if (!value.money) fail();
    const perUsd = rates(p);
    const from = perUsd[value.money] ?? fail();
    const to = perUsd[money] ?? fail();
    return { k: "num", v: (value.v / from) * to, money };
  }
  const target = unitAt(p);
  if (!target || !value.unit || target.unit.dim !== value.unit.dim) fail();
  p.at += target.size;
  if (target.unit.dim === "temp")
    return { k: "num", v: convertTemp(value.v, value.unit.label, target.unit.label), unit: target.unit };
  return { k: "num", v: (value.v * value.unit.factor) / target.unit.factor, unit: target.unit };
}

function evaluate(text: string, ctx: MagicCalcContext): { result: Computed; ghost: boolean } | "partial" | null {
  const tokens = tokenize(text);
  if (!tokens || tokens.length === 0) return null;
  let ghost = false;
  if (isOp(tokens.at(-1), "=")) {
    ghost = true;
    tokens.pop();
  }
  if (tokens.some((token) => isOp(token, "="))) return null;
  const p: Parser = { tokens, at: 0, ctx, operated: false, usedFallbackRates: false };
  let value: Value;
  let converted = false;
  try {
    value = expression(p);
    if (isWord(peek(p), "in", "to", "as", "into") && p.at < tokens.length - 1) {
      p.at++;
      value = convert(value, p);
      p.operated = true;
      converted = true;
    }
  } catch (error) {
    if (!(error instanceof CalcError)) throw error;
    return looksPartial(tokens) ? "partial" : null;
  }
  if (p.at !== tokens.length) return looksPartial(tokens) ? "partial" : null;
  if (!p.operated && !ghost) return null;
  if (!p.operated && value.k === "num" && !value.unit && !value.money) return null;
  return { result: present(value, p, converted), ghost };
}

/** Numbers and operators only, unfinished (`12*`, `(3+`): the old answer stays, struck through. */
function looksPartial(tokens: Token[]): boolean {
  return tokens.length > 0 && tokens.every((token) => token.t !== "word") && tokens.some((token) => token.t === "op");
}

/** Every grouping separator a result can carry (the editor writes results with a no-break space). */
function plainNumber(text: string): string {
  return text.replace(/[   ]/gu, " ");
}

/**
 * What the calculator says about a line. `null`: not a calculation (the AI may answer it). Pure and fast: the
 * editor calls it for the line being typed, on every keystroke.
 */
export function magicCalculate(line: string, ctx: MagicCalcContext): MagicCalcOutcome {
  const text = line.trim();
  if (text.length === 0 || text.length > 200 || (!/[\d]/u.test(text) && !/\b(today|tomorrow|yesterday)\b/iu.test(text)))
    return null;
  // Already done: "12*450+4000= 9 400", "590 usd in euro = 538 EUR".
  const done = /^(.*?)=\s*(\S.*)$/u.exec(text);
  if (done?.[1] && done[2]) {
    const before = evaluate(done[1], ctx);
    if (before && before !== "partial") {
      const expected = plainNumber(before.result.text).replace(/\s+/gu, "");
      const written = plainNumber(done[2]).replace(/\s+/gu, "").replace(/^~/u, "");
      if (written === expected || Number(written.replace(/,/gu, "")) === before.result.value) return { kind: "done" };
      if (/^-?[\d.,\s]+[\p{L}$€£¥°]*$/u.test(plainNumber(done[2]))) return { kind: "done" };
    }
  }
  const outcome = evaluate(text, ctx);
  if (outcome === null) return null;
  if (outcome === "partial") return { kind: "partial" };
  return {
    kind: outcome.ghost ? "ghost" : "result",
    text: outcome.result.text,
    ...(outcome.result.value !== undefined ? { value: outcome.result.value } : {}),
    ...(outcome.result.unit ? { unit: outcome.result.unit } : {}),
    ...(outcome.result.estimate ? { estimate: true } : {}),
  };
}

/** The text Tab writes for a ghost result after `=` (`25*18+120 =` → ` 570`). */
export function magicGhostInsert(line: string, result: MagicCalcResult): string {
  return `${line.endsWith(" ") ? "" : " "}${result.text}`;
}

/** Validates ECB-style rates from IPC or the database. */
export function isMagicRates(value: unknown): value is MagicRates {
  if (!isDynamicRecord(value)) return false;
  if (typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value.date)) return false;
  const perUsd = value.perUsd;
  if (!isDynamicRecord(perUsd)) return false;
  return Object.entries(perUsd).every(
    ([code, rate]) => /^[A-Z]{3}$/u.test(code) && typeof rate === "number" && Number.isFinite(rate) && rate > 0,
  );
}

export { dateOf as magicDateOf, dayNumber as magicDayNumber };

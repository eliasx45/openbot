/**
 * Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): answers at the end of a note's lines.
 *
 * - The calculator (`planner-magic-calc.ts`) answers calculations with no AI.
 * - AI answers come from a bot the user picks (or the best fit), one structured call per pause for the changed
 *   lines only, cached per line hash. What a line may get depends on the note's instructions (a preset, editable)
 *   and its Activity level: Quiet makes no AI calls at all.
 * - Label lines (`Expenses:`) and headings start sections; the APP adds the values up, never the AI.
 *
 * Shared by the editor, the backend engine and the agent tools (`plan_line_answers`).
 */
import { formatMagicValue, magicNormalizeUnit } from "./planner-magic-calc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const MAGIC_LEVELS = ["quiet", "normal", "active"] as const;
export type MagicLevel = (typeof MAGIC_LEVELS)[number];

export const MAGIC_PRESET_IDS = [
  "helper",
  "calories",
  "budget",
  "workout",
  "protein",
  "prices",
  "time-log",
  "estimates",
  "language",
  "travel",
  "meeting",
  "facts",
  "reading",
] as const;
export type MagicPresetId = (typeof MAGIC_PRESET_IDS)[number];

export const MAGIC_LIMITS = {
  prompt: 4_000,
  lineText: 500,
  hint: 300,
  /** Lines in one AI call. */
  linesPerCall: 40,
  /** Default AI calls per note per day (Settings). */
  callsPerNoteDay: 150,
  answerText: 160,
} as const;

export interface MagicPreset {
  id: MagicPresetId;
  name: string;
  /** One line for the preset chips. */
  description: string;
  /** The instructions the note starts with (the user edits them). */
  prompt: string;
}

/** Woday's 13 presets (docs "Magic Lines ✦", Setting it up). The prompts are files the user can edit. */
export const MAGIC_BUILTIN_PRESETS: readonly MagicPreset[] = [
  {
    id: "helper",
    name: "Helper",
    description: "Fixes mistakes, estimates amounts, flags to-dos and meetings",
    prompt:
      "Fix clear spelling and factual mistakes. Estimate amounts when a line has one (calories of food, prices, minutes). Add one short useful fact or warning only when it really helps. Flag clear to-dos as tasks and meetings with a time as events. Otherwise stay silent.",
  },
  {
    id: "calories",
    name: "Calories",
    description: "Calories for each food line, with a daily goal",
    prompt:
      "Calorie log, daily goal 2000 kcal. Estimate the calories (kcal) of each food or drink line. Labels such as Breakfast: are meals and get no answer.",
  },
  {
    id: "budget",
    name: "Budget",
    description: "Expenses minus, income plus, with a monthly budget",
    prompt:
      "Budget, monthly budget 2000 USD. Each line with an amount is money in its own currency: expenses are minus, income is plus. Labels such as Expenses: and Income: say which.",
  },
  {
    id: "workout",
    name: "Workout",
    description: "Calories burned per exercise",
    prompt: "Workout log. Estimate the calories (kcal) each exercise line burns, for an adult of about 75 kg.",
  },
  {
    id: "protein",
    name: "Protein",
    description: "Grams of protein per food line",
    prompt: "Protein log, daily goal 120 g. Estimate the grams of protein (g) in each food or drink line.",
  },
  {
    id: "prices",
    name: "Prices",
    description: "A typical price for each shopping item",
    prompt: "Shopping list. Estimate a typical price for each item, in the currency the note uses (USD if none).",
  },
  {
    id: "time-log",
    name: "Time log",
    description: "How many minutes each activity takes",
    prompt: "Time log. Give how many minutes (min) each activity line took or takes.",
  },
  {
    id: "estimates",
    name: "Estimates",
    description: "Effort in hours for each planning line",
    prompt: "Planning. Estimate the effort in hours (h) for each piece of work.",
  },
  {
    id: "language",
    name: "Language",
    description: "Translates words and phrases and corrects mistakes",
    prompt:
      "Language notes. Translate each word or phrase into English (or from English into the language the note is learning) and correct mistakes as fixes.",
  },
  {
    id: "travel",
    name: "Travel",
    description: "Practical info: opening hours, tips, prices",
    prompt: "Travel plan. For each place or plan give one short practical note: opening hours, a tip or a price.",
  },
  {
    id: "meeting",
    name: "Meeting",
    description: "Flags action items and suggests next steps",
    prompt:
      "Meeting notes. Flag action items as tasks (with the day when one is said) and suggest a next step when useful.",
  },
  {
    id: "facts",
    name: "Facts",
    description: "One short, useful fact or correction per line",
    prompt: "Give one short, useful fact per line, or a fix when the line states something wrong.",
  },
  {
    id: "reading",
    name: "Reading",
    description: "Author and a one-line summary for each book or article",
    prompt: "Reading list. For each book or article give the author and a one-line summary.",
  },
];

export function magicBuiltinPreset(id: string): MagicPreset | null {
  return MAGIC_BUILTIN_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** A note's Magic Lines setup (stored on the note, so it is undoable and an agent's change asks the user). */
export interface PlannerNoteMagic {
  enabled: boolean;
  /** The preset the instructions came from (`custom` once there is none). */
  preset: MagicPresetId | "custom";
  /** "What should the bot do with every line?" */
  prompt: string;
  level: MagicLevel;
  /** The bot that answers; unset = the best fit for the instructions (the auto-assign matcher). */
  botId?: string | undefined;
}

export function isPlannerNoteMagic(value: unknown): value is PlannerNoteMagic {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.enabled) &&
    (isOneOf(MAGIC_PRESET_IDS, value.preset) || value.preset === "custom") &&
    isString(value.prompt) &&
    value.prompt.length <= MAGIC_LIMITS.prompt &&
    isOneOf(MAGIC_LEVELS, value.level) &&
    (value.botId === undefined || (isString(value.botId) && value.botId.length > 0 && value.botId.length <= 128))
  );
}

export function defaultNoteMagic(preset: MagicPresetId = "helper", prompt?: string): PlannerNoteMagic {
  return {
    enabled: true,
    preset,
    prompt: prompt ?? magicBuiltinPreset(preset)?.prompt ?? "",
    level: "normal",
  };
}

/** Settings › General › Planner › Magic Lines. */
export interface MagicLinesSettings {
  /** Woday's "Magic Lines everywhere": the Helper runs in every note without its own setup. */
  everywhere: boolean;
  /** The bot for notes that do not pick one; unset = the best fit. */
  defaultBotId?: string | undefined;
  /** Cost guard: AI calls per note per day. */
  callsPerNoteDay: number;
}

export const DEFAULT_MAGIC_LINES_SETTINGS: MagicLinesSettings = {
  everywhere: false,
  callsPerNoteDay: MAGIC_LIMITS.callsPerNoteDay,
};

export function isMagicLinesSettings(value: unknown): value is MagicLinesSettings {
  return (
    isDynamicRecord(value) &&
    isBoolean(value.everywhere) &&
    isNumber(value.callsPerNoteDay) &&
    Number.isInteger(value.callsPerNoteDay) &&
    value.callsPerNoteDay >= 0 &&
    value.callsPerNoteDay <= 5_000 &&
    (value.defaultBotId === undefined || (isString(value.defaultBotId) && value.defaultBotId.length <= 128))
  );
}

/** The setup that applies to a note: its own, or the Helper when Magic Lines runs everywhere. */
export function effectiveNoteMagic(
  own: PlannerNoteMagic | undefined,
  settings: MagicLinesSettings,
): PlannerNoteMagic | null {
  if (own) return own.enabled ? own : null;
  return settings.everywhere ? defaultNoteMagic("helper") : null;
}

// ---------- answers ----------

export const MAGIC_ANSWER_KINDS = ["value", "suggestion", "note", "fix", "task", "event", "question"] as const;
export type MagicAnswerKind = (typeof MAGIC_ANSWER_KINDS)[number];

export interface MagicAnswer {
  kind: MagicAnswerKind;
  /** What the gutter shows: `~280 kcal`, `-50 $`, a short note, `?`. Chips build theirs from `due`. */
  text: string;
  /** For totals: the value in `unit` (money as an ISO code, time in minutes). */
  value?: number | undefined;
  unit?: string | undefined;
  /** `~`: an AI estimate. */
  estimate?: boolean | undefined;
  /** `calc` (the calculator), `ai` (the bot), `user` (typed by the user: a red dot, never recalculated). */
  source: "calc" | "ai" | "user";
  /** A fix: the corrected line and why. */
  fix?: { line: string; why: string } | undefined;
  /** A task or event chip. */
  title?: string | undefined;
  due?: { date: string; time?: string | undefined } | undefined;
  minutes?: number | undefined;
  /** A short breakdown the answer editor shows. */
  breakdown?: string | undefined;
  /** The bot that answered. */
  botId?: string | undefined;
  /** Set by an agent's tool call: shown as a suggestion until the user takes it. */
  suggestedBy?: string | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

export function isMagicAnswer(value: unknown): value is MagicAnswer {
  if (!isDynamicRecord(value)) return false;
  const { fix, due } = value;
  return (
    isOneOf(MAGIC_ANSWER_KINDS, value.kind) &&
    isString(value.text) &&
    value.text.length <= MAGIC_LIMITS.answerText * 4 &&
    isOneOf(["calc", "ai", "user"], value.source) &&
    (value.value === undefined || (isNumber(value.value) && Number.isFinite(value.value))) &&
    (value.unit === undefined || (isString(value.unit) && value.unit.length <= 16)) &&
    (value.estimate === undefined || isBoolean(value.estimate)) &&
    (fix === undefined || (isDynamicRecord(fix) && isString(fix.line) && isString(fix.why))) &&
    (due === undefined ||
      (isDynamicRecord(due) &&
        isString(due.date) &&
        DATE.test(due.date) &&
        (due.time === undefined || (isString(due.time) && TIME.test(due.time))))) &&
    (value.title === undefined || isString(value.title)) &&
    (value.minutes === undefined || isNumber(value.minutes)) &&
    (value.breakdown === undefined || isString(value.breakdown)) &&
    (value.botId === undefined || isString(value.botId)) &&
    (value.suggestedBy === undefined || isString(value.suggestedBy))
  );
}

/** Whether an answer adds to the note's totals (Woday: "Only confirmed values are added up"). */
export function magicCounts(answer: MagicAnswer | null | undefined): answer is MagicAnswer & { value: number } {
  return Boolean(answer && answer.kind === "value" && answer.value !== undefined && !answer.suggestedBy);
}

// ---------- the AI call ----------

/** One line sent to the bot. */
export interface MagicLineInput {
  /** The editor's line id (answers come back by it). */
  id: string;
  /** The line hash the answer is cached under. */
  hash: string;
  text: string;
  /** The label or heading of the line's section, such as `Expenses`. */
  section?: string | undefined;
  /** "Tell the bot what you meant…" */
  hint?: string | undefined;
}

export interface MagicAskInput {
  noteId: string;
  lines: MagicLineInput[];
  /** Ask again even when the cache has an answer (Recompute, a hint). */
  force?: boolean | undefined;
}

export interface MagicAskResult {
  status: "answered" | "off" | "quiet" | "budget" | "failed";
  /** By line id. A line with nothing to add has `null`. */
  answers: Record<string, MagicAnswer | null>;
  botId?: string | undefined;
  botName?: string | undefined;
  /** AI calls left today for this note. */
  callsLeft?: number | undefined;
  message?: string | undefined;
}

export function isMagicAskResult(value: unknown): value is MagicAskResult {
  return (
    isDynamicRecord(value) &&
    isOneOf(["answered", "off", "quiet", "budget", "failed"], value.status) &&
    isDynamicRecord(value.answers) &&
    Object.values(value.answers).every((answer) => answer === null || isMagicAnswer(answer)) &&
    (value.botId === undefined || isString(value.botId)) &&
    (value.botName === undefined || isString(value.botName)) &&
    (value.callsLeft === undefined || isNumber(value.callsLeft)) &&
    (value.message === undefined || isString(value.message))
  );
}

/** A cached answer (`null`: the line was dismissed or has nothing). */
export interface MagicStoredAnswer {
  hash: string;
  answer: MagicAnswer | null;
}

export function isMagicStoredAnswerList(value: unknown): value is MagicStoredAnswer[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isDynamicRecord(entry) && isString(entry.hash) && (entry.answer === null || isMagicAnswer(entry.answer)),
    )
  );
}

/** The JSON schema the bot answers in (strict: every field present, null when unused). */
export const MAGIC_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "kind",
          "value",
          "unit",
          "estimate",
          "text",
          "fixLine",
          "why",
          "title",
          "date",
          "time",
          "minutes",
        ],
        properties: {
          id: { type: "string" },
          kind: { type: "string", enum: ["none", ...MAGIC_ANSWER_KINDS] },
          value: { type: ["number", "null"] },
          unit: { type: ["string", "null"] },
          estimate: { type: "boolean" },
          text: { type: ["string", "null"] },
          fixLine: { type: ["string", "null"] },
          why: { type: ["string", "null"] },
          title: { type: ["string", "null"] },
          date: { type: ["string", "null"] },
          time: { type: ["string", "null"] },
          minutes: { type: ["number", "null"] },
        },
      },
    },
  },
} as const;

const LEVEL_KINDS: Record<MagicLevel, readonly MagicAnswerKind[]> = {
  quiet: [],
  normal: ["value", "fix", "task", "event", "question"],
  active: MAGIC_ANSWER_KINDS,
};

export const MAGIC_LEVEL_TEXT: Record<MagicLevel, string> = {
  quiet: "Quiet: only values and local math.",
  normal: "Normal: values, confident fixes, clear task and event flags. Otherwise kind none.",
  active: "Active: everything, plus short facts and tips (kind note) and suggestions.",
};

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Turns one raw model answer into what the gutter shows; `null` for none, nonsense or a kind the level hides. */
export function magicAnswerFromModel(raw: unknown, level: MagicLevel, botId?: string): MagicAnswer | null {
  if (!isDynamicRecord(raw) || !isString(raw.kind) || raw.kind === "none") return null;
  if (!isOneOf(MAGIC_ANSWER_KINDS, raw.kind) || !LEVEL_KINDS[level].includes(raw.kind)) return null;
  const kind = raw.kind;
  const text = isString(raw.text) ? clip(raw.text, MAGIC_LIMITS.answerText) : "";
  const base = { source: "ai" as const, ...(botId ? { botId } : {}) };
  const estimate = raw.estimate !== false;
  if (kind === "value" || kind === "suggestion") {
    if (!isNumber(raw.value) || !Number.isFinite(raw.value))
      return text && kind === "suggestion" ? { kind, text, ...base } : null;
    const unit = magicNormalizeUnit(isString(raw.unit) ? raw.unit : null);
    const value = raw.value * (unit?.factor ?? 1);
    return {
      kind,
      text: formatMagicValue(value, unit?.unit, estimate),
      value,
      ...(unit ? { unit: unit.unit } : {}),
      ...(estimate ? { estimate: true } : {}),
      ...(text && kind === "value" && text !== formatMagicValue(value, unit?.unit, estimate)
        ? { breakdown: text }
        : {}),
      ...base,
    };
  }
  if (kind === "note") return text ? { kind, text, ...base } : null;
  if (kind === "question") return { kind, text: "?", ...(text ? { breakdown: text } : {}), ...base };
  if (kind === "fix") {
    const line = isString(raw.fixLine) ? clip(raw.fixLine, MAGIC_LIMITS.lineText) : "";
    if (!line) return null;
    return {
      kind,
      text: text || line,
      fix: { line, why: isString(raw.why) ? clip(raw.why, 600) : "" },
      ...base,
    };
  }
  // task, event
  const title = isString(raw.title) && raw.title.trim() ? clip(raw.title, 200) : "";
  const date = isString(raw.date) && DATE.test(raw.date) ? raw.date : null;
  const time = isString(raw.time) && TIME.test(raw.time) ? raw.time : null;
  if (!title || (kind === "event" && !date)) return null;
  const minutes = isNumber(raw.minutes) && raw.minutes > 0 && raw.minutes <= 1440 ? Math.round(raw.minutes) : undefined;
  return {
    kind,
    text: kind === "task" ? "→ Task" : "→ Event",
    title,
    ...(date ? { due: { date, ...(time ? { time } : {}) } } : {}),
    ...(minutes ? { minutes } : {}),
    ...base,
  };
}

/** The chip text: `→ Task · tomorrow`, `→ Event · Nov 28 14:00`. */
export function magicChipText(answer: MagicAnswer, today: string, locale = "en-US"): string {
  const head = answer.kind === "event" ? "→ Event" : "→ Task";
  const due = answer.due;
  if (!due) return head;
  const days = Math.round((Date.parse(`${due.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const day =
    days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : days > 1 && days < 7
          ? new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
              new Date(`${due.date}T12:00:00Z`),
            )
          : new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(
              new Date(`${due.date}T12:00:00Z`),
            );
  return `${head} · ${day}${due.time ? ` ${due.time}` : ""}`;
}

// ---------- lines, sections and totals ----------

export type MagicLineRole = "label" | "heading" | "text" | "empty" | "skip";

/** Text, bullet, numbered, quote and to-do lines get answers; a heading or a short `Label:` line starts a section. */
export function magicLineRole(type: string, text: string): MagicLineRole {
  if (!["paragraph", "heading", "bullet", "ordered", "quote", "task"].includes(type)) return "skip";
  const trimmed = text.trim();
  if (trimmed === "") return "empty";
  if (type === "heading") return "heading";
  if (type === "paragraph" && /^[^:]{1,40}:$/u.test(trimmed) && trimmed.split(/\s+/u).length <= 5) return "label";
  return "text";
}

export function magicSectionName(text: string): string {
  return text.trim().replace(/:$/u, "").trim();
}

/** FNV-1a, 2 × 32 bits: the cache key of a line's answer (its text, section and the note's setup). */
export function magicHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export function magicConfigKey(magic: Pick<PlannerNoteMagic, "prompt" | "level">): string {
  return magicHash(`${magic.level}\u0000${magic.prompt}`);
}

export function magicLineHash(configKey: string, section: string, text: string): string {
  return magicHash(`${configKey}\u0001${section.toLowerCase()}\u0001${text.trim()}`);
}

export interface MagicTotal {
  unit: string | null;
  total: number;
  count: number;
}

/** Adds the confirmed values up per unit, in the order units first appear. The app does this, never the AI. */
export function magicTotals(values: Iterable<{ value: number; unit?: string | undefined }>): MagicTotal[] {
  const totals = new Map<string, MagicTotal>();
  for (const entry of values) {
    const key = entry.unit ?? "";
    const current = totals.get(key) ?? { unit: entry.unit ?? null, total: 0, count: 0 };
    current.total += entry.value;
    current.count += 1;
    totals.set(key, current);
  }
  return [...totals.values()];
}

/** "Calorie log, daily goal 2000 kcal" → the goal Woday shows under the instructions. */
export function magicGoal(prompt: string): { value: number; unit: string } | null {
  const match =
    /\b(?:daily|weekly|monthly)?\s*(?:goal|budget|target|limit)\s*(?:of|is|:)?\s*([\d][\d.,\s]*)\s*([\p{L}$€£¥]+)/iu.exec(
      prompt,
    );
  if (!match?.[1] || !match[2]) return null;
  const value = Number(match[1].replace(/[\s,]/gu, ""));
  const unit = magicNormalizeUnit(match[2]);
  if (!Number.isFinite(value) || !unit) return null;
  return { value: value * unit.factor, unit: unit.unit };
}

export interface MagicDocLine {
  type: string;
  text: string;
  role: MagicLineRole;
  /** The label or heading above the line (`Expenses`), or `""`. */
  section: string;
  /** The heading line this line adds up under, by index, or -1. */
  heading: number;
}

/**
 * Sections over a note's lines, top to bottom. A `Label:` line runs to the next blank line, label or heading; a
 * heading runs to the next heading (its subtotal adds the values below it).
 */
export function magicDocLines(lines: readonly { type: string; text: string }[]): MagicDocLine[] {
  let label = "";
  let heading = "";
  let headingIndex = -1;
  return lines.map((line, index) => {
    const role = magicLineRole(line.type, line.text);
    if (role === "heading") {
      heading = magicSectionName(line.text);
      headingIndex = index;
      label = "";
    } else if (role === "label") label = magicSectionName(line.text);
    else if (role === "empty") label = "";
    return {
      type: line.type,
      text: line.text,
      role,
      section: label || heading,
      heading: role === "heading" ? -1 : headingIndex,
    };
  });
}

/** A Markdown block as the editor's line text (mentions and breaks are not part of it). */
export function magicBlockLine(block: { type: string; content?: readonly { type: string; text?: string }[] }): {
  type: string;
  text: string;
} {
  const type = block.type === "note" ? "note_link" : block.type;
  const text = (block.content ?? []).map((node) => (node.type === "text" ? (node.text ?? "") : "")).join("");
  return { type, text };
}

/** A preset as the sheet lists it: its prompt file (edited or built in) and an agent's waiting suggestion. */
export interface MagicPresetInfo {
  id: MagicPresetId;
  name: string;
  description: string;
  prompt: string;
  /** The prompt file was edited (differs from the built-in text). */
  edited: boolean;
  /** An agent's proposed prompt, waiting for the user. */
  suggestion?: { prompt: string; agentId: string; at: string } | undefined;
}

export function isMagicPresetInfoList(value: unknown): value is MagicPresetInfo[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isDynamicRecord(entry) &&
        isOneOf(MAGIC_PRESET_IDS, entry.id) &&
        isString(entry.name) &&
        isString(entry.description) &&
        isString(entry.prompt) &&
        isBoolean(entry.edited) &&
        (entry.suggestion === undefined ||
          (isDynamicRecord(entry.suggestion) &&
            isString(entry.suggestion.prompt) &&
            isString(entry.suggestion.agentId) &&
            isString(entry.suggestion.at))),
    )
  );
}

export interface MagicBot {
  id: string;
  name: string;
}

export function isMagicBotOrNull(value: unknown): value is MagicBot | null {
  return value === null || (isDynamicRecord(value) && isString(value.id) && isString(value.name));
}

/** The `magicLines` IPC inputs. */
export interface MagicCachedInput {
  noteId: string;
  hashes: string[];
}

export interface MagicStoreInput {
  noteId: string;
  entries: { hash: string; answer: MagicAnswer | null; clear?: boolean | undefined }[];
}

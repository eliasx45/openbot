/**
 * Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): the AI side of Magic Lines.
 *
 * - `ask`: one structured call for the lines that changed (never per keystroke: the editor asks after a pause),
 *   to the note's bot or the best fit (the `/task` auto-assign matcher over the bots' titles and descriptions).
 *   Answers are cached per line hash, so an unchanged line is never asked again.
 * - Cost guard: Quiet makes no calls, a note has a daily call budget, a failed or offline call costs nothing and
 *   leaves the calculator working.
 * - Presets are editable prompt files (`<userData>/planner-magic-lines/presets/<id>.md`); an agent's edit is a
 *   suggestion the user applies or dismisses.
 * - The note's setup is on the note (`PlannerNote.magic`), so changing it goes through `planner.apply`.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerNote } from "@openbot/contracts/planner";
import { isMagicRates, MAGIC_FALLBACK_RATES, type MagicRates } from "@openbot/contracts/planner-magic-calc";
import {
  DEFAULT_MAGIC_LINES_SETTINGS,
  effectiveNoteMagic,
  isMagicAnswer,
  isMagicLinesSettings,
  MAGIC_BUILTIN_PRESETS,
  MAGIC_LEVEL_TEXT,
  MAGIC_LIMITS,
  MAGIC_OUTPUT_SCHEMA,
  type MagicAnswer,
  type MagicAskInput,
  type MagicAskResult,
  type MagicBot,
  type MagicLineInput,
  type MagicLinesSettings,
  type MagicPresetId,
  type MagicPresetInfo,
  type MagicStoredAnswer,
  magicAnswerFromModel,
  magicBuiltinPreset,
  type PlannerNoteMagic,
} from "@openbot/contracts/planner-magic-lines";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { extractJsonObject } from "../structured-output";
import { pickPlannerAssignee } from "./planner-assign";
import type { PlannerStore } from "./planner-store";

export interface MagicLinesAgent {
  id: string;
  name: string;
  title?: string | null;
  description?: string | null;
}

export interface MagicLinesHooks {
  planner: () => PlannerStore | null;
  db: () => DatabaseSync;
  agents: () => readonly MagicLinesAgent[];
  /** One structured answer with no tools, from the agent's own provider and model. Throws when it cannot. */
  generate: (input: { agentId: string; prompt: string; outputSchema: typeof MAGIC_OUTPUT_SCHEMA }) => Promise<string>;
  /** Where preset files and the day's rates live; null keeps presets built in (tests). */
  root: () => string | null;
  /** The day's exchange rates (ECB), or null when offline. */
  fetchRates?: (() => Promise<MagicRates | null>) | undefined;
  /** Today in the user's time zone, `YYYY-MM-DD`. */
  today?: (() => string) | undefined;
  log?: ((message: string, detail?: unknown) => void) | undefined;
}

function localToday(): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function weekday(date: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

/** The words the best-fit matcher reads: the preset's name and the note's instructions. */
function botTask(magic: PlannerNoteMagic): string {
  const preset = magic.preset === "custom" ? "" : (magicBuiltinPreset(magic.preset)?.name ?? "");
  return `${preset} ${magic.prompt}`.slice(0, 500);
}

export function buildMagicPrompt(input: {
  magic: PlannerNoteMagic;
  noteTitle: string;
  lines: readonly MagicLineInput[];
  today: string;
}): string {
  const lines = input.lines.map((line) => ({
    id: line.id,
    ...(line.section ? { section: line.section } : {}),
    text: line.text.slice(0, MAGIC_LIMITS.lineText),
    ...(line.hint ? { hint: line.hint.slice(0, MAGIC_LIMITS.hint) } : {}),
  }));
  return [
    "You are Magic Lines in the user's planner note. Give each line below at most one short answer that is shown at the right end of the line. The user's text stays as it is.",
    "",
    "The note's instructions (from the user):",
    input.magic.prompt.trim() || "Help with each line.",
    "",
    `Activity: ${MAGIC_LEVEL_TEXT[input.magic.level]}`,
    `Today is ${weekday(input.today)}, ${input.today}. The note is titled ${JSON.stringify(input.noteTitle.slice(0, 120))}.`,
    "",
    "Answer kinds:",
    '- value: a number with a unit for this line (value 280, unit "kcal"; value -50, unit "USD"; value 45, unit "min"). estimate true when you estimate. Expenses are negative, income positive.',
    "- suggestion: a value you are unsure the user wants (shown faint; the user accepts it).",
    "- note: one short fact or tip in text (at most 60 characters).",
    "- fix: the line has a clear mistake (a wrong number, name, date or spelling). text: a short note (at most 60 characters); fixLine: the whole corrected line; why: one or two sentences.",
    "- task: the line is a clear to-do. title: the task; date: YYYY-MM-DD when a day is meant.",
    "- event: a meeting or appointment with a day. title, date, time (HH:MM, 24 h) and minutes when said.",
    "- question: you need more detail; text says what.",
    "- none: nothing useful to add (most lines in a plain note).",
    "A line's section is the label above it (such as Expenses or Breakfast). A hint is the user's own explanation of that line.",
    "Never answer a label. Never total lines up: the app adds the values.",
    "",
    "Lines (JSON):",
    JSON.stringify(lines),
    "",
    'Reply with JSON only: {"answers":[{"id","kind","value","unit","estimate","text","fixLine","why","title","date","time","minutes"}]}, one entry per line id, null for fields that do not apply.',
  ].join("\n");
}

class MagicLinesError extends Error {}

export class MagicLines {
  readonly #hooks: MagicLinesHooks;
  readonly #queues = new Map<string, Promise<unknown>>();
  #rates: MagicRates | null = null;
  #ratesFetch: Promise<MagicRates | null> | null = null;

  constructor(hooks: MagicLinesHooks) {
    this.#hooks = hooks;
  }

  #today(): string {
    return this.#hooks.today?.() ?? localToday();
  }

  #planner(): PlannerStore {
    const planner = this.#hooks.planner();
    if (!planner) throw new MagicLinesError("The planner is not ready.");
    return planner;
  }

  settings(): MagicLinesSettings {
    const stored = this.#hooks.planner()?.settings().magicLines;
    return stored && isMagicLinesSettings(stored) ? stored : DEFAULT_MAGIC_LINES_SETTINGS;
  }

  setSettings(next: MagicLinesSettings): MagicLinesSettings {
    if (!isMagicLinesSettings(next)) throw new MagicLinesError("These Magic Lines settings are not valid.");
    const planner = this.#planner();
    planner.setSettings({ ...planner.settings(), magicLines: next });
    return next;
  }

  /** The note's setup in effect: its own, or the Helper when Magic Lines runs everywhere. */
  effective(note: PlannerNote): PlannerNoteMagic | null {
    return effectiveNoteMagic(note.magic, this.settings());
  }

  /** The bot that answers a note: its pick, the default bot, or the best fit for the instructions. */
  bot(magic: PlannerNoteMagic): MagicLinesAgent | null {
    const agents = this.#hooks.agents();
    if (agents.length === 0) return null;
    const wanted = magic.botId ?? this.settings().defaultBotId;
    const chosen = wanted ? agents.find((agent) => agent.id === wanted) : undefined;
    if (chosen) return chosen;
    const pick = pickPlannerAssignee({
      title: botTask(magic),
      agents,
      chatAgentId: null,
      at: new Date().toISOString(),
    });
    return agents.find((agent) => agent.id === pick?.agentId) ?? agents[0] ?? null;
  }

  /** The bot that answers this note now (for the sheet: "Auto · <bot>"), or null when Magic Lines is off. */
  noteBot(noteId: string): MagicBot | null {
    const note = this.#hooks.planner()?.note({ id: noteId });
    const magic = note ? this.effective(note) : null;
    const bot = magic ? this.bot(magic) : null;
    return bot ? { id: bot.id, name: bot.name } : null;
  }

  callsLeft(noteId: string): number {
    const row = this.#hooks
      .db()
      .prepare("SELECT calls FROM planner_magic_usage WHERE note_id = ? AND day = ?")
      .get(noteId, this.#today());
    return Math.max(0, this.settings().callsPerNoteDay - Number(row?.calls ?? 0));
  }

  #count(noteId: string): void {
    this.#hooks
      .db()
      .prepare(
        `INSERT INTO planner_magic_usage (note_id, day, calls) VALUES (?, ?, 1)
         ON CONFLICT(note_id, day) DO UPDATE SET calls = calls + 1`,
      )
      .run(noteId, this.#today());
  }

  /** AI answers for the given lines: cached ones at once, the rest in one call per 40 lines (budget allowing). */
  ask(input: MagicAskInput): Promise<MagicAskResult> {
    // One note's asks run one after another, so a pause's call never races the next one for the budget.
    const previous = this.#queues.get(input.noteId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.#ask(input));
    this.#queues.set(input.noteId, next);
    void next.finally(() => {
      if (this.#queues.get(input.noteId) === next) this.#queues.delete(input.noteId);
    });
    return next;
  }

  async #ask(input: MagicAskInput): Promise<MagicAskResult> {
    const planner = this.#planner();
    const note = planner.note({ id: input.noteId });
    if (!note || note.trashedAt) return { status: "failed", answers: {}, message: "No such note." };
    const magic = this.effective(note);
    if (!magic) return { status: "off", answers: {} };
    if (magic.level === "quiet") return { status: "quiet", answers: {} };
    const answers: Record<string, MagicAnswer | null> = {};
    const cached = input.force ? new Map<string, MagicAnswer | null>() : this.#cachedMap(note.id, input.lines);
    const misses: MagicLineInput[] = [];
    const seen = new Map<string, string>();
    for (const line of input.lines) {
      if (cached.has(line.hash)) {
        answers[line.id] = cached.get(line.hash) ?? null;
        continue;
      }
      const same = seen.get(line.hash);
      if (same) continue;
      seen.set(line.hash, line.id);
      misses.push(line);
    }
    const copy = () => {
      for (const line of input.lines) {
        const first = seen.get(line.hash);
        if (first && first !== line.id && first in answers) answers[line.id] = answers[first] ?? null;
      }
    };
    if (misses.length === 0) return { status: "answered", answers, callsLeft: this.callsLeft(note.id) };
    const bot = this.bot(magic);
    if (!bot) return { status: "failed", answers, message: "There is no bot to answer. Add a bot first." };
    const identity = { botId: bot.id, botName: bot.name };
    for (let start = 0; start < misses.length; start += MAGIC_LIMITS.linesPerCall) {
      if (this.callsLeft(note.id) <= 0) {
        copy();
        return { status: "budget", answers, ...identity, callsLeft: 0 };
      }
      const chunk = misses.slice(start, start + MAGIC_LIMITS.linesPerCall);
      const prompt = buildMagicPrompt({ magic, noteTitle: note.title, lines: chunk, today: this.#today() });
      let reply: string;
      try {
        reply = await this.#hooks.generate({ agentId: bot.id, prompt, outputSchema: MAGIC_OUTPUT_SCHEMA });
      } catch (error) {
        this.#hooks.log?.("Magic Lines could not get answers.", { error: String(error) });
        copy();
        return {
          status: "failed",
          answers,
          ...identity,
          message: error instanceof Error ? error.message : String(error),
        };
      }
      this.#count(note.id);
      const parsed = this.#parse(reply, chunk, magic, bot.id);
      const stored: { hash: string; answer: MagicAnswer | null }[] = [];
      for (const line of chunk) {
        const answer = parsed.get(line.id) ?? null;
        answers[line.id] = answer;
        // A user's own value under this hash is never overwritten by the bot.
        stored.push({ hash: line.hash, answer });
      }
      this.#write(note.id, stored, "ai");
    }
    copy();
    return { status: "answered", answers, ...identity, callsLeft: this.callsLeft(note.id) };
  }

  #parse(
    reply: string,
    lines: readonly MagicLineInput[],
    magic: PlannerNoteMagic,
    botId: string,
  ): Map<string, MagicAnswer | null> {
    const found = new Map<string, MagicAnswer | null>();
    let parsed: unknown;
    try {
      parsed = extractJsonObject(reply);
    } catch {
      return found;
    }
    const list = isDynamicRecord(parsed) && Array.isArray(parsed.answers) ? parsed.answers : [];
    const ids = new Set(lines.map((line) => line.id));
    for (const raw of list) {
      if (!isDynamicRecord(raw) || typeof raw.id !== "string" || !ids.has(raw.id) || found.has(raw.id)) continue;
      found.set(raw.id, magicAnswerFromModel(raw, magic.level, botId));
    }
    return found;
  }

  #cachedMap(noteId: string, lines: readonly { hash: string }[]): Map<string, MagicAnswer | null> {
    const map = new Map<string, MagicAnswer | null>();
    for (const entry of this.cached(
      noteId,
      lines.map((line) => line.hash),
    ))
      map.set(entry.hash, entry.answer);
    return map;
  }

  /** Cached answers for these hashes (a dismissed line is `null`; an unknown one is left out). */
  cached(noteId: string, hashes: readonly string[]): MagicStoredAnswer[] {
    const unique = [...new Set(hashes)];
    const found: MagicStoredAnswer[] = [];
    const db = this.#hooks.db();
    for (let start = 0; start < unique.length; start += 400) {
      const chunk = unique.slice(start, start + 400);
      const rows = db
        .prepare(
          `SELECT line_hash, answer_json FROM planner_magic_answers
           WHERE note_id = ? AND line_hash IN (${chunk.map(() => "?").join(", ")})`,
        )
        .all(noteId, ...chunk);
      for (const row of rows) {
        const hash = String(row.line_hash);
        if (row.answer_json === null) {
          found.push({ hash, answer: null });
          continue;
        }
        try {
          const answer = JSON.parse(String(row.answer_json));
          if (isMagicAnswer(answer)) found.push({ hash, answer });
        } catch {
          // A broken row is asked again.
        }
      }
    }
    return found;
  }

  /**
   * Stores the user's own answers: a value they typed (a red dot, never recalculated), a dismissal (`null`), or
   * `clear` to forget a line so it is asked again.
   */
  store(
    noteId: string,
    entries: readonly { hash: string; answer: MagicAnswer | null; clear?: boolean | undefined }[],
  ): void {
    const user: { hash: string; answer: MagicAnswer | null }[] = [];
    const db = this.#hooks.db();
    for (const entry of entries) {
      if (entry.clear)
        db.prepare("DELETE FROM planner_magic_answers WHERE note_id = ? AND line_hash = ?").run(noteId, entry.hash);
      else user.push({ hash: entry.hash, answer: entry.answer });
    }
    this.#write(noteId, user, "user");
  }

  #write(noteId: string, entries: readonly { hash: string; answer: MagicAnswer | null }[], from: "ai" | "user"): void {
    if (entries.length === 0) return;
    const db = this.#hooks.db();
    const at = new Date().toISOString();
    const statement = db.prepare(
      `INSERT INTO planner_magic_answers (note_id, line_hash, answer_json, source, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(note_id, line_hash) DO UPDATE SET answer_json = excluded.answer_json, source = excluded.source,
         updated_at = excluded.updated_at
       WHERE planner_magic_answers.source = 'ai' OR excluded.source != 'ai'`,
    );
    for (const entry of entries) {
      // The bot never overwrites what the user decided (a typed value or a dismissal).
      const source = from === "ai" ? "ai" : entry.answer === null ? "dismissed" : "user";
      statement.run(noteId, entry.hash, entry.answer === null ? null : JSON.stringify(entry.answer), source, at);
    }
  }

  // ---------- presets ----------

  #presetsDir(): string | null {
    const root = this.#hooks.root();
    if (!root) return null;
    const dir = join(root, "presets");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  presets(): MagicPresetInfo[] {
    const dir = this.#presetsDir();
    return MAGIC_BUILTIN_PRESETS.map((preset) => {
      let prompt = preset.prompt;
      let suggestion: MagicPresetInfo["suggestion"];
      if (dir) {
        const file = join(dir, `${preset.id}.md`);
        if (existsSync(file)) {
          const text = readFileSync(file, "utf8").trim();
          if (text) prompt = text.slice(0, MAGIC_LIMITS.prompt);
        }
        const proposed = join(dir, `${preset.id}.suggested.json`);
        if (existsSync(proposed)) {
          try {
            const value = JSON.parse(readFileSync(proposed, "utf8"));
            if (
              isDynamicRecord(value) &&
              typeof value.prompt === "string" &&
              typeof value.agentId === "string" &&
              typeof value.at === "string"
            )
              suggestion = { prompt: value.prompt, agentId: value.agentId, at: value.at };
          } catch {
            // ignored: a broken suggestion is dropped below
          }
        }
      }
      return {
        id: preset.id,
        name: preset.name,
        description: preset.description,
        prompt,
        edited: prompt !== preset.prompt,
        ...(suggestion ? { suggestion } : {}),
      };
    });
  }

  /**
   * The user saves a preset's prompt file (`null`: back to the built-in text). An agent's edit only proposes it:
   * the user applies or dismisses it in the Magic Lines sheet.
   */
  savePreset(id: MagicPresetId, prompt: string | null, actor: PlannerActor): MagicPresetInfo[] {
    const preset = magicBuiltinPreset(id);
    if (!preset) throw new MagicLinesError("No such preset.");
    if (prompt !== null && (prompt.trim().length === 0 || prompt.length > MAGIC_LIMITS.prompt))
      throw new MagicLinesError(`A preset prompt has 1 to ${MAGIC_LIMITS.prompt} characters.`);
    const dir = this.#presetsDir();
    if (!dir) throw new MagicLinesError("Preset files are not available here.");
    if (actor.kind === "agent") {
      const value = { prompt: prompt ?? preset.prompt, agentId: actor.agentId, at: new Date().toISOString() };
      atomicWrite(join(dir, `${id}.suggested.json`), JSON.stringify(value, null, 2));
      return this.presets();
    }
    const file = join(dir, `${id}.md`);
    if (prompt === null || prompt.trim() === preset.prompt) rmSync(file, { force: true });
    else atomicWrite(file, `${prompt.trim()}\n`);
    return this.presets();
  }

  /** The user applies or dismisses an agent's suggested preset prompt. */
  decidePreset(id: MagicPresetId, apply: boolean): MagicPresetInfo[] {
    const dir = this.#presetsDir();
    if (!dir) return this.presets();
    const proposed = join(dir, `${id}.suggested.json`);
    const suggestion = this.presets().find((preset) => preset.id === id)?.suggestion;
    rmSync(proposed, { force: true });
    if (apply && suggestion) return this.savePreset(id, suggestion.prompt, { kind: "user" });
    return this.presets();
  }

  // ---------- rates ----------

  /** The day's exchange rates for the calculator; the last known (or built-in) ones when offline. */
  async rates(): Promise<MagicRates> {
    const today = this.#today();
    if (this.#rates?.date === today) return this.#rates;
    const root = this.#hooks.root();
    const file = root ? join(root, "rates.json") : null;
    if (!this.#rates && file && existsSync(file)) {
      try {
        const stored = JSON.parse(readFileSync(file, "utf8"));
        if (isMagicRates(stored)) this.#rates = stored;
      } catch {
        // ignored: fetched again
      }
    }
    if (this.#rates?.date === today || !this.#hooks.fetchRates) return this.#rates ?? MAGIC_FALLBACK_RATES;
    this.#ratesFetch ??= this.#hooks
      .fetchRates()
      .catch(() => null)
      .finally(() => {
        this.#ratesFetch = null;
      });
    const fetched = await this.#ratesFetch;
    if (fetched && isMagicRates(fetched)) {
      // ECB publishes on working days: today's call gets the last published rates, which count as today's.
      this.#rates = { ...fetched, date: today };
      if (file && root) {
        mkdirSync(root, { recursive: true });
        atomicWrite(file, JSON.stringify(this.#rates));
      }
    }
    return this.#rates ?? MAGIC_FALLBACK_RATES;
  }
}

function atomicWrite(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

/** The ECB's daily reference rates (EUR base), rebased to units per 1 USD. No personal data is sent. */
export async function fetchEcbRates(signal?: AbortSignal): Promise<MagicRates | null> {
  const response = await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", {
    signal: signal ?? AbortSignal.timeout(6_000),
  });
  if (!response.ok) return null;
  const xml = await response.text();
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/u.exec(xml)?.[1];
  const perEur: Record<string, number> = { EUR: 1 };
  for (const match of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/gu)) {
    const rate = Number(match[2]);
    if (match[1] && Number.isFinite(rate) && rate > 0) perEur[match[1]] = rate;
  }
  const usd = perEur.USD;
  if (!date || !usd) return null;
  const perUsd: Record<string, number> = {};
  for (const [code, rate] of Object.entries(perEur)) perUsd[code] = rate / usd;
  return { date, perUsd };
}

export { MagicLinesError };

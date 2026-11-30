/**
 * Fork (docs/fork/FEATURES.md #150, "`/task` in any chat"): the deterministic parser of a quick task line, as
 * Woday reads it: `@date`, `#tag` (or `#folder/tag`), `!priority`, and a date or time said in plain words at the
 * end ("fix pins tmr 3pm !high"). No model call: the same function runs in the composer (the live badge) and in
 * the backend (the task), so what the user sees is what is saved.
 */

import { chatTagReferences } from "./chat-tag-references";
import type { PlannerDue, PlannerPriority } from "./planner";

export type PlannerQuickTokenKind = "date" | "time" | "tag" | "priority" | "assignee";

export interface PlannerQuickToken {
  kind: PlannerQuickTokenKind;
  /** The text as typed, for the badge. */
  text: string;
  start: number;
  end: number;
}

export interface PlannerQuickAdd {
  title: string;
  due?: PlannerDue;
  priority?: PlannerPriority;
  tags: string[];
  /** Agents named with an `@` mention tag (`@[Name](agent:id)`): the user's own pick of the assignee. */
  agentIds: string[];
  tokens: PlannerQuickToken[];
}

export interface PlannerQuickAddOptions {
  /** Today in the user's zone, `YYYY-MM-DD`. */
  today: string;
}

/** A `/task` line: the command and its text, or null. Also takes the `$` list's `agent-cmd:task` tag. */
export function plannerSlashTaskText(value: string): string | null {
  const trimmed = value.replace(/^\s+/u, "");
  const typed = /^\/task(?=$|\s)\s*([\s\S]*)$/iu.exec(trimmed);
  if (typed) return typed[1] ?? "";
  const tag = /^@\[[^\]]*\]\(skill:agent-cmd:task\)\s*([\s\S]*)$/u.exec(trimmed);
  return tag ? (tag[1] ?? "") : null;
}

const WEEKDAYS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const PRIORITIES: Record<string, PlannerPriority> = {
  "0": 0,
  none: 0,
  "1": 1,
  l: 1,
  lo: 1,
  low: 1,
  "2": 2,
  m: 2,
  med: 2,
  medium: 2,
  normal: 2,
  "3": 3,
  h: 3,
  hi: 3,
  high: 3,
  urgent: 3,
  asap: 3,
};

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function validDate(year: number, month: number, day: number): string | null {
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The next date with this month and day, today included. */
function upcoming(today: string, month: number, day: number): string | null {
  const year = Number(today.slice(0, 4));
  const thisYear = validDate(year, month, day);
  if (thisYear && thisYear >= today) return thisYear;
  return validDate(year + 1, month, day);
}

type DueWords = { due: PlannerDue; words: number };

/** A date said in 1 to 3 words from `words[0]`, or null. */
function dateWords(words: readonly string[], today: string): DueWords | null {
  const [first = "", second = "", third = ""] = words.map((word) => word.toLowerCase().replace(/[.,;]$/u, ""));
  if (first === "today" || first === "tod" || first === "tdy" || first === "tonight")
    return { due: { date: today }, words: 1 };
  if (first === "tomorrow" || first === "tmr" || first === "tmrw" || first === "tomo")
    return { due: { date: addDays(today, 1) }, words: 1 };
  if (first === "someday" || first === "sometime") return { due: { period: "someday" }, words: 1 };
  if (first === "next" && second === "week")
    return { due: { date: addDays(today, 8 - (weekday(today) || 7)) }, words: 2 };
  if (first === "this" && second === "week") return { due: { period: "week", date: today }, words: 2 };
  if (first === "next" && second === "month") {
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    return {
      due: { date: month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01` },
      words: 2,
    };
  }
  if (first === "in" && /^\d{1,3}$/u.test(second)) {
    const count = Number(second);
    if (/^(d|day|days)$/u.test(third)) return { due: { date: addDays(today, count) }, words: 3 };
    if (/^(w|wk|wks|week|weeks)$/u.test(third)) return { due: { date: addDays(today, count * 7) }, words: 3 };
  }
  const next = first === "next" && WEEKDAYS[second] !== undefined;
  const day = WEEKDAYS[next ? second : first];
  if (day !== undefined) {
    const ahead = (day - weekday(today) + 7) % 7;
    return { due: { date: addDays(today, ahead + (next ? 7 : 0)) }, words: next ? 2 : 1 };
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(first);
  if (iso) {
    const date = validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return date ? { due: { date }, words: 1 } : null;
  }
  const monthFirst = MONTHS[first];
  if (monthFirst !== undefined && /^\d{1,2}(st|nd|rd|th)?$/u.test(second)) {
    const date = upcoming(today, monthFirst, Number.parseInt(second, 10));
    return date ? { due: { date }, words: 2 } : null;
  }
  const dayFirst = /^(\d{1,2})(st|nd|rd|th)?$/u.exec(first);
  const monthSecond = MONTHS[second];
  if (dayFirst && monthSecond !== undefined) {
    const date = upcoming(today, monthSecond, Number(dayFirst[1]));
    return date ? { due: { date }, words: 2 } : null;
  }
  return null;
}

/** A clock time in 1 or 2 words ("3pm", "3 pm", "15:30", "at 9am", "noon"), as `HH:MM`, or null. */
function timeWords(words: readonly string[]): { time: string; words: number } | null {
  const [rawFirst = "", rawSecond = "", rawThird = ""] = words.map((word) => word.toLowerCase().replace(/[.,;]$/u, ""));
  const at = rawFirst === "at" ? 1 : 0;
  const first = at ? rawSecond : rawFirst;
  const second = at ? rawThird : rawSecond;
  if (first === "noon" || first === "midday") return { time: "12:00", words: at + 1 };
  if (first === "midnight") return { time: "00:00", words: at + 1 };
  const meridiem = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/u.exec(first);
  if (!meridiem) return null;
  let suffix = meridiem[3];
  let used = 1;
  if (!suffix && (second === "am" || second === "pm")) {
    suffix = second;
    used = 2;
  }
  const hours = Number(meridiem[1]);
  const minutes = meridiem[2] === undefined ? 0 : Number(meridiem[2]);
  if (minutes > 59) return null;
  if (suffix) {
    if (hours < 1 || hours > 12) return null;
    const afternoon = suffix.startsWith("p");
    const hour = (hours % 12) + (afternoon ? 12 : 0);
    return { time: `${pad(hour)}:${pad(minutes)}`, words: at + used };
  }
  // A bare number is a time only with minutes ("15:30") or after "at" ("at 9").
  if (meridiem[2] === undefined && !at) return null;
  if (hours > 23) return null;
  return { time: `${pad(hours)}:${pad(minutes)}`, words: at + used };
}

interface Word {
  text: string;
  start: number;
  end: number;
}

function splitWords(text: string): Word[] {
  return [...text.matchAll(/\S+/gu)].map((match) => ({
    text: match[0],
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/**
 * Parse a quick task line. `@` tokens may stand anywhere (`@friday`, `@tmr`, `@next week`, `@3pm`); a date or
 * time without `@` is read only at the very end, so "fix the monday report" keeps its title.
 */
export function parsePlannerQuickAdd(input: string, options: PlannerQuickAddOptions): PlannerQuickAdd {
  const { today } = options;
  const removed: Array<[number, number]> = [];
  const tokens: PlannerQuickToken[] = [];
  const agentIds: string[] = [];
  for (const reference of chatTagReferences(input)) {
    if (reference.kind !== "agent") continue;
    const match = input.slice(reference.start).match(/^@\[[^\]]*\]\([^)]*\)/u);
    const end = reference.start + (match?.[0].length ?? 0);
    if (!agentIds.includes(reference.id)) agentIds.push(reference.id);
    tokens.push({ kind: "assignee", text: `@${reference.name}`, start: reference.start, end });
    removed.push([reference.start, end]);
  }
  const isRemoved = (word: Word) => removed.some(([start, end]) => word.start < end && word.end > start);
  const words = splitWords(input).filter((word) => !isRemoved(word));
  let due: PlannerDue | undefined;
  let priority: PlannerPriority | undefined;
  const tags: string[] = [];
  const take = (kind: PlannerQuickTokenKind, from: Word, to: Word) => {
    tokens.push({ kind, text: input.slice(from.start, to.end), start: from.start, end: to.end });
    removed.push([from.start, to.end]);
  };
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (!word) continue;
    const priorityToken = /^!(!{0,2}|[a-z0-9]+)$/iu.exec(word.text);
    if (priorityToken && priority === undefined) {
      const body = (priorityToken[1] ?? "").toLowerCase();
      const value = body === "" ? 1 : body === "!" ? 2 : body === "!!" ? 3 : PRIORITIES[body];
      if (value !== undefined) {
        priority = value;
        take("priority", word, word);
        continue;
      }
    }
    const tag = /^#([\p{L}][\p{L}\p{N}_\-/.]*)$/u.exec(word.text);
    if (tag?.[1]) {
      const name = tag[1].replace(/[./]+$/u, "").slice(0, 60);
      if (name && !tags.some((known) => known.toLowerCase() === name.toLowerCase())) tags.push(name);
      take("tag", word, word);
      continue;
    }
    if (word.text.startsWith("@") && word.text.length > 1) {
      const rest = [word.text.slice(1), ...words.slice(index + 1, index + 3).map((next) => next.text)];
      const date = dateWords(rest, today);
      if (date) {
        due = { ...due, ...date.due };
        const last = words[index + date.words - 1] ?? word;
        take("date", word, last);
        index += date.words - 1;
        continue;
      }
      const time = timeWords(rest);
      if (time) {
        due = { ...due, time: time.time };
        const last = words[index + time.words - 1] ?? word;
        take("time", word, last);
        index += time.words - 1;
      }
    }
  }
  // Plain words at the end: "... tmr 3pm", "... friday", "... at 9am tomorrow".
  let tail = words.filter((word) => !isRemoved(word));
  for (let round = 0; round < 2 && tail.length > 1; round += 1) {
    let matched = false;
    for (let size = Math.min(3, tail.length - 1); size >= 1 && !matched; size -= 1) {
      const window = tail.slice(tail.length - size);
      const texts = window.map((word) => word.text);
      const first = window[0];
      const last = window[window.length - 1];
      if (!first || !last) continue;
      const time = due?.time === undefined ? timeWords(texts) : null;
      if (time && time.words === size) {
        due = { ...due, time: time.time };
        take("time", first, last);
        matched = true;
        continue;
      }
      const date = due?.date === undefined && due?.period === undefined ? dateWords(texts, today) : null;
      if (date && date.words === size) {
        due = { ...due, ...date.due, ...(due?.time ? { time: due.time } : {}) };
        take("date", first, last);
        matched = true;
      }
    }
    if (!matched) break;
    tail = tail.filter((word) => !isRemoved(word));
  }
  if (due?.time && !due.date) due = { ...due, date: today };
  let title = "";
  let cursor = 0;
  for (const [start, end] of [...removed].sort((left, right) => left[0] - right[0])) {
    if (start < cursor) {
      cursor = Math.max(cursor, end);
      continue;
    }
    title += `${input.slice(cursor, start)} `;
    cursor = end;
  }
  title += input.slice(cursor);
  return {
    title: title.replace(/\s+/gu, " ").trim(),
    ...(due ? { due } : {}),
    ...(priority === undefined ? {} : { priority }),
    tags,
    agentIds,
    tokens: tokens.sort((left, right) => left.start - right.start),
  };
}

/**
 * Fork (docs/fork/FEATURES.md #151, "Today page", WP-TODAY): the shapes and the pure rules of the Today page,
 * shared by the page, the IPC handlers and the agent tools (`plan_agenda`, `plan_carry_over`, `plan_briefing`),
 * so the page and the tools say the same.
 */

import { isIdentifier } from "./ipc-bounded-values";
import {
  isPlannerDate,
  isPlannerItem,
  isPlannerTask,
  PLANNER_ENTITIES,
  type PlannerAgendaCounts,
  type PlannerDayHours,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerTask,
} from "./planner";
import { isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

/** Where "Move all" sends the tasks: a day, or Someday (no date). */
export type PlannerCarryOverTarget = string | "someday";

/**
 * Move open tasks to another day as ONE change, so one ⌘Z (or one `plan_undo`) brings them all back.
 * - `from`: the day the tasks were due. With `includeEarlier` (the default) also the days before it.
 * - `ids`: only these tasks (each must be open and due on `from`, or before it with `includeEarlier`).
 * A task keeps its time of day.
 */
export interface PlannerCarryOverInput {
  from: string;
  to: PlannerCarryOverTarget;
  ids?: string[] | undefined;
  includeEarlier?: boolean | undefined;
}

export type PlannerCarryOverResult =
  | { status: "applied"; moved: number; changeId: string; groupId: string }
  | { status: "pending"; moved: 0; proposalId: string }
  | { status: "none"; moved: 0 };

export function isPlannerCarryOverTarget(value: unknown): value is PlannerCarryOverTarget {
  return value === "someday" || isPlannerDate(value);
}

export function isPlannerCarryOverResult(value: unknown): value is PlannerCarryOverResult {
  if (!isDynamicRecord(value) || !isNumber(value.moved)) return false;
  if (value.status === "applied") return isIdentifier(value.changeId) && isString(value.groupId);
  if (value.status === "pending") return isIdentifier(value.proposalId);
  return value.status === "none";
}

export interface PlannerWeekQuery {
  date: string;
}

export interface PlannerBriefingQuery {
  kind: PlannerBriefingKind;
  date?: string | undefined;
}

/** The This-week card: open tasks due after the day until Sunday, and the week's undated "this week" tasks. */
export interface PlannerWeek {
  from: string;
  to: string;
  tasks: PlannerTask[];
  /** How many more there are than `tasks` holds. */
  more: number;
}

export function isPlannerWeek(value: unknown): value is PlannerWeek {
  return (
    isDynamicRecord(value) &&
    isPlannerDate(value.from) &&
    isPlannerDate(value.to) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isPlannerTask) &&
    isNumber(value.more)
  );
}

/* ---------- dates ---------- */

export function plannerAddDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** 0 Sunday … 6 Saturday. */
export function plannerWeekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The Sunday that ends the (Monday-first) week of `date`. */
export function plannerWeekEnd(date: string): string {
  return plannerAddDays(date, (7 - plannerWeekday(date)) % 7);
}

/** A local calendar date `YYYY-MM-DD` of a time. */
export function plannerLocalDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function plannerMinutes(clock: string): number {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** "Still on your plate" shows on today, from 2 hours before the day ends until midnight. */
export const PLANNER_PLATE_LEAD_MINUTES = 120;

export function plannerPlateShows(now: Date, day: PlannerDayHours): boolean {
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= plannerMinutes(day.end) - PLANNER_PLATE_LEAD_MINUTES;
}

export type PlannerGreeting = "morning" | "afternoon" | "evening";

/** Morning from the day's start (or 5:00) until noon, afternoon until 18:00, evening after. */
export function plannerGreeting(now: Date): PlannerGreeting {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/* ---------- summary sentence ---------- */

export type PlannerSummaryChipKind = "events" | "habits" | "important" | "tasks";

export interface PlannerSummaryChip {
  kind: PlannerSummaryChipKind;
  count: number;
}

/**
 * The chips of "you have [2 events] [1 habit] and [2 important]…", in this order, without zeros. Taken from
 * `PlannerAgenda.counts` only, so they always match `plan_agenda`.
 */
export function plannerSummaryChips(counts: PlannerAgendaCounts): PlannerSummaryChip[] {
  const chips: PlannerSummaryChip[] = [
    { kind: "events", count: counts.events },
    { kind: "habits", count: counts.habits },
    { kind: "important", count: counts.important },
    { kind: "tasks", count: counts.tasks },
  ];
  return chips.filter((chip) => chip.count > 0);
}

/** The chips of "From yesterday you still have [1 important] and [1 task]". */
export function plannerCarryOverChips(counts: PlannerAgendaCounts): PlannerSummaryChip[] {
  const chips: PlannerSummaryChip[] = [
    { kind: "important", count: counts.overdueImportant },
    { kind: "tasks", count: counts.overdue - counts.overdueImportant },
  ];
  return chips.filter((chip) => chip.count > 0);
}

/* ---------- item cards in chat ---------- */

/** A fenced block with this language in a chat message shows live planner item cards. */
export const PLANNER_ITEMS_FENCE = "openbot-planner";
export const PLANNER_ITEMS_FENCE_LIMIT = 50;

export interface PlannerItemsBlock {
  title?: string | undefined;
  items: PlannerItemRef[];
}

export function plannerItemsFence(block: PlannerItemsBlock): string {
  const items = block.items.slice(0, PLANNER_ITEMS_FENCE_LIMIT).map(({ entity, id }) => ({ entity, id }));
  return `\`\`\`${PLANNER_ITEMS_FENCE}\n${JSON.stringify({ ...(block.title ? { title: block.title } : {}), items })}\n\`\`\``;
}

export function parsePlannerItemsBlock(code: string): PlannerItemsBlock | null {
  let value: unknown;
  try {
    value = JSON.parse(code);
  } catch {
    return null;
  }
  if (!isDynamicRecord(value) || !Array.isArray(value.items)) return null;
  const items: PlannerItemRef[] = [];
  for (const item of value.items.slice(0, PLANNER_ITEMS_FENCE_LIMIT)) {
    if (!isDynamicRecord(item) || !isOneOf(PLANNER_ENTITIES, item.entity) || !isIdentifier(item.id)) continue;
    items.push({ entity: item.entity, id: item.id });
  }
  const title = isString(value.title) ? value.title.slice(0, 200) : undefined;
  return { ...(title ? { title } : {}), items };
}

/* ---------- briefings ---------- */

export const PLANNER_BRIEFING_KINDS = ["morning", "evening", "weekly"] as const;
export type PlannerBriefingKind = (typeof PLANNER_BRIEFING_KINDS)[number];

export interface PlannerBriefingSection {
  /** "today", "overdue", "events", "done", "tomorrow", "week", "next-week". */
  key: string;
  label: string;
  count: number;
  items: PlannerItemRef[];
}

export interface PlannerBriefing {
  kind: PlannerBriefingKind;
  date: string;
  counts: PlannerAgendaCounts;
  sections: PlannerBriefingSection[];
  /** Ready to post: a short text and one item-card block per section. */
  message: string;
}

/**
 * The OpenBot routine templates the user can switch on in Today (never made on their own). Morning runs at
 * 5:00 and evening at 18:00 every day, weekly on Sunday at 17:00. "Catch up once" makes a missed run (the
 * computer slept) run once later, so morning means "after 5:00".
 */
export interface PlannerBriefingTemplate {
  kind: PlannerBriefingKind;
  name: string;
  schedule: { kind: "daily"; time: string } | { kind: "weekly"; weekday: number; time: string };
  instruction: string;
  /** Catch up once after a missed time, and post in the bot's chat (not a routine thread). */
  missedPolicy: "run-once";
  runIn: "chat";
}

/** Marks a routine as made from a briefing template; the page finds its switches by it. */
export function plannerBriefingMarker(kind: PlannerBriefingKind): string {
  return `[planner-briefing:${kind}]`;
}

export function plannerBriefingKindOf(instruction: string): PlannerBriefingKind | null {
  const match = /\[planner-briefing:(morning|evening|weekly)\]/u.exec(instruction);
  return match && isOneOf(PLANNER_BRIEFING_KINDS, match[1]) ? match[1] : null;
}

function briefingInstruction(kind: PlannerBriefingKind, what: string): string {
  return [
    `${plannerBriefingMarker(kind)} ${what}`,
    `Call the openbot tool plan_briefing with kind "${kind}" (find it with tool_search). Then reply with its "message" text as it is: its ${PLANNER_ITEMS_FENCE} blocks show as live item cards. You may add one or two short sentences of your own above it. Do not change any planner item.`,
  ].join("\n");
}

export const PLANNER_BRIEFING_TEMPLATES: readonly PlannerBriefingTemplate[] = [
  {
    kind: "morning",
    name: "Morning briefing",
    schedule: { kind: "daily", time: "05:00" },
    missedPolicy: "run-once",
    runIn: "chat",
    instruction: briefingInstruction("morning", "Morning briefing: what is on today, and what is left from before."),
  },
  {
    kind: "evening",
    name: "Evening review",
    schedule: { kind: "daily", time: "18:00" },
    missedPolicy: "run-once",
    runIn: "chat",
    instruction: briefingInstruction(
      "evening",
      "Evening review: what got done today, what is still open, and tomorrow.",
    ),
  },
  {
    kind: "weekly",
    name: "Weekly review",
    schedule: { kind: "weekly", weekday: 0, time: "17:00" },
    missedPolicy: "run-once",
    runIn: "chat",
    instruction: briefingInstruction("weekly", "Weekly review: this week's done and open tasks, and the next week."),
  },
];

export function plannerBriefingTemplate(kind: PlannerBriefingKind): PlannerBriefingTemplate {
  const found = PLANNER_BRIEFING_TEMPLATES.find((template) => template.kind === kind);
  if (!found) throw new Error(`Unknown briefing ${kind}.`);
  return found;
}

export function isPlannerBriefing(value: unknown): value is PlannerBriefing {
  return (
    isDynamicRecord(value) &&
    isOneOf(PLANNER_BRIEFING_KINDS, value.kind) &&
    isPlannerDate(value.date) &&
    isDynamicRecord(value.counts) &&
    Array.isArray(value.sections) &&
    isString(value.message)
  );
}

export function isPlannerItemsReply(value: unknown): value is (PlannerItem | null)[] {
  return Array.isArray(value) && value.every((item) => item === null || isPlannerItem(item));
}

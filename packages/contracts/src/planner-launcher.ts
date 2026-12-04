/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the shapes and pure rules of the floating
 * launcher (lab RE-woday/REPORT.md §2a, §3 #1–#3, #13, #15, §6 row 6). The main process (hotkey, window, focus),
 * the launcher window (tabs, capture line, Esc order) and the `open_launcher` agent tool share them.
 */

import type { PlannerDue, PlannerEntity, PlannerOp } from "./planner";
import { type PlannerQuickToken, parsePlannerQuickAdd } from "./planner-quick-add";
import { isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

/** The launcher's tabs, in order (Tab / ⇧Tab step through them). */
export const LAUNCHER_TABS = ["search", "today", "tasks", "events", "calendar", "notes", "ask"] as const;
export type LauncherTab = (typeof LAUNCHER_TABS)[number];

export function isLauncherTab(value: unknown): value is LauncherTab {
  return isOneOf(LAUNCHER_TABS, value);
}

/** The next tab after `tab` (`step` 1) or before it (`step` -1), wrapping around. */
export function launcherStepTab(tab: LauncherTab, step: 1 | -1): LauncherTab {
  const index = LAUNCHER_TABS.indexOf(tab);
  return LAUNCHER_TABS[(index + step + LAUNCHER_TABS.length) % LAUNCHER_TABS.length] ?? "search";
}

/** How the launcher was opened. Only the hotkey (the user's own key press) may take the keyboard focus. */
export const LAUNCHER_TRIGGERS = ["hotkey", "agent", "app"] as const;
export type LauncherTrigger = (typeof LAUNCHER_TRIGGERS)[number];

export function launcherTakesFocus(trigger: LauncherTrigger): boolean {
  return trigger === "hotkey";
}

export interface LauncherOpenInput {
  tab?: LauncherTab | undefined;
  query?: string | undefined;
}

/** Sent to the launcher window each time it shows. */
export interface LauncherShown {
  /** Grows with each show, so a late event for an older show is ignored. */
  seq: number;
  tab: LauncherTab;
  query: string;
  /** True when the window has the keyboard (opened with the hotkey). */
  focused: boolean;
  trigger: LauncherTrigger;
  /** When the hotkey (or the tool) asked, in ms since the epoch (`performance.timeOrigin + now`). */
  requestedAt: number;
  /**
   * Fork 194: the tallest the window may grow on this screen (from where it opened to the bottom of the work
   * area), so the panel fits its body and an open menu inside it instead of being cut off by the window.
   */
  maxHeight?: number | undefined;
}

export function isLauncherShown(value: unknown): value is LauncherShown {
  return (
    isDynamicRecord(value) &&
    isNumber(value.seq) &&
    isLauncherTab(value.tab) &&
    isString(value.query) &&
    typeof value.focused === "boolean" &&
    isOneOf(LAUNCHER_TRIGGERS, value.trigger) &&
    isNumber(value.requestedAt) &&
    (value.maxHeight === undefined || isNumber(value.maxHeight))
  );
}

/** Esc closes, in order: an open picker, then the actions list, then the panel (Woday's docs). */
export type LauncherEscapeLayer = "picker" | "actions" | "panel";

export function launcherEscapeLayer(state: { picker: boolean; actions: boolean }): LauncherEscapeLayer {
  if (state.picker) return "picker";
  if (state.actions) return "actions";
  return "panel";
}

/** What opening a row does: the main window comes forward on that item. */
export type LauncherOpenItem =
  | { kind: "task" | "note"; id: string }
  | { kind: "event"; id: string; date: string }
  | { kind: "day"; date: string }
  | { kind: "page"; page: "today" | "planner-tasks" | "calendar" | "notes" }
  | { kind: "agent"; agentId: string }
  | { kind: "message"; agentId: string; messageId: string }
  | { kind: "channel"; channelId: string }
  | { kind: "routine"; agentId: string; routineId: string; name: string }
  | { kind: "thread"; agentId: string; agentTaskId: string }
  | { kind: "search-action"; id: string };

const ID = /^[\w.:@/-]{1,200}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const id = (value: unknown): value is string => isString(value) && ID.test(value);

export function isLauncherOpenItem(value: unknown): value is LauncherOpenItem {
  if (!isDynamicRecord(value) || !isString(value.kind)) return false;
  switch (value.kind) {
    case "task":
    case "note":
      return id(value.id);
    case "event":
      return id(value.id) && isString(value.date) && DATE.test(value.date);
    case "day":
      return isString(value.date) && DATE.test(value.date);
    case "page":
      return isOneOf(["today", "planner-tasks", "calendar", "notes"] as const, value.page);
    case "agent":
      return id(value.agentId);
    case "message":
      return id(value.agentId) && id(value.messageId);
    case "channel":
      return id(value.channelId);
    case "routine":
      return id(value.agentId) && id(value.routineId) && isString(value.name) && value.name.length <= 300;
    case "thread":
      return id(value.agentId) && id(value.agentTaskId);
    case "search-action":
      return id(value.id);
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ capture line */

/** The capture line's placeholder per tab (Woday: "Add a task for today…", "Add a task for this day…"). */
export type LauncherCaptureKind = "search" | "task-today" | "task" | "event" | "task-day" | "note" | "ask";

export function launcherCaptureKind(tab: LauncherTab): LauncherCaptureKind {
  switch (tab) {
    case "today":
      return "task-today";
    case "tasks":
      return "task";
    case "events":
      return "event";
    case "calendar":
      return "task-day";
    case "notes":
      return "note";
    case "ask":
      return "ask";
    default:
      return "search";
  }
}

export interface LauncherCapture {
  entity: Exclude<PlannerEntity, "view">;
  title: string;
  op: PlannerOp;
  /** The day the new item lands on, when it has one (the row to show it in). */
  date?: string | undefined;
}

export interface LauncherCaptureInput {
  tab: LauncherTab;
  text: string;
  /** Today in the user's zone. */
  today: string;
  /** The picked day of the Events and Calendar tabs. */
  day: string;
}

function addMinutes(dateTime: string, minutes: number): string {
  const [date = "", clock = "00:00"] = dateTime.split("T");
  const [hours = 0, mins = 0] = clock.split(":").map(Number);
  const total = Math.min(hours * 60 + mins + minutes, 23 * 60 + 59);
  return `${date}T${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * What Return on a capture tab makes, read by the `/task` parser (`@date`, `#tag`, `!priority`, a date or time
 * at the end). The tab gives the default day: Today → today, Calendar → the picked day (a typed date wins),
 * Tasks → none (the Inbox). Events: a time makes a 1-hour event on the day, no time an all-day event. Notes: the
 * whole line is the title. Search and Ask make nothing. Every item is the launcher's (`source: "launcher"`).
 */
export function launcherCapture(input: LauncherCaptureInput): LauncherCapture | null {
  const text = input.text.trim();
  if (text === "" || input.tab === "search" || input.tab === "ask") return null;
  if (input.tab === "notes") {
    const title = text.slice(0, 300);
    return { entity: "note", title, op: { kind: "create", entity: "note", item: { title, source: "launcher" } } };
  }
  const parsed = parsePlannerQuickAdd(text, { today: input.today });
  const title = (parsed.title || text).slice(0, 500);
  // The parser puts a lone time on today; on these tabs it belongs to the tab's own day.
  const typedDate = parsed.tokens.some((token) => token.kind === "date");
  if (input.tab === "events") {
    const date = (typedDate ? parsed.due?.date : undefined) ?? input.day;
    const time = parsed.due?.time;
    const start = `${date}T${time ?? "00:00"}`;
    const end = time ? addMinutes(start, 60) : `${date}T23:59`;
    return {
      entity: "event",
      title,
      date,
      op: {
        kind: "create",
        entity: "event",
        item: { title, start, end, allDay: time === undefined, source: "launcher" },
      },
    };
  }
  const fallback: PlannerDue | undefined =
    input.tab === "today" ? { date: input.today } : input.tab === "calendar" ? { date: input.day } : undefined;
  const due: PlannerDue | undefined =
    typedDate && (parsed.due?.date !== undefined || parsed.due?.period !== undefined)
      ? parsed.due
      : parsed.due?.time !== undefined && fallback
        ? { ...fallback, time: parsed.due.time }
        : (parsed.due ?? fallback);
  return {
    entity: "task",
    title,
    ...(due?.date ? { date: due.date } : {}),
    op: {
      kind: "create",
      entity: "task",
      item: {
        title,
        source: "launcher",
        tags: parsed.tags,
        ...(due ? { due } : {}),
        ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
        ...(due === undefined ? { status: "inbox" as const } : {}),
      },
    },
  };
}

/** The tokens the capture line shows as chips while typing (REPORT §3 #13: a date word gets its chip at once). */
export function launcherCaptureTokens(tab: LauncherTab, text: string, today: string): PlannerQuickToken[] {
  if (tab === "search" || tab === "ask" || tab === "notes") return [];
  return parsePlannerQuickAdd(text, { today }).tokens.filter((token) => token.kind !== "assignee");
}

/** The picker a symbol right before the caret opens (`@` dates, `#` tags, `!` priority), and its filter text. */
export interface LauncherPickerQuery {
  kind: "date" | "tag" | "priority";
  /** Where the symbol stands. */
  start: number;
  /** What was typed after it. */
  filter: string;
}

export function launcherPickerQuery(text: string, caret: number): LauncherPickerQuery | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)([@#!])([^\s@#!]*)$/u.exec(before);
  if (!match) return null;
  const symbol = match[2];
  const filter = match[3] ?? "";
  const start = before.length - filter.length - 1;
  const kind = symbol === "@" ? "date" : symbol === "#" ? "tag" : "priority";
  return { kind, start, filter };
}

/** Replace the picker's `symbol + filter` with the picked token and a space; returns the new text and caret. */
export function launcherApplyPick(
  text: string,
  query: LauncherPickerQuery,
  token: string,
): { text: string; caret: number } {
  const end = query.start + 1 + query.filter.length;
  const rest = text.slice(end).replace(/^\s*/u, "");
  const inserted = `${token} `;
  return { text: `${text.slice(0, query.start)}${inserted}${rest}`, caret: query.start + inserted.length };
}

/* ------------------------------------------------------------------ hotkey */

/** A key chord for a global hotkey: the `code` of the key plus modifiers (like the app's own shortcuts). */
export interface LauncherHotkey {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  code: string;
}

export const DEFAULT_LAUNCHER_HOTKEY: LauncherHotkey = {
  ctrl: false,
  alt: true,
  shift: false,
  meta: false,
  code: "Space",
};

export interface LauncherPreference {
  /** The user's switch (Settings › General › Planner › Quick launcher). */
  enabled: boolean;
  hotkey: LauncherHotkey;
  /** Settings › General › Planner (preview) is on: the launcher is a planner surface, off with it. */
  plannerPreview: boolean;
  /** The user kept the hotkey although another app may use it. */
  allowConflict: boolean;
}

export const DEFAULT_LAUNCHER_PREFERENCE: LauncherPreference = {
  enabled: true,
  hotkey: DEFAULT_LAUNCHER_HOTKEY,
  plannerPreview: false,
  allowConflict: false,
};

const KEY_NAMES: Readonly<Record<string, string>> = {
  Space: "Space",
  Enter: "Return",
  Tab: "Tab",
  Backspace: "Backspace",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
};

function keyName(code: string): string | null {
  if (/^Key[A-Z]$/u.test(code)) return code.slice(3);
  if (/^Digit\d$/u.test(code)) return code.slice(5);
  if (/^F([1-9]|1\d|2[0-4])$/u.test(code)) return code;
  return KEY_NAMES[code] ?? null;
}

/** A global hotkey needs a modifier other than Shift (a function key alone is fine), and a key Electron knows. */
export function isLauncherHotkey(value: unknown): value is LauncherHotkey {
  if (!isDynamicRecord(value) || !isString(value.code)) return false;
  const flags = [value.ctrl, value.alt, value.shift, value.meta];
  if (!flags.every((flag) => typeof flag === "boolean")) return false;
  if (keyName(value.code) === null) return false;
  return value.ctrl === true || value.alt === true || value.meta === true || /^F\d+$/u.test(value.code);
}

/** A change to the launcher's settings (Settings › General › Planner). */
export type LauncherConfigureInput = { [Key in keyof LauncherPreference]?: LauncherPreference[Key] | undefined };

export function isLauncherPreference(value: unknown): value is LauncherPreference {
  return (
    isDynamicRecord(value) &&
    typeof value.enabled === "boolean" &&
    isLauncherHotkey(value.hotkey) &&
    typeof value.plannerPreview === "boolean" &&
    typeof value.allowConflict === "boolean"
  );
}

/** The Electron accelerator of a hotkey ("Alt+Space", "Command+Shift+K"). */
export function launcherAccelerator(hotkey: LauncherHotkey): string {
  const parts: string[] = [];
  if (hotkey.meta) parts.push("Command");
  if (hotkey.ctrl) parts.push("Control");
  if (hotkey.alt) parts.push("Alt");
  if (hotkey.shift) parts.push("Shift");
  parts.push(keyName(hotkey.code) ?? hotkey.code);
  return parts.join("+");
}

/** How a hotkey reads: "⌥Space" on a Mac, "Alt+Space" elsewhere. */
export function launcherHotkeyText(hotkey: LauncherHotkey, mac: boolean): string {
  const key = keyName(hotkey.code) ?? hotkey.code;
  if (!mac) return launcherAccelerator(hotkey).replace("Command", "Super").replace("Control", "Ctrl");
  return `${hotkey.ctrl ? "⌃" : ""}${hotkey.alt ? "⌥" : ""}${hotkey.shift ? "⇧" : ""}${hotkey.meta ? "⌘" : ""}${
    key === "Return" ? "↩" : key.length === 1 ? key.toUpperCase() : key
  }`;
}

export function sameLauncherHotkey(left: LauncherHotkey, right: LauncherHotkey): boolean {
  return (
    left.code === right.code &&
    left.ctrl === right.ctrl &&
    left.alt === right.alt &&
    left.shift === right.shift &&
    left.meta === right.meta
  );
}

/** Who else may answer the same keys. */
export interface LauncherHotkeyConflict {
  source: "system" | "app" | "openbot";
  /** "Spotlight", "Alfred", "Global search"… */
  name: string;
  /** For an app whose own setting could not be read: it uses these keys by default. */
  likely?: boolean | undefined;
}

export interface LauncherHotkeyStatus {
  hotkey: LauncherHotkey;
  accelerator: string;
  enabled: boolean;
  plannerPreview: boolean;
  allowConflict: boolean;
  /** The hotkey is registered with the system now. */
  registered: boolean;
  conflicts: LauncherHotkeyConflict[];
  /** Registering failed although no known conflict was found: another app holds the keys. */
  refused: boolean;
}

function isConflict(value: unknown): value is LauncherHotkeyConflict {
  return (
    isDynamicRecord(value) &&
    isOneOf(["system", "app", "openbot"] as const, value.source) &&
    isString(value.name) &&
    (value.likely === undefined || typeof value.likely === "boolean")
  );
}

export function isLauncherHotkeyStatus(value: unknown): value is LauncherHotkeyStatus {
  return (
    isDynamicRecord(value) &&
    isLauncherHotkey(value.hotkey) &&
    isString(value.accelerator) &&
    typeof value.enabled === "boolean" &&
    typeof value.plannerPreview === "boolean" &&
    typeof value.allowConflict === "boolean" &&
    typeof value.registered === "boolean" &&
    Array.isArray(value.conflicts) &&
    value.conflicts.every(isConflict) &&
    typeof value.refused === "boolean"
  );
}

/* ------------------------------------------------------------------ Ask */

export interface LauncherAskInput {
  question: string;
  /** The bot to ask; without it, the best fit (the `/task` auto-assign matcher). */
  agentId?: string | undefined;
}

export interface LauncherBotPick {
  agentId: string;
  name: string;
  /** Why this bot: "best fit: video, export" or "you picked it". */
  reason: string;
  auto: boolean;
}

export function isLauncherBotPick(value: unknown): value is LauncherBotPick {
  return (
    isDynamicRecord(value) &&
    isString(value.agentId) &&
    isString(value.name) &&
    isString(value.reason) &&
    typeof value.auto === "boolean"
  );
}

export interface LauncherAskStarted extends LauncherBotPick {
  askId: string;
  agentTaskId: string;
}

export function isLauncherAskStarted(value: unknown): value is LauncherAskStarted {
  return isLauncherBotPick(value) && isDynamicRecord(value) && isString(value.askId) && isString(value.agentTaskId);
}

export interface LauncherAskAnswer {
  askId: string;
  status: "completed" | "failed";
  /** The bot's answer (Markdown; ```openbot-planner blocks show as live item rows). */
  text: string;
}

export function isLauncherAskAnswer(value: unknown): value is LauncherAskAnswer {
  return (
    isDynamicRecord(value) &&
    isString(value.askId) &&
    isOneOf(["completed", "failed"] as const, value.status) &&
    isString(value.text)
  );
}

/** The marker that starts an Ask brief (the side thread's first message). */
export const LAUNCHER_ASK_MARKER = "[Launcher ask]";

/* ------------------------------------------------------------------ panel geometry */

export const LAUNCHER_PANEL_WIDTH = 640;
/** Room around the panel inside the transparent window, for its shadow. */
export const LAUNCHER_WINDOW_MARGIN = 24;
export const LAUNCHER_MIN_HEIGHT = 120;
export const LAUNCHER_MAX_HEIGHT = 640;

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The window on the screen the pointer is on: centred, a fifth down the work area (like Spotlight). */
export function launcherWindowBounds(workArea: Area, height: number): Area {
  const width = Math.min(LAUNCHER_PANEL_WIDTH + LAUNCHER_WINDOW_MARGIN * 2, workArea.width);
  const clamped = Math.round(
    Math.min(Math.max(height, LAUNCHER_MIN_HEIGHT), LAUNCHER_MAX_HEIGHT, Math.max(workArea.height - 40, 80)),
  );
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + Math.min(workArea.height * 0.18, Math.max(0, workArea.height - clamped))),
    width,
    height: clamped,
  };
}

/*
 * Fork (docs/fork/FEATURES.md, "The launcher reads on any background", fork #194): the window follows the page's
 * height without clipping or jumping.
 * - A picker, the ⌘Return actions and the Ask bot menu hang below the line. While one is open the window grows by
 *   LAUNCHER_MENU_ROOM first, so the menu opens downward inside it: never flipped up over the tabs and never cut by
 *   the window's edge. A longer menu scrolls (LAUNCHER_MENU_MAX_HEIGHT).
 * - The window's top stays where it opened (the panel never jumps); it grows down at most to the bottom of the work
 *   area of its own screen, and the page gets that limit (`LauncherShown.maxHeight`) to fit its body inside.
 */
export const LAUNCHER_MENU_MAX_HEIGHT = 280;
export const LAUNCHER_MENU_ROOM = LAUNCHER_MENU_MAX_HEIGHT + 20;

/** The window height the page asks for: the panel, the clear margin for its shadow, and room for an open menu. */
export function launcherWindowHeight(panelHeight: number, menuOpen: boolean): number {
  return Math.ceil(panelHeight + LAUNCHER_WINDOW_MARGIN * 2 + (menuOpen ? LAUNCHER_MENU_ROOM : 0));
}

/** The tallest the window may be with its top at `top` on a screen with this work area. */
export function launcherMaxHeight(top: number, workArea: Area): number {
  return Math.round(Math.max(LAUNCHER_MIN_HEIGHT, Math.min(LAUNCHER_MAX_HEIGHT, workArea.y + workArea.height - top)));
}

/** The window's bounds for a height the page asks for: same place, the height clamped to its screen. */
export function launcherResizedBounds(current: Area, workArea: Area, height: number): Area {
  const fitted = Math.round(Math.min(Math.max(height, LAUNCHER_MIN_HEIGHT), launcherMaxHeight(current.y, workArea)));
  return { ...current, height: fitted };
}

/** Fork 194: the bot the Ask tab will ask, named the same in the menu's button, the hint and the line's placeholder. */
export interface LauncherAskTarget {
  /** True for "Best fit" (no bot picked in the menu). */
  auto: boolean;
  /** The bot by name: the picked one, or the best fit for the typed question once it is known; null: not yet. */
  name: string | null;
}

export function launcherAskTarget(input: {
  /** The bot picked in the menu (its name; null or "" when none is picked or it is gone). */
  chosen: string | null;
  /** The best fit the backend found for `question`. */
  autoPick: string | null;
  question: string;
}): LauncherAskTarget {
  if (input.chosen) return { auto: false, name: input.chosen };
  // A pick for an older question (the line was cleared) names no one.
  return { auto: true, name: input.question.trim() !== "" && input.autoPick ? input.autoPick : null };
}

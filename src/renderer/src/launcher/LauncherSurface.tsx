// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher window's page (lab RE-woday
// REPORT.md §2a, §3 #1–#3, #13, #15).
// - Tabs: Search · Today · Tasks · Events · Calendar · Notes · Ask. Tab / ⇧Tab step through them from the line.
// - Each tab has its own capture line; Return adds the item (the `/task` parser reads `@date #tag !priority`),
//   or, with an empty line, opens the highlighted row. `@`, `#` and `!` open their pickers.
// - ⌘Return shows the highlighted row's actions. Esc closes the picker, then the actions, then the panel.
// - Opening anything brings the main window forward on it (`launcher.openItem`).
// - Ask sends the question to a bot (the best fit by default) and shows its answer with live item rows.
// The keyboard stays in the capture line the whole time; rows are highlighted, not focused.

import type { PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import { isPlannerChangedEvent } from "@openbot/contracts/planner";
import {
  isLauncherTab,
  LAUNCHER_MAX_HEIGHT,
  LAUNCHER_TABS,
  type LauncherAskAnswer,
  type LauncherBotPick,
  type LauncherOpenItem,
  type LauncherPickerQuery,
  type LauncherShown,
  type LauncherTab,
  launcherApplyPick,
  launcherAskTarget,
  launcherCapture,
  launcherCaptureKind,
  launcherCaptureTokens,
  launcherEscapeLayer,
  launcherPickerQuery,
  launcherStepTab,
  launcherWindowHeight,
} from "@openbot/contracts/planner-launcher";
import { parsePlannerQuickAdd } from "@openbot/contracts/planner-quick-add";
import { plannerAddDays, plannerLocalDate, plannerWeekday } from "@openbot/contracts/planner-today";
import type { AppTextKey } from "@openbot/i18n";
import {
  Button,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  DropdownMenu,
  File as FileIcon,
  Hash,
  ListTodo,
  Search,
  Sparkles,
  StickyNote,
  Sun,
} from "@openbot/ui";
import {
  createGlobalSearchModel,
  GLOBAL_SEARCH_SECTION_LABEL,
  type GlobalSearchResult,
  messagePreview,
} from "@openbot/ui/components/global-search-model";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { DayStrip } from "@openbot/ui/features/planner/DayStrip";
import { LauncherCapture, LauncherPanel } from "@openbot/ui/features/planner/launcher/LauncherPanel";
import {
  LauncherAskHint,
  LauncherCheck,
  LauncherHighlight,
  LauncherIcon,
  LauncherMenu,
  type LauncherMenuItem,
  LauncherMonth,
  LauncherRow,
  LauncherSection,
} from "@openbot/ui/features/planner/launcher/LauncherRows";
import { launcherEnter, launcherExit } from "@openbot/ui/features/planner/launcher/launcher-motion";
import { PRIORITY_LABEL } from "@openbot/ui/features/planner/planner-tasks-model";
import { FadeToast } from "@openbot/ui/planner-motion/FadeToast";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  flush,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { onScopedAgentEvent } from "../agent-event-hub";
import { playTaskCompletionSound } from "../completion-sound";
import { registerPlannerItemCards } from "../features/planner/planner-item-cards";
import {
  calendarDay,
  eventRowOf,
  hitRowOf,
  type LauncherGroup,
  type LauncherLabels,
  type LauncherMonthData,
  type LauncherPlannerPort,
  type LauncherRowData,
  loadEvents,
  loadMonth,
  loadNotes,
  loadPlannerHits,
  loadTasks,
  loadToday,
  markedDays,
  moreRowOf,
  noteRowOf,
  openItemOf,
  PLANNER_TABS,
  taskRowOf,
} from "./launcher-data";
import { LauncherMenuRoom } from "./launcher-menu-room";
import { createLauncherSearchSources, launcherSearchItem } from "./launcher-search";

const TAB_LABEL = {
  search: "app.launcher.tab.search",
  today: "app.launcher.tab.today",
  tasks: "app.launcher.tab.tasks",
  events: "app.launcher.tab.events",
  calendar: "app.launcher.tab.calendar",
  notes: "app.launcher.tab.notes",
  ask: "app.launcher.tab.ask",
} as const satisfies Record<LauncherTab, AppTextKey>;

const PLACEHOLDER = {
  search: "app.launcher.placeholder.search",
  "task-today": "app.launcher.placeholder.today",
  task: "app.launcher.placeholder.tasks",
  event: "app.launcher.placeholder.events",
  "task-day": "app.launcher.placeholder.calendar",
  note: "app.launcher.placeholder.notes",
  ask: "app.launcher.placeholder.ask",
} as const satisfies Record<ReturnType<typeof launcherCaptureKind>, AppTextKey>;

const TAB_ICON: Record<LauncherTab, () => JSX.Element> = {
  search: () => <Search />,
  today: () => <Sun />,
  tasks: () => <ListTodo />,
  events: () => <CalendarClock />,
  calendar: () => <CalendarDays />,
  notes: () => <StickyNote />,
  ask: () => <Sparkles />,
};

const DATE_WORDS = [
  { token: "today", label: "app.planner.tasks.move.today" },
  { token: "tomorrow", label: "app.planner.tasks.move.tomorrow" },
  { token: "next week", label: "app.planner.tasks.move.nextWeek" },
  { token: "this week", label: "app.planner.tasks.move.thisWeek" },
  { token: "someday", label: "app.planner.tasks.move.someday" },
] as const satisfies readonly { token: string; label: AppTextKey }[];
const WEEKDAY_TOKENS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const PRIORITY_TOKENS = [
  { token: "!high", priority: 3 },
  { token: "!medium", priority: 2 },
  { token: "!low", priority: 1 },
] as const;

/** Fork 194: how long a menu that asked for room waits for the window to have grown (one or two frames). */
const ROOM_WAIT_MS = 150;
/** Fork 194: the window shrinks back after a closed menu's exit has played (menu-motion's 150 ms). */
const ROOM_RELEASE_MS = 180;
const RELOAD_DEBOUNCE_MS = 120;
const BOT_PICK_DEBOUNCE_MS = 200;
/** The reads run in the main process; the panel's enter runs on the compositor, so they start right away. */
const PREFETCH_DELAY_MS = 0;
const PREFETCH_TABS: readonly LauncherTab[] = ["today", "tasks", "events", "calendar", "notes"];

interface AskState {
  phase: "idle" | "asking" | "answered" | "failed";
  question: string;
  bot: string;
  /** The bot's side thread, once the question went out. */
  agentId: string | null;
  agentTaskId: string | null;
  text: string;
}

const IDLE_ASK: AskState = { phase: "idle", question: "", bot: "", agentId: null, agentTaskId: null, text: "" };

interface Toast {
  title: string;
  item: string;
  changeId: string;
  open: LauncherOpenItem | null;
}

interface Timing {
  seq: number;
  trigger: string;
  requestedAt: number;
  receivedAt: number;
  firstFrameAt: number | null;
  settledAt: number | null;
}

declare global {
  interface Window {
    /** The last opens' timings (hotkey → first frame → settled), for the test copy's measurements. */
    __openbotLauncherTimings?: Timing[];
  }
}

const nowEpoch = () => performance.timeOrigin + performance.now();

/** Fork 194: the bot menu's check (the planner menus' radio mark). */
function BotMark(props: { on: boolean }) {
  return (
    <span class="ui-menu-check" data-checked={props.on ? "" : undefined} aria-hidden="true">
      <Show when={props.on}>
        <Check />
      </Show>
    </span>
  );
}

function dateOf(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

export function LauncherSurface() {
  const { t, format } = useText();
  const api = window.openbot;
  const [panelState, setPanelState] = createSignal<"open" | "closed">("closed");
  const [tab, setTab] = createSignal<LauncherTab>("search");
  const [query, setQuery] = createSignal("");
  const [caret, setCaret] = createSignal(0);
  const [today, setToday] = createSignal(plannerLocalDate(new Date()));
  const [day, setDay] = createSignal(plannerLocalDate(new Date()));
  const [month, setMonth] = createSignal(plannerLocalDate(new Date()).slice(0, 7));
  const [active, setActive] = createSignal(0);
  const [groups, setGroups] = createSignal<Partial<Record<LauncherTab, LauncherGroup[]>>>({});
  const [hits, setHits] = createSignal<LauncherGroup[]>([]);
  const [monthData, setMonthData] = createSignal<LauncherMonthData | null>(null);
  const [actionsOpen, setActionsOpen] = createSignal(false);
  const [actionIndex, setActionIndex] = createSignal(0);
  const [pickerClosedAt, setPickerClosedAt] = createSignal<string | null>(null);
  const [pickerIndex, setPickerIndex] = createSignal(0);
  const [toast, setToast] = createSignal<Toast | null>(null);
  const [ask, setAsk] = createSignal<AskState>(IDLE_ASK);
  const [botChoice, setBotChoice] = createSignal<string | null>(null);
  const [autoBot, setAutoBot] = createSignal<LauncherBotPick | null>(null);
  const [knownTags, setKnownTags] = createSignal<string[]>([]);
  const [focused, setFocused] = createSignal(false);
  const [doneIds, setDoneIds] = createSignal<ReadonlySet<string>>(new Set());
  // Fork 194: the Ask bot menu is opened through here (pointer or ⌘Return), and every menu opens only once the
  // window has grown to hold it (`menuRoom`), so it never flips up over the tabs or gets cut by the window.
  const [botMenuWanted, setBotMenuWanted] = createSignal(false);
  const [menuRoom, setMenuRoom] = createSignal(false);
  const [maxHeight, setMaxHeight] = createSignal(LAUNCHER_MAX_HEIGHT);
  let input: HTMLInputElement | undefined;
  let mirror: HTMLDivElement | undefined;
  let panel: HTMLDivElement | undefined;
  let seq = 0;
  let askId: string | null = null;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  let botTimer: ReturnType<typeof setTimeout> | undefined;
  let tagsLoaded = false;
  const loads = new Map<string, number>();

  registerPlannerItemCards();
  window.__openbotLauncherTimings = [];

  const open = () => panelState() === "open";
  const search = createLauncherSearchSources(open, query);
  const searchModel = createGlobalSearchModel(
    search.sources,
    () => "all",
    () => (tab() === "search" ? query() : ""),
  );

  const labels = (): LauncherLabels => ({
    events: t("app.launcher.section.events"),
    overdue: t("app.launcher.section.overdue"),
    today: t("app.launcher.section.today"),
    next: t("app.launcher.section.next"),
    inbox: t("app.launcher.section.inbox"),
    recent: t("app.launcher.section.recent"),
    planner: t("app.launcher.section.planner"),
    allTasks: t("app.launcher.allTasks"),
    allDay: t("app.launcher.openDay"),
    emptyToday: t("app.launcher.empty.today"),
    emptyTasks: t("app.launcher.empty.tasks"),
    emptyDay: t("app.launcher.empty.day"),
    emptyNotes: t("app.launcher.empty.notes"),
    day: (date) =>
      date === today()
        ? t("app.launcher.section.today")
        : format.date(dateOf(date), { weekday: "long", month: "long", day: "numeric" }),
  });

  const port: LauncherPlannerPort = {
    agenda: (query) => api.planner.agenda(query),
    listTasks: (query) => api.planner.listTasks(query),
    listEvents: (query) => api.planner.listEvents(query),
    calendar: (query) => api.planner.calendar(query),
    search: (query) => api.planner.search(query),
    recentNotes: () => api.launcher.recentNotes(),
  };

  /** Loads a tab's rows; a newer load of the same tab wins. */
  /** Tabs whose rows are older than the last planner change (read again when they show). */
  const stale = new Set<LauncherTab>(PLANNER_TABS);
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined;
  /** After the enter has played, the other tabs load too, so a tab switch never shows an empty card. */
  const prefetch = () => {
    if (prefetchTimer) clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      for (const which of PREFETCH_TABS) if (stale.has(which) && which !== tab()) load(which);
    }, PREFETCH_DELAY_MS);
  };
  const load = (which: LauncherTab) => {
    stale.delete(which);
    const id = (loads.get(which) ?? 0) + 1;
    loads.set(which, id);
    const current = () => loads.get(which) === id;
    const put = (list: LauncherGroup[]) => {
      if (current()) setGroups((all) => ({ ...all, [which]: list }));
    };
    const fail = () => undefined;
    if (which === "today") void loadToday(port, today(), labels()).then(put, fail);
    else if (which === "tasks") void loadTasks(port, today(), labels()).then(put, fail);
    else if (which === "events") void loadEvents(port, day(), labels()).then(put, fail);
    else if (which === "notes") void loadNotes(port, labels()).then(put, fail);
    else if (which === "calendar")
      void loadMonth(port, month()).then((data) => {
        if (current()) setMonthData(data);
      }, fail);
    else if (which === "search")
      void loadPlannerHits(port, query(), labels()).then((list) => current() && setHits(list), fail);
  };

  const groupsFor = (which: LauncherTab): LauncherGroup[] => {
    if (which === "calendar") {
      const data = monthData();
      return data ? calendarDay(data, day(), labels()) : [];
    }
    if (which === "search") return hits();
    if (which === "ask") return [];
    return groups()[which] ?? [];
  };

  /** The Search tab's ⌘K sections after the planner hits. */
  const searchSections = createMemo(() => (tab() === "search" ? searchModel.sections() : []));

  type Selectable = { kind: "row"; row: LauncherRowData } | { kind: "search"; result: GlobalSearchResult };
  const selectable = createMemo((): Selectable[] => {
    const which = tab();
    const rows: Selectable[] = groupsFor(which).flatMap((group) =>
      group.rows.map((row): Selectable => ({ kind: "row", row })),
    );
    if (which === "search")
      for (const section of searchSections()) for (const result of section.items) rows.push({ kind: "search", result });
    return rows;
  });

  createEffect(
    () => selectable().length,
    (count) => {
      if (active() >= count) setActive(Math.max(0, count - 1));
    },
  );

  const tokens = createMemo(() => launcherCaptureTokens(tab(), query(), today()));
  const pickerQuery = createMemo((): LauncherPickerQuery | null => {
    const which = tab();
    if (which === "search" || which === "ask" || which === "notes") return null;
    const found = launcherPickerQuery(query(), caret());
    if (!found) return null;
    return pickerClosedAt() === `${found.start}:${found.kind}` ? null : found;
  });

  const pickerItems = createMemo((): LauncherMenuItem[] => {
    const found = pickerQuery();
    if (!found) return [];
    const filter = found.filter.toLowerCase();
    if (found.kind === "date") {
      const base = today();
      const words = [
        ...DATE_WORDS.map((word) => ({ token: word.token, label: t(word.label) })),
        ...WEEKDAY_TOKENS.map((weekday, index) => {
          const ahead = (index + 1 - plannerWeekday(base) + 7) % 7;
          return {
            token: weekday,
            label: format.date(dateOf(plannerAddDays(base, ahead)), { weekday: "long" }),
          };
        }),
      ];
      return words
        .filter((word) => filter === "" || word.token.startsWith(filter) || word.label.toLowerCase().startsWith(filter))
        .map((word) => {
          const due = parsePlannerQuickAdd(`x @${word.token}`, { today: base }).due;
          return {
            id: `@${word.token}`,
            label: word.label,
            detail: due?.date
              ? format.date(dateOf(due.date), { weekday: "short", month: "short", day: "numeric" })
              : undefined,
          };
        });
    }
    if (found.kind === "priority")
      return PRIORITY_TOKENS.filter((entry) => entry.token.slice(1).startsWith(filter)).map((entry) => ({
        id: entry.token,
        label: t(PRIORITY_LABEL[entry.priority]),
        detail: entry.token,
      }));
    const tags = knownTags().filter((tag) => tag.toLowerCase().startsWith(filter));
    const items: LauncherMenuItem[] = tags.slice(0, 8).map((tag) => ({ id: `#${tag}`, label: `#${tag}` }));
    if (filter !== "" && !tags.some((tag) => tag.toLowerCase() === filter))
      items.push({ id: `#${found.filter}`, label: t("app.launcher.picker.newTag", { tag: found.filter }) });
    return items;
  });
  const pickerOpen = () => pickerItems().length > 0;
  const menuWanted = () => actionsOpen() || pickerOpen() || botMenuWanted();

  createEffect(pickerQuery, (found) => {
    setPickerIndex(0);
    if (found?.kind === "tag" && !tagsLoaded) {
      tagsLoaded = true;
      void api.planner.listTasks({ limit: 200 }).then((page) => {
        const counts = new Map<string, number>();
        for (const task of page.tasks) for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        setKnownTags([...counts].sort((left, right) => right[1] - left[1]).map(([tag]) => tag));
      });
    }
  });

  /* ---------------------------------------------------------------- open, close */

  const reportHeight = (room: boolean = menuWanted() || menuRoom()): Promise<number> => {
    if (!panel) return Promise.resolve(0);
    const height = launcherWindowHeight(panel.offsetHeight, room);
    return api.launcher.setHeight(height).then(
      () => height,
      () => height,
    );
  };

  /** Fork 194: resolves once the window is as tall as asked (or as tall as its screen lets it be). */
  const viewportReaches = (height: number) =>
    new Promise<void>((done) => {
      const target = Math.min(height, maxHeight()) - 1;
      const started = performance.now();
      const check = () => {
        if (window.innerHeight >= target || performance.now() - started > ROOM_WAIT_MS) done();
        else requestAnimationFrame(check);
      };
      check();
    });

  const room = new LauncherMenuRoom({
    grow: (withRoom) => reportHeight(withRoom),
    settle: viewportReaches,
    ready: setMenuRoom,
    releaseMs: ROOM_RELEASE_MS,
  });
  createEffect(menuWanted, (wanted) => room.want(wanted));

  const focusInput = () => {
    if (!focused()) return;
    input?.focus({ preventScroll: true });
  };

  const show = (shown: LauncherShown) => {
    const receivedAt = nowEpoch();
    const again = shown.seq === seq && open();
    seq = shown.seq;
    setFocused(shown.focused);
    if (shown.maxHeight) setMaxHeight(shown.maxHeight);
    if (again) {
      // The hotkey on a launcher an agent opened: it has the keyboard now.
      queueMicrotask(focusInput);
      return;
    }
    const wasOpen = open();
    const nextToday = plannerLocalDate(new Date());
    setToday(nextToday);
    if (!wasOpen) {
      // A new open reads every tab again (the cached rows show until then).
      for (const which of PLANNER_TABS) stale.add(which);
      setDay(nextToday);
      setMonth(nextToday.slice(0, 7));
      setAsk(IDLE_ASK);
      askId = null;
      setToast(null);
      setDoneIds(new Set<string>());
    }
    setTab(shown.tab);
    setQuery(shown.query);
    setCaret(shown.query.length);
    setActive(0);
    setActionsOpen(false);
    setBotMenuWanted(false);
    setPickerClosedAt(null);
    setPanelState("open");
    flush();
    load(shown.tab);
    if (shown.tab === "search" && shown.query) load("search");
    prefetch();
    const timing: Timing = {
      seq: shown.seq,
      trigger: shown.trigger,
      requestedAt: shown.requestedAt,
      receivedAt,
      firstFrameAt: null,
      settledAt: null,
    };
    const timings = window.__openbotLauncherTimings ?? [];
    timings.push(timing);
    if (timings.length > 20) timings.shift();
    window.__openbotLauncherTimings = timings;
    if (panel && !wasOpen) {
      const animation = launcherEnter(panel);
      requestAnimationFrame(() => {
        timing.firstFrameAt = nowEpoch();
      });
      if (animation)
        void animation.finished.then(
          () => {
            timing.settledAt = nowEpoch();
          },
          () => undefined,
        );
      else timing.settledAt = nowEpoch();
    }
    focusInput();
    if (shown.query) input?.setSelectionRange(shown.query.length, shown.query.length);
    void reportHeight();
  };

  let closing = false;
  const close = () => {
    if (!open() || closing) return;
    closing = true;
    setActionsOpen(false);
    setBotMenuWanted(false);
    const finish = () => {
      closing = false;
      setPanelState("closed");
      flush();
      for (const running of panel?.getAnimations() ?? []) running.cancel();
      input?.blur();
      void api.launcher.dismissed().catch(() => undefined);
    };
    const animation = panel ? launcherExit(panel) : null;
    if (animation) void animation.finished.then(finish, finish);
    else finish();
  };

  onSettled(() => {
    // Warm before the first open: the hotkey then shows rows at once on every tab.
    prefetch();
    const stops = [
      api.launcher.onShown(show),
      api.launcher.onHide(() => close()),
      api.launcher.onAnswer((answer) => {
        if (answer.askId !== askId) {
          earlyAnswers.set(answer.askId, answer);
          if (earlyAnswers.size > 10) earlyAnswers.delete(earlyAnswers.keys().next().value ?? "");
          return;
        }
        takeAnswer(answer);
      }),
      onScopedAgentEvent(api.agent, ({ event }) => {
        if (!isPlannerChangedEvent(event) || !open()) return;
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          const which = tab();
          for (const other of PLANNER_TABS) stale.add(other);
          if (PLANNER_TABS.has(which)) load(which);
          prefetch();
        }, RELOAD_DEBOUNCE_MS);
      }),
    ];
    let observer: ResizeObserver | undefined;
    if (panel && typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => void reportHeight());
      observer.observe(panel);
    }
    return () => {
      for (const stop of stops) stop();
      observer?.disconnect();
    };
  });
  onCleanup(() => {
    if (reloadTimer) clearTimeout(reloadTimer);
    if (botTimer) clearTimeout(botTimer);
    if (prefetchTimer) clearTimeout(prefetchTimer);
    room.dispose();
  });

  /* ---------------------------------------------------------------- tabs, rows */

  const switchTab = (next: LauncherTab) => {
    if (next === tab()) return;
    setTab(next);
    setActive(0);
    setActionsOpen(false);
    setBotMenuWanted(false);
    setPickerClosedAt(null);
    setToast(null);
    flush();
    if (stale.has(next) || next === "search") load(next);
    if (next === "search" && query()) load("search");
    queueMicrotask(focusInput);
  };

  const pickDay = (date: string) => {
    setDay(date);
    if (date.slice(0, 7) !== month()) {
      setMonth(date.slice(0, 7));
      flush();
      load("calendar");
    }
    setActive(0);
    flush();
    if (tab() === "events") load("events");
    else stale.add("events");
    queueMicrotask(focusInput);
  };

  const openItem = (item: LauncherOpenItem | null) => {
    if (!item) return;
    setActionsOpen(false);
    void api.launcher.openItem(item).catch(() => undefined);
  };

  const openSelectable = (entry: Selectable | undefined) => {
    if (!entry) return;
    if (entry.kind === "search") openItem(launcherSearchItem(entry.result));
    else openItem(openItemOf(entry.row, today()));
  };

  const activeRowElement = (): HTMLElement | undefined =>
    panel?.querySelector<HTMLElement>(`.ui-cross-blur-layer:not([data-leaving]) [data-launcher-index="${active()}"]`) ??
    undefined;

  const moveActive = (step: 1 | -1) => {
    const count = selectable().length;
    if (count === 0) return;
    const next = (active() + step + count) % count;
    setActive(next);
    flush();
    activeRowElement()?.scrollIntoView({ block: "nearest" });
  };

  const toggleTask = (task: PlannerTask, done: boolean) => {
    setDoneIds((ids) => {
      const next = new Set(ids);
      if (done) next.add(task.id);
      else next.delete(task.id);
      return next;
    });
    void api.planner.apply({ op: { kind: "complete", id: task.id, done } }).catch(() => setDoneIds(new Set<string>()));
    queueMicrotask(focusInput);
  };

  /* ---------------------------------------------------------------- actions (⌘Return) */

  const actionItems = createMemo((): LauncherMenuItem[] => {
    const entry = selectable()[active()];
    if (!entry) return [];
    const openLabel = t("app.launcher.action.open");
    if (entry.kind === "search") return [{ id: "open", label: openLabel, detail: "↩" }];
    const row = entry.row;
    if (row.kind === "task") {
      const done = row.task.status === "done" || doneIds().has(row.task.id);
      return [
        { id: "open", label: openLabel, detail: "↩" },
        { id: "complete", label: t(done ? "app.launcher.action.reopen" : "app.launcher.action.complete") },
        { id: "today", label: t("app.launcher.action.today") },
        { id: "tomorrow", label: t("app.launcher.action.tomorrow") },
        { id: "someday", label: t("app.launcher.action.someday") },
        { id: "trash", label: t("app.launcher.action.trash"), danger: true },
      ];
    }
    if (row.kind === "event")
      return [
        { id: "open", label: t("app.launcher.action.openCalendar"), detail: "↩" },
        { id: "trash", label: t("app.launcher.action.trash"), danger: true },
      ];
    if (row.kind === "note")
      return [
        { id: "open", label: openLabel, detail: "↩" },
        { id: "trash", label: t("app.launcher.action.trash"), danger: true },
      ];
    return [{ id: "open", label: openLabel, detail: "↩" }];
  });

  const runAction = (item: LauncherMenuItem) => {
    const entry = selectable()[active()];
    setActionsOpen(false);
    if (!entry) return;
    if (item.id === "open") {
      openSelectable(entry);
      return;
    }
    if (entry.kind !== "row") return;
    const row = entry.row;
    const base = today();
    if (row.kind === "task") {
      if (item.id === "complete") {
        const done = !(row.task.status === "done" || doneIds().has(row.task.id));
        if (done) playTaskCompletionSound();
        toggleTask(row.task, done);
        return;
      }
      if (item.id === "today" || item.id === "tomorrow" || item.id === "someday") {
        const due =
          item.id === "someday"
            ? { period: "someday" as const }
            : {
                date: item.id === "today" ? base : plannerAddDays(base, 1),
                ...(row.task.due?.time ? { time: row.task.due.time } : {}),
              };
        void api.planner.apply({ op: { kind: "move", ids: [row.task.id], to: { due } } });
        return;
      }
      if (item.id === "trash") void api.planner.apply({ op: { kind: "trash", entity: "task", ids: [row.task.id] } });
      return;
    }
    if (item.id === "trash" && (row.kind === "event" || row.kind === "note"))
      void api.planner.apply({
        op: { kind: "trash", entity: row.kind, ids: [row.kind === "event" ? row.event.id : row.note.id] },
      });
    queueMicrotask(focusInput);
  };

  /* ---------------------------------------------------------------- capture, Ask */

  /** Answers that came before the ask's own reply (a fast bot). */
  const earlyAnswers = new Map<string, LauncherAskAnswer>();
  const takeAnswer = (answer: LauncherAskAnswer) => {
    const current = ask();
    if (current.phase !== "asking") return;
    setAsk({ ...current, phase: answer.status === "completed" ? "answered" : "failed", text: answer.text });
  };

  const capture = async () => {
    const text = query();
    const made = launcherCapture({ tab: tab(), text, today: today(), day: day() });
    if (!made) return;
    setQuery("");
    setCaret(0);
    const result = await api.planner.apply({ op: made.op }).catch(() => null);
    if (result?.status !== "applied") {
      setQuery(text);
      return;
    }
    const ref = result.change.refs[0] ?? result.refs[0];
    const open: LauncherOpenItem | null = !ref
      ? null
      : ref.entity === "event"
        ? { kind: "event", id: ref.id, date: made.date ?? day() }
        : ref.entity === "task" || ref.entity === "note"
          ? { kind: ref.entity, id: ref.id }
          : null;
    setToast({
      title: t(
        made.entity === "event"
          ? "app.launcher.added.event"
          : made.entity === "note"
            ? "app.launcher.added.note"
            : "app.launcher.added.task",
      ),
      item: made.title,
      changeId: result.change.id,
      open,
    });
    if (made.date && (tab() === "calendar" || tab() === "events") && made.date !== day()) pickDay(made.date);
    load(tab());
  };

  const undoToast = () => {
    const current = toast();
    if (!current) return;
    setToast(null);
    void api.planner.undo({ changeId: current.changeId }).then(() => load(tab()));
  };

  /** Fork 194: the bot the Ask tab will ask, named the same in the menu's button, the hint and the placeholder. */
  const askTarget = createMemo(() => {
    const chosen = botChoice();
    return launcherAskTarget({
      chosen: chosen ? (search.agents().find((agent) => agent.id === chosen)?.name ?? null) : null,
      autoPick: autoBot()?.name ?? null,
      question: query(),
    });
  });
  const askBotName = () => askTarget().name ?? t("app.launcher.ask.anyBot");
  const askButtonLabel = () => {
    const target = askTarget();
    if (!target.auto) return target.name ?? "";
    return target.name ? t("app.launcher.ask.autoNamed", { bot: target.name }) : t("app.launcher.ask.auto");
  };
  const askPlaceholder = () => {
    const target = askTarget();
    return target.auto
      ? t("app.launcher.placeholder.ask")
      : t("app.launcher.placeholder.askBot", { bot: target.name ?? "" });
  };

  const sendAsk = async () => {
    const question = query().trim();
    if (question === "" || ask().phase === "asking") return;
    const bot = askBotName();
    setAsk({ ...IDLE_ASK, phase: "asking", question, bot });
    askId = null;
    input?.select();
    try {
      const chosen = botChoice();
      const started = await api.launcher.ask({ question, ...(chosen ? { agentId: chosen } : {}) });
      askId = started.askId;
      setAsk((current) =>
        current.phase === "asking"
          ? { ...current, bot: started.name, agentId: started.agentId, agentTaskId: started.agentTaskId }
          : current,
      );
      flush();
      const early = earlyAnswers.get(started.askId);
      earlyAnswers.clear();
      if (early) takeAnswer(early);
    } catch {
      setAsk({ ...IDLE_ASK, phase: "failed", question, bot });
    }
  };

  createEffect(
    () => (tab() === "ask" && botChoice() === null ? query().trim() : null),
    (question) => {
      if (botTimer) clearTimeout(botTimer);
      if (question === null || question === "") return;
      botTimer = setTimeout(() => {
        void api.launcher.pickBot({ question }).then(setAutoBot, () => undefined);
      }, BOT_PICK_DEBOUNCE_MS);
    },
  );

  /* ---------------------------------------------------------------- keys */

  const anchorForPicker = () => {
    const found = pickerQuery();
    if (!found || !mirror) return undefined;
    const spans = [...mirror.querySelectorAll<HTMLElement>("[data-start]")];
    for (const span of spans) {
      const start = Number(span.dataset.start);
      const text = span.firstChild;
      const length = span.textContent?.length ?? 0;
      if (!(text instanceof Text) || found.start < start || found.start > start + length) continue;
      const range = document.createRange();
      range.setStart(text, Math.min(found.start - start, text.length));
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: 0, height: rect.height || 24 };
    }
    const box = mirror.getBoundingClientRect();
    return { x: box.x, y: box.y, width: 0, height: box.height };
  };

  const pick = (item: LauncherMenuItem) => {
    const found = pickerQuery();
    if (!found) return;
    const next = launcherApplyPick(query(), found, item.id);
    setQuery(next.text);
    setCaret(next.caret);
    flush();
    input?.setSelectionRange(next.caret, next.caret);
    input?.focus({ preventScroll: true });
  };

  const onInput = (value: string, at: number) => {
    setQuery(value);
    setCaret(at);
    setPickerClosedAt(null);
    setActive(0);
    setActionsOpen(false);
    if (toast() && value !== "") setToast(null);
    const current = ask();
    if (tab() === "ask" && current.phase !== "idle" && current.phase !== "asking" && value.trim() !== current.question)
      setAsk(IDLE_ASK);
    flush();
    if (tab() === "search") load("search");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const key = event.key;
    if (pickerOpen()) {
      const items = pickerItems();
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        setPickerIndex((index) => (index + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        return;
      }
      const found = pickerQuery();
      const item = items[pickerIndex()] ?? items[0];
      // The token is typed out already ("#home", "@tomorrow"): Return adds the item instead of picking it again.
      const typedOut =
        key === "Enter" &&
        found !== null &&
        item !== undefined &&
        item.id.slice(1).toLowerCase() === found.filter.toLowerCase();
      if ((key === "Enter" || key === "Tab") && !event.metaKey && !typedOut) {
        event.preventDefault();
        if (item) pick(item);
        return;
      }
      if (typedOut && found) setPickerClosedAt(`${found.start}:${found.kind}`);
    }
    if (actionsOpen()) {
      const items = actionItems();
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        setActionIndex((index) => (index + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        const item = items[actionIndex()];
        if (item) runAction(item);
        return;
      }
    }
    if (key === "Escape") {
      event.preventDefault();
      if (botMenuWanted()) {
        setBotMenuWanted(false);
        return;
      }
      const layer = launcherEscapeLayer({ picker: pickerOpen(), actions: actionsOpen() });
      if (layer === "picker") {
        const found = pickerQuery();
        if (found) setPickerClosedAt(`${found.start}:${found.kind}`);
      } else if (layer === "actions") setActionsOpen(false);
      else close();
      return;
    }
    if (key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      switchTab(launcherStepTab(tab(), event.shiftKey ? -1 : 1));
      return;
    }
    if (key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      // Fork 194: on Ask, ⌘Return opens the bot menu (the arrow keys move in it, Return picks, Esc closes it).
      if (askHintShown() && !asking()) {
        setBotMenuWanted(true);
        return;
      }
      if (selectable().length === 0) return;
      setActionIndex(0);
      setActionsOpen(true);
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      const which = tab();
      if (which === "ask") void sendAsk();
      else if (which === "search" || query().trim() === "") openSelectable(selectable()[active()]);
      else void capture();
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      moveActive(key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (
      (key === "ArrowLeft" || key === "ArrowRight") &&
      query() === "" &&
      (tab() === "events" || tab() === "calendar")
    ) {
      event.preventDefault();
      pickDay(plannerAddDays(day(), key === "ArrowRight" ? 1 : -1));
    }
  };

  /* ---------------------------------------------------------------- rendering */

  const tabs = createMemo(() => LAUNCHER_TABS.map((id) => ({ id, label: t(TAB_LABEL[id]) })));

  const timeOf = (event: PlannerEvent) =>
    event.allDay
      ? t("app.launcher.allDay")
      : `${format.date(new Date(event.start), { hour: "numeric", minute: "2-digit" })}–${format.date(new Date(event.end), { hour: "numeric", minute: "2-digit" })}`;

  const shortDate = (date: string) => format.date(dateOf(date), { weekday: "short", month: "short", day: "numeric" });

  const taskMeta = (task: PlannerTask, late: boolean) => (
    <>
      <Show when={task.due?.date && (late || task.due.date !== today())}>
        <span data-late={late ? "" : undefined}>{shortDate(task.due?.date ?? today())}</span>
      </Show>
      <Show when={task.due?.time}>{(time) => <span data-late={late ? "" : undefined}>{time()}</span>}</Show>
      <For each={task.tags.slice(0, 3)}>{(tag) => <span class="today-badge">#{tag}</span>}</For>
    </>
  );

  const PlannerRow = (props: { row: LauncherRowData; index: number }) => {
    const isActive = () => active() === props.index;
    const hover = (index: number) => setActive(index);
    const open = () => openItem(openItemOf(props.row, today()));
    return (
      <Switch>
        <Match when={taskRowOf(props.row)}>
          {(row) => {
            const task = () => row().task;
            const done = () => task().status === "done" || doneIds().has(task().id);
            return (
              <LauncherRow
                index={props.index}
                active={isActive()}
                entity="task"
                itemId={task().id}
                done={done()}
                tone={task().priority >= 3 ? "important" : task().priority > 0 ? "medium" : undefined}
                leading={
                  <LauncherCheck
                    checked={done()}
                    label={t("app.launcher.complete", { title: task().title })}
                    onChange={(checked) => toggleTask(task(), checked)}
                    onComplete={() => playTaskCompletionSound()}
                  />
                }
                title={task().title}
                meta={taskMeta(task(), row().late)}
                hint={<CornerDownLeft />}
                onHover={hover}
                onOpen={open}
              />
            );
          }}
        </Match>
        <Match when={eventRowOf(props.row)}>
          {(row) => {
            const event = () => row().event;
            return (
              <LauncherRow
                index={props.index}
                active={isActive()}
                entity="event"
                itemId={event().id}
                leading={<span class="today-event-dot" aria-hidden="true" />}
                title={event().title}
                meta={
                  <>
                    <span>{timeOf(event())}</span>
                    <Show when={event().location}>
                      {(where) => <span class="launcher-row-meta-text">{where()}</span>}
                    </Show>
                  </>
                }
                hint={<CornerDownLeft />}
                onHover={hover}
                onOpen={open}
              />
            );
          }}
        </Match>
        <Match when={noteRowOf(props.row)}>
          {(row) => {
            const note = () => row().note;
            return (
              <LauncherRow
                index={props.index}
                active={isActive()}
                entity="note"
                itemId={note().id}
                leading={<LauncherIcon>{note().icon ? <span>{note().icon}</span> : <StickyNote />}</LauncherIcon>}
                title={note().title}
                meta={note().date ? <span>{shortDate(note().date ?? today())}</span> : undefined}
                hint={<CornerDownLeft />}
                onHover={hover}
                onOpen={open}
              />
            );
          }}
        </Match>
        <Match when={hitRowOf(props.row)}>
          {(row) => {
            const hit = () => row().hit;
            return (
              <LauncherRow
                index={props.index}
                active={isActive()}
                entity={hit().entity}
                itemId={hit().id}
                leading={
                  <LauncherIcon>
                    {hit().entity === "task" ? (
                      <ListTodo />
                    ) : hit().entity === "event" ? (
                      <CalendarClock />
                    ) : (
                      <StickyNote />
                    )}
                  </LauncherIcon>
                }
                title={<LauncherHighlight text={hit().title} query={query()} />}
                meta={hit().snippet ? <span class="launcher-row-meta-text">{hit().snippet}</span> : undefined}
                hint={<CornerDownLeft />}
                onHover={hover}
                onOpen={open}
              />
            );
          }}
        </Match>
        <Match when={moreRowOf(props.row)}>
          {(row) => (
            <LauncherRow
              index={props.index}
              active={isActive()}
              leading={<LauncherIcon>{null}</LauncherIcon>}
              title={row().label}
              hint={<CornerDownLeft />}
              onHover={hover}
              onOpen={open}
            />
          )}
        </Match>
      </Switch>
    );
  };

  const SearchRow = (props: { result: GlobalSearchResult; index: number }) => {
    const result = props.result;
    const leading = (): JSX.Element => {
      switch (result.kind) {
        case "agent":
          return <AgentAvatar agent={result.agent} motion="hover" class="launcher-row-avatar" />;
        case "message":
          return <AgentAvatar agent={result.agent} motion="hover" class="launcher-row-avatar" />;
        case "channel":
          return (
            <LauncherIcon>
              <Hash />
            </LauncherIcon>
          );
        case "file":
          return (
            <LauncherIcon>
              <FileIcon />
            </LauncherIcon>
          );
        case "routine":
          return (
            <LauncherIcon>
              <CalendarClock />
            </LauncherIcon>
          );
        case "action": {
          const Icon = result.action.icon;
          return (
            <LauncherIcon>
              <Icon />
            </LauncherIcon>
          );
        }
      }
    };
    const title = () => (result.kind === "message" ? result.agent.name : result.label);
    const detail = (): string | undefined => {
      switch (result.kind) {
        case "agent":
          return result.agent.title || undefined;
        case "message":
          return messagePreview(result.message);
        case "channel":
          return result.channel.detail;
        case "file":
          return result.agent.name;
        case "routine":
          return result.routine.detail;
        case "action":
          return result.action.detail;
      }
    };
    return (
      <LauncherRow
        index={props.index}
        active={active() === props.index}
        leading={leading()}
        title={<LauncherHighlight text={title()} query={query()} />}
        meta={
          detail() ? (
            <span class="launcher-row-meta-text">
              <LauncherHighlight text={detail() ?? ""} query={query()} />
            </span>
          ) : undefined
        }
        hint={<CornerDownLeft />}
        onHover={(index) => setActive(index)}
        onOpen={() => openItem(launcherSearchItem(result))}
      />
    );
  };

  const Groups = (props: { which: LauncherTab }) => {
    const laid = createMemo(() => {
      let index = 0;
      const planner = groupsFor(props.which).map((group) => ({
        group,
        rows: group.rows.map((row) => ({ row, index: index++ })),
      }));
      const sections =
        props.which === "search"
          ? // The model, not the current tab's view of it: a leaving Search layer keeps its rows while it blurs out.
            searchModel.sections().map((section) => ({
              section,
              rows: section.items.map((result) => ({ result, index: index++ })),
            }))
          : [];
      return { planner, sections };
    });
    return (
      <>
        <For each={laid().planner} keyed={(entry) => entry.group.key}>
          {(entry) => (
            <>
              <Show when={entry().group.label}>{(label) => <LauncherSection label={label()} />}</Show>
              <Show
                when={entry().rows.length > 0}
                fallback={<Show when={entry().group.empty}>{(empty) => <p class="launcher-empty">{empty()}</p>}</Show>}
              >
                <ul class="launcher-list">
                  <For each={entry().rows} keyed={(item) => item.row.key}>
                    {(item) => <PlannerRow row={item().row} index={item().index} />}
                  </For>
                </ul>
              </Show>
            </>
          )}
        </For>
        <For each={laid().sections} keyed={(entry) => entry.section.key}>
          {(entry) => (
            <>
              <LauncherSection label={t(GLOBAL_SEARCH_SECTION_LABEL[entry().section.key])} />
              <ul class="launcher-list">
                <For each={entry().rows} keyed={(item) => item.result.key}>
                  {(item) => <SearchRow result={item().result} index={item().index} />}
                </For>
              </ul>
            </>
          )}
        </For>
        <Show when={props.which === "search" && query().trim() !== "" && selectable().length === 0}>
          <p class="launcher-empty">{t("app.launcher.empty.search")}</p>
        </Show>
      </>
    );
  };

  const stripDays = createMemo(() => Array.from({ length: 14 }, (_, index) => plannerAddDays(today(), index)));

  const monthGrid = createMemo(() => {
    const current = month();
    const [year = 2000, number = 1] = current.split("-").map(Number);
    const first = `${current}-01`;
    const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
    const offset = (plannerWeekday(first) + 6) % 7;
    const days = Array.from({ length: last }, (_, index) => ({
      date: `${current}-${String(index + 1).padStart(2, "0")}`,
      day: index + 1,
    }));
    const weekdays = Array.from({ length: 7 }, (_, index) =>
      format.date(dateOf(plannerAddDays("2026-11-30", index)), { weekday: "narrow" }),
    );
    return {
      title: format.date(dateOf(first), { month: "long", year: "numeric" }),
      offset,
      days,
      weekdays,
    };
  });
  const marked = createMemo(() => {
    const data = monthData();
    return data ? markedDays(data) : new Set<string>();
  });

  const stepMonth = (step: 1 | -1) => {
    const [year = 2000, number = 1] = month().split("-").map(Number);
    const date = new Date(Date.UTC(year, number - 1 + step, 1));
    const next = date.toISOString().slice(0, 7);
    setMonth(next);
    setDay(next === today().slice(0, 7) ? today() : `${next}-01`);
    flush();
    load("calendar");
    queueMicrotask(focusInput);
  };

  const body = (which: string): JSX.Element => {
    if (!isLauncherTab(which)) return null;
    if (which === "ask") {
      const thread = () => {
        const current = ask();
        return current.agentId && current.agentTaskId
          ? { agentId: current.agentId, agentTaskId: current.agentTaskId }
          : null;
      };
      return (
        <div class="launcher-answer" data-launcher-answer={ask().phase}>
          <div class="launcher-answer-head">
            <span>{ask().bot}</span>
            <Show when={ask().phase !== "asking" ? thread() : null}>
              {(target) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  tabindex={-1}
                  onClick={() => openItem({ kind: "thread", ...target() })}
                >
                  {t("app.launcher.ask.openThread")}
                </Button>
              )}
            </Show>
          </div>
          <Show
            when={ask().phase === "answered" ? ask().text : null}
            fallback={<p class="launcher-empty">{t("app.launcher.ask.failed", { bot: ask().bot })}</p>}
          >
            {(text) => (
              <MarkdownMessageText
                body={text()}
                agents={[]}
                onSelectAgent={(agentId) => openItem({ kind: "agent", agentId })}
                onOpenLink={(url) => void api.openUrl(url)}
              />
            )}
          </Show>
        </div>
      );
    }
    return (
      <div class="launcher-body-scroll" data-launcher-body={which}>
        <Switch fallback={<Groups which={which} />}>
          <Match when={which === "events"}>
            <div class="launcher-strip">
              <DayStrip
                days={stripDays()}
                selected={day()}
                today={today()}
                label={t("app.launcher.tab.events")}
                onSelect={pickDay}
              />
            </div>
            <Groups which="events" />
          </Match>
          <Match when={which === "calendar"}>
            <div class="launcher-calendar">
              <div>
                <Groups which="calendar" />
              </div>
              <LauncherMonth
                title={monthGrid().title}
                weekdays={monthGrid().weekdays}
                offset={monthGrid().offset}
                days={monthGrid().days}
                selected={day()}
                today={today()}
                marked={marked()}
                previousLabel={t("app.launcher.month.previous")}
                nextLabel={t("app.launcher.month.next")}
                dayLabel={(date) => format.date(dateOf(date), { weekday: "long", month: "long", day: "numeric" })}
                onSelect={pickDay}
                onMonth={stepMonth}
                previousIcon={<ChevronLeft />}
                nextIcon={<ChevronRight />}
              />
            </div>
          </Match>
        </Switch>
      </div>
    );
  };

  const hasBody = () => {
    const which = tab();
    if (which === "ask") return ask().phase === "answered" || ask().phase === "failed";
    if (which === "search") return selectable().length > 0 || query().trim() !== "";
    return true;
  };

  /** The Ask hint shows from the first keystroke until the answer. */
  const askHintShown = createMemo(() => {
    if (tab() !== "ask" || query().trim() === "") return false;
    const phase = ask().phase;
    return phase !== "answered" && phase !== "failed";
  });
  const asking = () => ask().phase === "asking";
  const hintBot = () => (asking() ? ask().bot : askBotName());

  // Fork 194: built once while the hint shows and updated in place: rebuilding it when the bot changed made a
  // second menu that opened as the first one closed (a pick left the menu open).
  const askHint = () => (
    <Show when={askHintShown()}>
      <LauncherAskHint
        icon={<Sparkles />}
        asking={asking()}
        text={
          asking() ? t("app.launcher.ask.asking", { bot: hintBot() }) : t("app.launcher.ask.hint", { bot: hintBot() })
        }
        enterIcon={<CornerDownLeft />}
        bot={
          <Show
            when={!asking()}
            fallback={
              <LineSkeleton pending pendingLabel={t("app.launcher.ask.asking", { bot: hintBot() })}>
                {null}
              </LineSkeleton>
            }
          >
            <DropdownMenu.Root
              open={botMenuWanted() && menuRoom()}
              onOpenChange={setBotMenuWanted}
              placement="bottom-end"
              gutter={12}
            >
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="xs"
                class="launcher-ask-bot"
                tabindex={-1}
                title={t("app.launcher.ask.pickBot")}
                aria-label={`${t("app.launcher.ask.pickBot")}: ${askButtonLabel()}`}
                aria-keyshortcuts="Meta+Enter"
              >
                <span class="launcher-ask-bot-label">{askButtonLabel()}</span>
                <ChevronDown />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="planner-menu launcher-bot-menu"
                  aria-label={t("app.launcher.ask.pickBot")}
                  onCloseAutoFocus={(event) => {
                    // Back to the line: typing goes on there, and the next Esc closes the launcher.
                    event.preventDefault();
                    focusInput();
                  }}
                >
                  <DropdownMenu.RadioGroup
                    value={botChoice() ?? ""}
                    onChange={(value) => setBotChoice(value === "" ? null : value)}
                  >
                    <DropdownMenu.RadioItem value="" closeOnSelect>
                      <BotMark on={botChoice() === null} />
                      <span class="launcher-bot-menu-name">{t("app.launcher.ask.auto")}</span>
                    </DropdownMenu.RadioItem>
                    <DropdownMenu.Separator />
                    <For each={search.agents()}>
                      {(agent) => (
                        <DropdownMenu.RadioItem value={agent.id} closeOnSelect>
                          <BotMark on={botChoice() === agent.id} />
                          <span class="launcher-bot-menu-name">{agent.name}</span>
                        </DropdownMenu.RadioItem>
                      )}
                    </For>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </Show>
        }
      />
    </Show>
  );

  const between = () => (
    <>
      {askHint()}
      <Show when={toast()}>
        {(current) => (
          <FadeToast
            class="launcher-toast"
            title={current().title}
            item={current().item}
            actions={[
              { label: t("app.launcher.undo"), onClick: undoToast },
              ...(current().open ? [{ label: t("app.launcher.open"), onClick: () => openItem(current().open) }] : []),
            ]}
          />
        )}
      </Show>
    </>
  );

  return (
    <div
      class="launcher-stage"
      style={{ "--launcher-max-height": `${maxHeight()}px` }}
      onPointerDown={(event) => {
        // A press beside the panel (the window's clear margin) closes it, like a click on another app.
        if (event.target === event.currentTarget) close();
      }}
    >
      <LauncherPanel
        ref={(element) => {
          panel = element;
        }}
        state={panelState()}
        tab={tab()}
        tabs={tabs()}
        tabsLabel={t("app.launcher.tabs")}
        onTab={(id) => {
          if (isLauncherTab(id)) switchTab(id);
        }}
        onPointerDown={() => {
          if (!focused()) {
            // The user clicked into a launcher that an agent opened: now it may take the keyboard.
            setFocused(true);
            void api.launcher.requestFocus().then(() => input?.focus({ preventScroll: true }));
          }
        }}
        capture={
          <LauncherCapture
            value={query()}
            placeholder={tab() === "ask" ? askPlaceholder() : t(PLACEHOLDER[launcherCaptureKind(tab())])}
            label={t("app.launcher.capture")}
            icon={TAB_ICON[tab()]()}
            tokens={tokens()}
            escapeLabel={t("app.launcher.escape")}
            escapeKey={t("app.launcher.escapeKey")}
            onInput={onInput}
            onKeyDown={onKeyDown}
            onCaret={setCaret}
            onEscape={close}
            inputRef={(element) => {
              input = element;
            }}
            mirrorRef={(element) => {
              mirror = element;
            }}
          />
        }
        between={between()}
        hasBody={hasBody()}
        body={body}
      />
      <LauncherMenu
        open={pickerOpen() && open() && menuRoom()}
        label={t(
          pickerQuery()?.kind === "date"
            ? "app.launcher.picker.date"
            : pickerQuery()?.kind === "priority"
              ? "app.launcher.picker.priority"
              : "app.launcher.picker.tag",
        )}
        items={pickerItems()}
        active={pickerIndex()}
        getAnchorRect={anchorForPicker}
        onOpenChange={(next) => {
          if (next) return;
          const found = pickerQuery();
          if (found) setPickerClosedAt(`${found.start}:${found.kind}`);
        }}
        onPick={pick}
        onHover={setPickerIndex}
      />
      <LauncherMenu
        open={actionsOpen() && open() && menuRoom()}
        label={t("app.launcher.actions")}
        title={t("app.launcher.actions")}
        items={actionItems()}
        active={actionIndex()}
        anchor={actionsOpen() ? activeRowElement() : undefined}
        placement="bottom-end"
        onOpenChange={(next) => {
          if (!next) setActionsOpen(false);
        }}
        onPick={runAction}
        onHover={setActionIndex}
      />
      <p class="launcher-status" aria-live="polite">
        {(() => {
          const entry = selectable()[active()];
          if (!entry) return "";
          if (entry.kind === "search") return entry.result.label;
          const row = entry.row;
          return row.kind === "task"
            ? row.task.title
            : row.kind === "event"
              ? row.event.title
              : row.kind === "note"
                ? row.note.title
                : row.kind === "hit"
                  ? row.hit.title
                  : row.label;
        })()}
      </p>
    </div>
  );
}

// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the planner Calendar page. Merges its sources (planner events and
// dated tasks, routine runs, collection dates) into the CalendarGrid and writes every move, resize, check, drop
// and delete through `window.openbot.planner.apply` with one change group, so ⌘Z reverts it.
import {
  DEFAULT_PLANNER_CALENDAR_SETTINGS,
  DEFAULT_PLANNER_DAY,
  type PlannerEvent,
  type PlannerEventInput,
  type PlannerLink,
  type PlannerOp,
  type PlannerRepeatRule,
  type PlannerSettings,
  type PlannerTask,
  type PlannerTaskInput,
  plannerCalendarSettings,
  plannerDayHours,
  plannerOccurrenceOp,
} from "@openbot/contracts/planner";
import {
  APPLE_REMINDERS_SOURCE,
  GOOGLE_MEET_REQUEST_URL,
  GOOGLE_SOURCE_PREFIX,
  type PlannerSyncStatus,
} from "@openbot/contracts/planner-sync";
import {
  type PlannerViewSpec,
  type PlannerViewTemplate,
  plannerViewMatchers,
  plannerViewSpec,
  plannerViewSpecEqual,
} from "@openbot/contracts/planner-views";
import { Button, ConfirmDialog } from "@openbot/ui";
import {
  CalendarGrid,
  type CalendarNavigation,
  type CalendarNewItem,
  type CalendarSourceCalendar,
  type CalendarWorkingHours,
} from "@openbot/ui/features/calendar/CalendarGrid";
import { type CalendarItemDetails, CalendarItemPane } from "@openbot/ui/features/calendar/CalendarItemPane";
import {
  CALENDAR_FILTER_KEYS,
  CALENDAR_VIEWS,
  type CalendarFilter,
  type CalendarItem,
  type CalendarTiming,
  calendarViewDays,
  clampDaysCount,
  clockText,
  DEFAULT_CALENDAR_FILTER,
  localWallClock,
  parseClock,
} from "@openbot/ui/features/calendar/calendar-model";
import {
  OPENBOT_CALENDAR,
  optimisticItem,
  plannerCompleteOp,
  plannerInboxItem,
  plannerTimingOp,
  plannerTrashOp,
} from "@openbot/ui/features/calendar/calendar-planner";
import type { CalendarSource } from "@openbot/ui/features/calendar/calendar-source";
import { ViewFunnel } from "@openbot/ui/features/planner/ViewFunnel";
import { ViewTabs } from "@openbot/ui/features/planner/ViewTabs";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import { z } from "zod";
import { actionToast } from "../../action-toast";
import { playTaskCompletionSound } from "../../completion-sound";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import {
  createPlannerView,
  deletePlannerView,
  duplicatePlannerView,
  plannerNewViewSpec,
  plannerPageViews,
  plannerSavedViews,
  plannerTabRequest,
  savePlannerView,
  takePlannerTabRequest,
  updatePlannerView,
} from "../planner/planner-views-port";
import { UndoHistoryButton } from "../undo/UndoHistoryButton";
import { plannerOpenRequest } from "../undo/undo-open";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useWindowPage } from "../window/window-page-context";
import { collectionCalendarSource, plannerCalendarSource, routineRunCalendarSource } from "./calendar-sources";

const PREFS_KEY = "openbot:planner-calendar";
const TAB_KEY = "openbot:fork-planner-calendar-tab";

function readCalendarTab(): string | null {
  try {
    return window.localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}

function writeCalendarTab(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(TAB_KEY);
    else window.localStorage.setItem(TAB_KEY, id);
  } catch {
    // The tab is a convenience; the calendar works without it.
  }
}
const INBOX_LIMIT = 200;
const STALE_DELAY_MS = 60;

interface CalendarPrefs {
  view: CalendarNavigation["view"];
  daysCount: number;
  filter: CalendarFilter;
  inboxOpen: boolean;
}

const prefsSchema = z.object({
  view: z.enum(CALENDAR_VIEWS).catch("week"),
  daysCount: z.number().catch(3),
  filter: z
    .object({
      hidden: z.array(z.string()).catch([]),
      hiddenCalendars: z.array(z.string()).catch([]),
      tags: z.array(z.string()).catch([]),
      showDone: z.boolean().catch(true),
    })
    .catch({ hidden: [], hiddenCalendars: [], tags: [], showDone: true }),
  inboxOpen: z.boolean().catch(true),
});

function readPrefs(): CalendarPrefs {
  try {
    const stored = prefsSchema.parse(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}"));
    return {
      view: stored.view,
      daysCount: clampDaysCount(stored.daysCount),
      filter: {
        hidden: CALENDAR_FILTER_KEYS.filter((key) => stored.filter.hidden.includes(key)),
        hiddenCalendars: stored.filter.hiddenCalendars,
        tags: stored.filter.tags,
        showDone: stored.filter.showDone,
      },
      inboxOpen: stored.inboxOpen,
    };
  } catch {
    return { view: "week", daysCount: 3, filter: DEFAULT_CALENDAR_FILTER, inboxOpen: true };
  }
}

function writePrefs(prefs: CalendarPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or a full quota: the calendar still works, it just forgets the view.
  }
}

/** An optimistic copy of an item (null: deleted) shown until the reload after its write lands. */
interface Override {
  item: CalendarItem | null;
  seq: number;
}

export function CalendarPage(props: { serverId: string }) {
  const { t } = useText();
  const { agentList, agentSetupOpen, creatingAgent, setSettingsRequest } = useAgents();
  const { selectAgent } = useNavigation();
  const channels = useChannels();
  const windowPage = useWindowPage();
  const prefs = readPrefs();
  const [now, setNow] = createSignal(new Date());
  const today = () => localWallClock(now()).slice(0, 10);
  const [nav, setNav] = createSignal<CalendarNavigation>({
    view: prefs.view,
    daysCount: prefs.daysCount,
    anchor: localWallClock(new Date()).slice(0, 10),
  });
  const [filter, setFilter] = createSignal<CalendarFilter>(prefs.filter);
  const [inboxOpen, setInboxOpen] = createSignal(prefs.inboxOpen);
  const [phase, setPhase] = createSignal<"loading" | "ready" | "error">("loading");
  const [loaded, setLoaded] = createSignal<Record<string, readonly CalendarItem[]>>({});
  const [overrides, setOverrides] = createSignal<ReadonlyMap<string, Override>>(new Map());
  const [settings, setSettings] = createSignal<PlannerSettings | null>(null);
  const [inboxTasks, setInboxTasks] = createSignal<readonly PlannerTask[]>([]);
  const [inboxTotal, setInboxTotal] = createSignal(0);
  // Fork (ux sweep): false until the Inbox's first read answers (or fails).
  const [inboxRead, setInboxRead] = createSignal(false);
  const headerFrame = createPageHeaderFrame();
  // Fork (WP-UNDO): "Open" on an undo toast or History row shows the item's day.
  createEffect(
    () => plannerOpenRequest(),
    (request) => {
      const date = request?.date;
      if (date) setNav((current) => ({ ...current, anchor: date }));
    },
  );

  const routineSource = routineRunCalendarSource({
    serverId: untrack(() => props.serverId),
    agentName: (agentId) => untrack(() => agentList().find((agent) => agent.id === agentId)?.name),
    channelsSupported: () => untrack(() => channels.supported()),
  });
  // Fork (docs/fork/FEATURES.md, WP-VIEWS): saved-view tabs. A tab keeps its calendar view and its filters; the
  // planner's events and tasks pass through the view runner's filter (the same as `plan_run_view`).
  const savedViews = plannerSavedViews();
  const tabs = createMemo(() => {
    savedViews.views();
    return plannerPageViews("calendar");
  });
  const [tabId, setTabIdSignal] = createSignal<string | null>(readCalendarTab());
  const [drafts, setDrafts] = createSignal<ReadonlyMap<string, PlannerViewSpec>>(new Map());
  const setTabId = (id: string | null) => {
    setTabIdSignal(id);
    writeCalendarTab(id);
  };
  createEffect(plannerTabRequest, () => {
    const id = takePlannerTabRequest("calendar");
    if (id) setTabId(id);
  });
  const activeView = createMemo(() => {
    const id = tabId();
    return id === null ? null : (tabs().find((view) => view.id === id) ?? null);
  });
  const tabSpec = createMemo((): PlannerViewSpec | null => {
    const view = activeView();
    return view ? (drafts().get(view.id) ?? view) : null;
  });
  const tabDirty = () => {
    const view = activeView();
    const draft = view ? drafts().get(view.id) : undefined;
    return view !== null && draft !== undefined && !plannerViewSpecEqual(draft, view);
  };
  const setDraft = (spec: PlannerViewSpec) => {
    const view = untrack(activeView);
    if (view) setDrafts((current) => new Map(current).set(view.id, plannerViewSpec(spec)));
  };
  const dropDraft = (id: string) =>
    setDrafts((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  const shownNav = (): CalendarNavigation => {
    const spec = tabSpec();
    const calendar = spec?.calendar;
    if (!calendar) return nav();
    return { ...nav(), view: calendar.view, daysCount: calendar.daysCount ?? nav().daysCount };
  };
  const shownFilter = (): CalendarFilter => {
    const spec = tabSpec();
    if (!spec) return filter();
    return {
      hidden: CALENDAR_FILTER_KEYS.filter((key) => spec.calendar?.hidden?.includes(key)),
      // Which synced calendars show stays the page's: it is not part of a tab.
      hiddenCalendars: filter().hiddenCalendars,
      tags: spec.query.tags ?? [],
      showDone: spec.query.hideCompleted !== true,
    };
  };
  const plannerMatch = () => {
    const spec = untrack(tabSpec);
    return spec ? plannerViewMatchers(spec.query, { today: untrack(today) }) : null;
  };
  const plannerSource = plannerCalendarSource(plannerMatch);
  const sources: CalendarSource[] = [plannerSource, routineSource, collectionCalendarSource()];
  const [pane, setPane] = createSignal<string | null>(null);
  /** The question's words, kept while the dialog fades out after an answer (no empty title in its exit). */
  const [scopeWords, setScopeWords] = createSignal<{ title: string; remove: boolean }>({ title: "", remove: false });
  const [syncStatus, setSyncStatus] = createSignal<PlannerSyncStatus | null>(null);
  /** A repeating event's change that waits for "only this one / all events". */
  const [scopeAsk, setScopeAsk] = createSignal<{
    item: CalendarItem;
    change: CalendarTiming | "delete";
  } | null>(null);

  // Setters land at the next flush, so the new value comes in as a patch.
  const persist = (patch: Partial<CalendarPrefs>) =>
    writePrefs({
      view: untrack(nav).view,
      daysCount: untrack(nav).daysCount,
      filter: untrack(filter),
      inboxOpen: untrack(inboxOpen),
      ...patch,
    });

  const range = createMemo(
    () => {
      const current = shownNav();
      const days = calendarViewDays(current.anchor, current.view, {
        daysCount: current.daysCount,
        weekFromAnchor: true,
      });
      return { from: days[0] ?? current.anchor, to: days.at(-1) ?? current.anchor };
    },
    { equals: (left, right) => left.from === right.from && left.to === right.to },
  );

  const items = createMemo(() => {
    const changed = overrides();
    const merged: CalendarItem[] = [];
    const seen = new Set<string>();
    for (const list of Object.values(loaded()))
      for (const item of list) {
        const override = changed.get(item.key);
        seen.add(item.key);
        if (!override) merged.push(item);
        else if (override.item) merged.push(override.item);
      }
    for (const [key, override] of changed) if (!seen.has(key) && override.item) merged.push(override.item);
    return merged;
  });

  const inbox = createMemo(() => {
    const changed = overrides();
    return inboxTasks()
      .filter((task) => !changed.has(`task:${task.id}`))
      .map((task) => plannerInboxItem(task, today()));
  });

  const tags = createMemo(() => {
    const found = new Set<string>();
    for (const item of items()) for (const tag of item.tags ?? []) found.add(tag);
    return [...found].sort((left, right) => left.localeCompare(right));
  });

  /** OpenBot's own events, then every shown calendar of each synced source (not Reminders' lists). */
  const calendars = createMemo((): CalendarSourceCalendar[] => {
    const list: CalendarSourceCalendar[] = [
      { key: OPENBOT_CALENDAR, title: t("app.calendar.calendarOpenBot"), group: t("app.calendar.calendarOpenBot") },
    ];
    for (const source of syncStatus()?.sources ?? []) {
      if (!source.enabled || source.source === APPLE_REMINDERS_SOURCE) continue;
      for (const calendar of source.calendars)
        if (calendar.enabled)
          list.push({
            key: `${source.source}/${calendar.id}`,
            title: calendar.title,
            group: calendar.account || source.label,
            color: calendar.color,
          });
    }
    return list;
  });
  const calendarOf = (key: string | undefined) => calendars().find((calendar) => calendar.key === key);
  const googleTwoWay = () =>
    (syncStatus()?.sources ?? []).some(
      (source) => source.source.startsWith(GOOGLE_SOURCE_PREFIX) && source.enabled && source.direction === "two-way",
    );

  const calendarSettings = () => {
    const current = settings();
    return current ? plannerCalendarSettings(current) : DEFAULT_PLANNER_CALENDAR_SETTINGS;
  };
  // The working hours are the user's day (shared with the Today page; Woday's "Day starts at" / "Day ends at").
  const workingHours = (): CalendarWorkingHours => {
    const current = settings();
    const day = current ? plannerDayHours(current) : DEFAULT_PLANNER_DAY;
    return { start: parseClock(day.start), end: parseClock(day.end) };
  };

  /* ------------------------------------------------------------ loading */

  let generation = 0;
  let writeSeq = 0;
  /** The newest override whose write has landed; a reload that starts after it shows the saved item. */
  let committedSeq = 0;
  async function reload(background: boolean): Promise<void> {
    const request = ++generation;
    const seqAtStart = committedSeq;
    const current = untrack(range);
    if (!background) setPhase("loading");
    const results = await Promise.allSettled(sources.map((source) => source.load(current)));
    if (request !== generation) return;
    const next: Record<string, readonly CalendarItem[]> = {};
    let plannerFailed = false;
    results.forEach((result, index) => {
      const source = sources[index];
      if (!source) return;
      if (result.status === "fulfilled") next[source.id] = result.value;
      else {
        if (source.id === "planner") plannerFailed = true;
        // A failing side source keeps what it showed; the planner's failure shows the error.
        next[source.id] = untrack(loaded)[source.id] ?? [];
      }
    });
    setLoaded(next);
    setOverrides((current) => new Map([...current].filter(([, override]) => override.seq > seqAtStart)));
    setNow(new Date());
    setPhase(plannerFailed && !background ? "error" : "ready");
  }

  async function reloadInbox(): Promise<void> {
    try {
      const [page, agenda] = await Promise.all([
        window.openbot.planner.listTasks({ noDue: true, limit: INBOX_LIMIT }),
        window.openbot.planner.agenda({}),
      ]);
      setInboxTasks(page.tasks.filter((task) => task.status !== "done" && task.due?.period !== "someday"));
      setInboxTotal(agenda.undated);
    } catch {
      // The Inbox is a helper; the grid's own error covers a planner that is down.
    }
    setInboxRead(true);
  }

  let statusAt = 0;
  async function loadSyncStatus(force = false): Promise<void> {
    if (!force && Date.now() - statusAt < 30_000) return;
    statusAt = Date.now();
    try {
      setSyncStatus(await window.openbot.plannerSync.status());
    } catch {
      // No sync on this host (or not ready): the funnel shows OpenBot's calendar only.
    }
  }

  async function loadSettings(): Promise<void> {
    try {
      setSettings(await window.openbot.planner.settings());
    } catch {
      setSettings(null);
    }
  }

  createEffect(
    () => `${range().from}..${range().to}`,
    () => {
      void reload(false);
    },
  );

  createEffect(
    () => {
      const spec = tabSpec();
      return spec ? JSON.stringify(spec.query) : "";
    },
    () => {
      void reload(true);
    },
    { defer: true },
  );

  const addTab = async (from: "blank" | "current" | PlannerViewTemplate) => {
    let spec: PlannerViewSpec;
    if (from === "current") {
      const current = untrack(tabSpec);
      const shown = untrack(shownFilter);
      const navigation = untrack(shownNav);
      spec = current
        ? { ...current, name: t("app.planner.views.copyName", { name: current.name }) }
        : {
            name: t("app.planner.views.layout.calendar"),
            scope: "page",
            page: "calendar",
            layout: "calendar",
            query: {
              entities: ["task", "event"],
              ...(shown.tags.length > 0 ? { tags: [...shown.tags] } : {}),
              ...(shown.showDone ? {} : { hideCompleted: true }),
            },
            calendar: {
              view: navigation.view,
              ...(navigation.view === "days" ? { daysCount: navigation.daysCount } : {}),
              ...(shown.hidden.length > 0 ? { hidden: [...shown.hidden] } : {}),
            },
          };
    } else spec = plannerNewViewSpec(from, { page: "calendar" });
    const id = await createPlannerView(spec);
    if (id) setTabId(id);
  };

  onSettled(() => {
    void reloadInbox();
    void loadSettings();
    void loadSyncStatus(true);
    let timer = 0;
    const stale = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void reload(true);
        void reloadInbox();
        void loadSyncStatus();
      }, STALE_DELAY_MS);
    };
    const unsubscribes = sources.map((source) => source.subscribe(stale));
    const clock = window.setInterval(() => setNow(new Date()), 60_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(clock);
      for (const unsubscribe of unsubscribes) unsubscribe();
      generation++;
    };
  });

  /* ------------------------------------------------------------ writes */

  async function write(op: PlannerOp, keys: readonly string[], seq = 0): Promise<string | null> {
    // Fork (WP-UNDO): one change group per drag, resize, check or drop: one step of the app-wide ⌘Z.
    const groupId = `calendar:${crypto.randomUUID()}`;
    try {
      const result = await window.openbot.planner.apply({ op, groupId });
      committedSeq = Math.max(committedSeq, seq);
      if (result.status !== "applied") return null;
      return result.refs[0]?.id ?? null;
    } catch (error) {
      setOverrides((current) => new Map([...current].filter(([key]) => !keys.includes(key))));
      actionToast.warning(t("app.calendar.saveFailed"), {
        description: error instanceof Error ? error.message : undefined,
      });
      void reload(true);
      return null;
    }
  }

  function override(item: CalendarItem, next: CalendarItem | null): number {
    const seq = ++writeSeq;
    setOverrides((current) => new Map(current).set(item.key, { item: next, seq }));
    return seq;
  }

  function move(item: CalendarItem, timing: CalendarTiming): void {
    if (item.occurrence) {
      setScopeWords({ title: item.title, remove: false });
      setScopeAsk({ item, change: timing });
      return;
    }
    const op = plannerTimingOp(item, timing);
    if (!op) return;
    void write(op, [item.key], override(item, optimisticItem(item, timing)));
  }

  function toggle(item: CalendarItem, done: boolean): void {
    const op = plannerCompleteOp(item, done);
    if (!op) return;
    void write(op, [item.key], override(item, { ...item, done }));
  }

  function remove(item: CalendarItem): void {
    if (item.occurrence) {
      setScopeWords({ title: item.title, remove: true });
      setScopeAsk({ item, change: "delete" });
      return;
    }
    if (pane() === `item:${item.key}`) setPane(null);
    const op = plannerTrashOp(item);
    if (!op) return;
    void write(op, [item.key], override(item, null));
  }

  /** "Only this one" or "All events" for a repeating event's move, resize or delete. */
  function applyScope(scope: "one" | "all"): void {
    const ask = scopeAsk();
    setScopeAsk(null);
    const series = ask ? plannerSource.event(ask.item.id) : undefined;
    if (!ask?.item.occurrence || !series) return;
    const change =
      ask.change === "delete" ? "delete" : { start: ask.change.start, end: ask.change.end, allDay: ask.change.allDay };
    const op = plannerOccurrenceOp(series, ask.item.occurrence, change, scope);
    if (ask.change === "delete") {
      if (pane() === `item:${ask.item.key}`) setPane(null);
      void write(op, [ask.item.key], scope === "one" ? override(ask.item, null) : 0);
    } else
      void write(op, [ask.item.key], scope === "one" ? override(ask.item, optimisticItem(ask.item, ask.change)) : 0);
  }

  /** A click or drag on an empty slot, a title and Return: a new event or task there; its pane opens. */
  async function create(draft: CalendarNewItem): Promise<void> {
    const day = draft.start.slice(0, 10);
    let op: PlannerOp;
    if (draft.kind === "event") {
      const item: PlannerEventInput = draft.allDay
        ? { title: draft.title, start: `${day}T00:00`, end: `${draft.end.slice(0, 10)}T23:59`, allDay: true }
        : { title: draft.title, start: draft.start, end: draft.end, allDay: false };
      op = { kind: "create", entity: "event", item };
    } else {
      const minutes = Math.round((Date.parse(`${draft.end}:00Z`) - Date.parse(`${draft.start}:00Z`)) / 60_000);
      const item: PlannerTaskInput = draft.allDay
        ? { title: draft.title, status: "todo", due: { date: day } }
        : {
            title: draft.title,
            status: "todo",
            due: { date: day, time: draft.start.slice(11, 16) },
            durationMin: minutes,
          };
      op = { kind: "create", entity: "task", item };
    }
    const id = await write(op, []);
    if (id) setPane(`item:${draft.kind}:${id}`);
  }

  function update(
    item: CalendarItem,
    patch: Partial<Pick<PlannerEvent, "title" | "notes" | "location" | "links">>,
  ): void {
    if (item.kind === "event") void write({ kind: "update", entity: "event", id: item.id, patch }, [item.key]);
    else if (item.kind === "task") {
      const { location: _location, links: _links, ...taskPatch } = patch;
      void write({ kind: "update", entity: "task", id: item.id, patch: taskPatch }, [item.key]);
    }
  }

  function repeatText(rule: PlannerRepeatRule): string {
    const key = {
      day: "app.calendar.repeatDay",
      week: "app.calendar.repeatWeek",
      month: "app.calendar.repeatMonth",
      year: "app.calendar.repeatYear",
    } as const;
    return t(key[rule.every], { count: rule.interval });
  }

  function syncLabel(source: string): string {
    return syncStatus()?.sources.find((entry) => entry.source === source)?.label ?? source;
  }

  /** What the item pane shows beyond the card: the record's notes, place, links, source and Meet state. */
  function details(item: CalendarItem): CalendarItemDetails {
    const calendar = calendarOf(item.calendar);
    if (item.kind === "event") {
      const event = plannerSource.event(item.id);
      const links = (event?.links ?? []).flatMap((link: PlannerLink) =>
        link.kind === "url" ? [{ url: link.url, title: link.title }] : [],
      );
      const meetLink = links.find((link) => /meet\.google\.com\//u.test(link.url));
      const external = event?.external;
      return {
        notes: event?.notes,
        location: event?.location,
        links,
        sourceLabel: external ? [syncLabel(external.source), calendar?.title].filter(Boolean).join(" · ") : undefined,
        color: calendar?.color,
        repeatText: event?.repeat ? repeatText(event.repeat) : undefined,
        editable: !external?.readOnly,
        meet: !meetLink ? "none" : meetLink.url === GOOGLE_MEET_REQUEST_URL ? "requested" : "ready",
        meetUrl: meetLink?.url,
      };
    }
    if (item.kind === "task") {
      const task = plannerSource.task(item.id);
      return {
        notes: task?.notes,
        links: [],
        sourceLabel: task?.external ? syncLabel(task.external.source) : undefined,
        editable: !task?.external?.readOnly,
        meet: "none",
      };
    }
    return {
      links: [],
      sourceLabel: item.kind === "run" ? [t("app.calendar.routine"), item.meta].filter(Boolean).join(" · ") : item.meta,
      editable: false,
      meet: "none",
    };
  }

  function addMeet(item: CalendarItem): void {
    const event = plannerSource.event(item.id);
    if (!event) return;
    const links: PlannerLink[] = [...event.links, { kind: "url", url: GOOGLE_MEET_REQUEST_URL, title: "Google Meet" }];
    void write({ kind: "update", entity: "event", id: event.id, patch: { links } }, [item.key]);
  }

  function createInboxTask(title: string): void {
    void write({ kind: "create", entity: "task", item: { title, status: "inbox" } }, []).then(() => reloadInbox());
  }

  function open(item: CalendarItem): void {
    // A routine run opens its routine, as on the Schedule page.
    const routine = item.kind === "run" ? routineSource.routine(item.id) : undefined;
    if (!routine) return;
    if (routine.owner.kind === "channel") {
      windowPage.showAgents();
      void channels.editChannel(routine.owner.channelId);
      return;
    }
    if (agentSetupOpen() && creatingAgent()) return;
    selectAgent(routine.owner.agentId);
    setSettingsRequest({
      agentId: routine.owner.agentId,
      nonce: Date.now(),
      routine: { routineId: routine.id, name: routine.name },
    });
  }

  function changeSettings(patch: Pick<PlannerSettings, "day" | "calendar">): void {
    const current = settings();
    if (!current) return;
    const next: PlannerSettings = { ...current, ...patch };
    setSettings(next);
    void window.openbot.planner.setSettings(next).catch(() => void loadSettings());
  }

  return (
    <div class="planner-calendar-page">
      <CalendarGrid
        {...shownNav()}
        headerActions={<UndoHistoryButton agents={agentList()} />}
        items={items()}
        now={now()}
        workingHours={workingHours()}
        tintWeekends={calendarSettings().tintWeekends}
        filter={shownFilter()}
        tabs={
          <div class="planner-calendar-tabs">
            <ViewTabs
              defaultLabel={t("app.planner.views.defaultTab")}
              tabs={tabs()}
              active={activeView()?.id ?? null}
              dirty={tabDirty()}
              onSelect={setTabId}
              onAdd={(from) => void addTab(from)}
              onRename={(id, name) => {
                const target = tabs().find((entry) => entry.id === id);
                if (target) void updatePlannerView(target, { name });
              }}
              onDuplicate={(id) => {
                const target = tabs().find((entry) => entry.id === id);
                if (target) void duplicatePlannerView(target).then((copy) => copy && setTabId(copy));
              }}
              onDelete={(id) => {
                const target = tabs().find((entry) => entry.id === id);
                if (!target) return;
                if (tabId() === id) setTabId(null);
                dropDraft(id);
                void deletePlannerView(target);
              }}
              onSave={() => {
                const target = activeView();
                const draft = target ? drafts().get(target.id) : undefined;
                if (!target || !draft) return;
                dropDraft(target.id);
                void savePlannerView(target, draft);
              }}
              onSaveAsNew={() => {
                const target = activeView();
                const draft = target ? drafts().get(target.id) : undefined;
                if (!target || !draft) return;
                void createPlannerView({ ...draft, name: t("app.planner.views.copyName", { name: draft.name }) }).then(
                  (id) => {
                    if (!id) return;
                    dropDraft(target.id);
                    setTabId(id);
                  },
                );
              }}
              onRevert={() => {
                const target = activeView();
                if (target) dropDraft(target.id);
              }}
            />
            <Show when={tabSpec()}>
              {(spec) => (
                <ViewFunnel
                  spec={spec()}
                  onChange={setDraft}
                  agents={agentList().map((agent) => ({ id: agent.id, name: agent.name, avatar: agent }))}
                  tags={tags()}
                  layouts={["calendar"]}
                  groupBys={["none"]}
                  types
                />
              )}
            </Show>
          </div>
        }
        tags={tags()}
        state={phase()}
        inbox={inbox()}
        inboxLoading={!inboxRead()}
        inboxTotal={Math.max(inboxTotal(), inboxTasks().length)}
        inboxOpen={inboxOpen()}
        frame={headerFrame()}
        onNavigate={(next) => {
          const spec = tabSpec();
          if (spec) {
            setNav({ ...nav(), anchor: next.anchor });
            if (next.view !== spec.calendar?.view || next.daysCount !== (spec.calendar?.daysCount ?? nav().daysCount))
              setDraft({
                ...spec,
                calendar: {
                  ...spec.calendar,
                  view: next.view,
                  ...(next.view === "days" ? { daysCount: clampDaysCount(next.daysCount) } : {}),
                },
              });
            return;
          }
          setNav(next);
          persist({ view: next.view, daysCount: next.daysCount });
        }}
        onFilterChange={(next) => {
          const spec = tabSpec();
          if (spec) {
            const query = { ...spec.query };
            if (next.tags.length > 0) query.tags = [...next.tags];
            else delete query.tags;
            if (next.showDone) delete query.hideCompleted;
            else query.hideCompleted = true;
            setDraft({
              ...spec,
              query,
              calendar: { view: spec.calendar?.view ?? "week", ...spec.calendar, hidden: [...next.hidden] },
            });
            const page = { ...filter(), hiddenCalendars: next.hiddenCalendars };
            setFilter(page);
            persist({ filter: page });
            return;
          }
          setFilter(next);
          persist({ filter: next });
        }}
        onInboxOpenChange={(open) => {
          setInboxOpen(open);
          persist({ inboxOpen: open });
        }}
        onWorkingHoursChange={(hours) =>
          changeSettings({ day: { start: clockText(hours.start), end: clockText(hours.end) } })
        }
        onTintWeekendsChange={(tintWeekends) => changeSettings({ calendar: { tintWeekends } })}
        onCreateInboxTask={createInboxTask}
        onMove={move}
        onToggle={toggle}
        onCompleteSound={() => playTaskCompletionSound()}
        onDelete={remove}
        onOpen={open}
        onRetry={() => void reload(false)}
        calendars={calendars()}
        pane={pane()}
        onPaneChange={setPane}
        onCreate={(draft) => void create(draft)}
        renderItemPane={(item) => (
          <CalendarItemPane
            item={item}
            details={details(item)}
            onRename={(title) => update(item, { title })}
            onNotes={(notes) => update(item, { notes })}
            onLocation={(location) => update(item, { location })}
            onToggle={item.kind === "task" ? (done) => toggle(item, done) : undefined}
            onDelete={() => remove(item)}
            onAddMeet={item.kind === "event" && !item.synced ? () => addMeet(item) : undefined}
            meetHint={googleTwoWay() ? undefined : t("app.calendar.meetNeedsGoogle")}
            onOpenSource={
              item.kind === "run"
                ? () => open(item)
                : item.kind === "record"
                  ? () => windowPage.openPlannerPage("collections", null)
                  : undefined
            }
            onClose={() => setPane(null)}
          />
        )}
      />
      <ConfirmDialog
        open={scopeAsk() !== null}
        tone="default"
        title={t(scopeWords().remove ? "app.calendar.scopeDeleteTitle" : "app.calendar.scopeTitle")}
        description={t(scopeWords().remove ? "app.calendar.scopeDeleteBody" : "app.calendar.scopeBody", {
          title: scopeWords().title,
        })}
        confirmLabel={t("app.calendar.scopeOne")}
        onConfirm={() => applyScope("one")}
        onCancel={() => setScopeAsk(null)}
      >
        <Button variant="outline" size="sm" class="cal-scope-all" onClick={() => applyScope("all")}>
          {t("app.calendar.scopeAll")}
        </Button>
      </ConfirmDialog>
    </div>
  );
}

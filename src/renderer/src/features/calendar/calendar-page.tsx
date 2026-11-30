// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the planner Calendar page. Merges its sources (planner events and
// dated tasks, routine runs, collection dates) into the CalendarGrid and writes every move, resize, check, drop
// and delete through `window.openbot.planner.apply` with one change group, so ⌘Z reverts it.
import {
  DEFAULT_PLANNER_CALENDAR_SETTINGS,
  DEFAULT_PLANNER_DAY,
  type PlannerOp,
  type PlannerSettings,
  type PlannerTask,
  plannerCalendarSettings,
  plannerDayHours,
} from "@openbot/contracts/planner";
import { dialogOpen } from "@openbot/ui";
import {
  CalendarGrid,
  type CalendarNavigation,
  type CalendarWorkingHours,
} from "@openbot/ui/features/calendar/CalendarGrid";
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
  optimisticItem,
  plannerCompleteOp,
  plannerInboxItem,
  plannerTimingOp,
  plannerTrashOp,
} from "@openbot/ui/features/calendar/calendar-planner";
import type { CalendarSource } from "@openbot/ui/features/calendar/calendar-source";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { z } from "zod";
import { actionToast } from "../../action-toast";
import { playTaskCompletionSound } from "../../completion-sound";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useWindowPage } from "../window/window-page-context";
import { calendarGroupId, createCalendarHistory, editsText } from "./calendar-history";
import { collectionCalendarSource, plannerCalendarSource, routineRunCalendarSource } from "./calendar-sources";

const PREFS_KEY = "openbot:planner-calendar";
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
      tags: z.array(z.string()).catch([]),
      showDone: z.boolean().catch(true),
    })
    .catch({ hidden: [], tags: [], showDone: true }),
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
  const headerFrame = createPageHeaderFrame();
  const history = createCalendarHistory((input) => window.openbot.planner.undo(input));

  const routineSource = routineRunCalendarSource({
    serverId: untrack(() => props.serverId),
    agentName: (agentId) => untrack(() => agentList().find((agent) => agent.id === agentId)?.name),
    channelsSupported: () => untrack(() => channels.supported()),
  });
  const sources: CalendarSource[] = [plannerCalendarSource(), routineSource, collectionCalendarSource()];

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
      const current = nav();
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

  onSettled(() => {
    void reloadInbox();
    void loadSettings();
    let timer = 0;
    const stale = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void reload(true);
        void reloadInbox();
      }, STALE_DELAY_MS);
    };
    const unsubscribes = sources.map((source) => source.subscribe(stale));
    const clock = window.setInterval(() => setNow(new Date()), 60_000);
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "z") return;
      if (event.defaultPrevented || editsText(event.target) || dialogOpen()) return;
      event.preventDefault();
      const redo = event.shiftKey;
      if (redo ? !history.canRedo() : !history.canUndo()) return;
      void (redo ? history.redo() : history.undo()).catch((error: unknown) =>
        actionToast.warning(t("app.calendar.undoFailed"), {
          description: error instanceof Error ? error.message : undefined,
        }),
      );
    };
    window.addEventListener("keydown", keydown);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(clock);
      window.removeEventListener("keydown", keydown);
      for (const unsubscribe of unsubscribes) unsubscribe();
      generation++;
    };
  });

  /* ------------------------------------------------------------ writes */

  async function write(op: PlannerOp, keys: readonly string[], seq = 0): Promise<void> {
    const groupId = calendarGroupId();
    try {
      const result = await window.openbot.planner.apply({ op, groupId });
      committedSeq = Math.max(committedSeq, seq);
      if (result.status === "applied") history.record(result.change.groupId);
    } catch (error) {
      setOverrides((current) => new Map([...current].filter(([key]) => !keys.includes(key))));
      actionToast.warning(t("app.calendar.saveFailed"), {
        description: error instanceof Error ? error.message : undefined,
      });
      void reload(true);
    }
  }

  function override(item: CalendarItem, next: CalendarItem | null): number {
    const seq = ++writeSeq;
    setOverrides((current) => new Map(current).set(item.key, { item: next, seq }));
    return seq;
  }

  function move(item: CalendarItem, timing: CalendarTiming): void {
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
    const op = plannerTrashOp(item);
    if (!op) return;
    void write(op, [item.key], override(item, null));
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
        {...nav()}
        items={items()}
        now={now()}
        workingHours={workingHours()}
        tintWeekends={calendarSettings().tintWeekends}
        filter={filter()}
        tags={tags()}
        state={phase()}
        inbox={inbox()}
        inboxTotal={Math.max(inboxTotal(), inboxTasks().length)}
        inboxOpen={inboxOpen()}
        frame={headerFrame()}
        onNavigate={(next) => {
          setNav(next);
          persist({ view: next.view, daysCount: next.daysCount });
        }}
        onFilterChange={(next) => {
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
      />
    </div>
  );
}

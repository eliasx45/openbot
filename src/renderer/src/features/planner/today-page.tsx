// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page's data. It reads this computer's planner (agenda
// with exact counts, the day's done tasks, This week, settings), the team board and the briefing routines,
// reads again on `planner-changed`, and writes only through `window.openbot.planner` (actor: the user).
// "Move all" is one change: one step of the app-wide ⌘Z (features/undo, WP-UNDO).

import type { Routine } from "@openbot/contracts/ipc";
import type { PlannerAgenda, PlannerDayHours, PlannerTask } from "@openbot/contracts/planner";
import { DEFAULT_PLANNER_DAY, isPlannerChangedEvent, plannerDayHours } from "@openbot/contracts/planner";
import {
  PLANNER_BRIEFING_KINDS,
  type PlannerBriefingKind,
  type PlannerCarryOverTarget,
  type PlannerWeek,
  plannerAddDays,
  plannerBriefingKindOf,
  plannerBriefingTemplate,
  plannerCarryOverChips,
  plannerGreeting,
  plannerLocalDate,
  plannerPlateShows,
  plannerSummaryChips,
} from "@openbot/contracts/planner-today";
import type { MagicLinesHost } from "@openbot/ui/features/notes/magic-lines/magic-host";
import type { NotesHost } from "@openbot/ui/features/notes/notes-host";
import {
  type TodayBot,
  type TodayBriefingSwitch,
  type TodayCardData,
  TodayPage as TodayPageView,
  todayTargets,
} from "@openbot/ui/features/planner/TodayPage";
import { carryOverTargets, stripDays } from "@openbot/ui/features/planner/today-agenda";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, Loading, lazy, onCleanup, onSettled, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { playTaskCompletionSound } from "../../completion-sound";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { desktopMagicLinesHost } from "./magic-lines-port";
import { desktopNotesHost } from "./notes-port";

/**
 * WP-NOTES' day note, loaded with the notes editor only when Today shows (the editor is a big chunk), with
 * Magic Lines ✦ (WP-MAGIC: the calculator, and AI answers when the note or "everywhere" turns them on).
 */
const DayNote = lazy(() =>
  Promise.all([
    import("@openbot/ui/features/notes/LazyNotes"),
    import("@openbot/ui/features/notes/magic-lines/MagicLines"),
  ]).then(([notes, magic]) => ({
    default: (props: { host: NotesHost; magic: MagicLinesHost; date: string }) => (
      <notes.DayNote
        host={props.host}
        date={props.date}
        extension={magic.magicLinesExtension({ host: props.magic, notes: props.host })}
      />
    ),
  })),
);

import { appUndo } from "../undo/app-undo";
import { UndoHistoryButton } from "../undo/UndoHistoryButton";

const STRIP_DAYS = 14;
const RELOAD_MS = 60;
/** Long enough for the summary's word-by-word reveal (6 pieces × 130 ms + 100 ms). */
const REVEAL_MS = 1_500;
const BOTS_POLL_MS = 30_000;
const HIDDEN_KEY = "openbot:planner-today-hidden";
const BRIEFING_BOT_KEY = "openbot:planner-briefing-bot";
const BOT_EVENTS: ReadonlySet<string> = new Set(["queue-changed", "turn-started", "turn-completed", "agents-changed"]);

/** The first Today of this app run plays the summary reveal; later visits show it at once. */
let revealed = false;

type Hidden = { carry?: string; plate?: string };

function readHidden(): Hidden {
  try {
    const value = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeHidden(value: Hidden): void {
  try {
    window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(value));
  } catch {}
}

function readBriefingBot(): string | null {
  try {
    return window.localStorage.getItem(BRIEFING_BOT_KEY);
  } catch {
    return null;
  }
}

function timezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function TodayPage(props: { serverId: string }) {
  const { t, format } = useText();
  const navigation = useNavigation();
  const { agentList } = useAgents();
  const planner = () => window.openbot.planner;
  const notesHost = desktopNotesHost({ agents: agentList, selectAgent: (id) => navigation.selectAgent(id) });
  const magicHost = desktopMagicLinesHost({ agents: agentList });

  const [now, setNow] = createSignal(new Date());
  const today = createMemo(() => plannerLocalDate(now()));
  const [selected, setSelected] = createSignal(untrack(today));
  const [stripStart, setStripStart] = createSignal(untrack(today));
  const [agenda, setAgenda] = createSignal<PlannerAgenda | null>(null);
  const [done, setDone] = createSignal<PlannerTask[]>([]);
  const [week, setWeek] = createSignal<PlannerWeek | null>(null);
  const [todayAgenda, setTodayAgenda] = createSignal<PlannerAgenda | null>(null);
  // Fork (ux sweep): true until the first read answers (or fails), so the body never shows an empty day first.
  const [firstRead, setFirstRead] = createSignal(true);
  const [day, setDay] = createSignal<PlannerDayHours>(DEFAULT_PLANNER_DAY);
  const [hidden, setHidden] = createSignal<Hidden>(readHidden());
  const [busy, setBusy] = createSignal(false);
  const [doneIds, setDoneIds] = createSignal<ReadonlySet<string>>(new Set());
  const [boardBots, setBoardBots] = createSignal<TodayBot[] | null>(null);
  const [waiting, setWaiting] = createSignal<PlannerTask[]>([]);
  const [routines, setRoutines] = createSignal<Routine[]>([]);
  const [briefingBusy, setBriefingBusy] = createSignal(false);
  const [briefingBot, setBriefingBot] = createSignal<string | null>(readBriefingBot());
  // The reveal plays once, on the first load; later changes (a day switch, Move all) show at once.
  const [reveal, setReveal] = createSignal(!revealed);
  revealed = true;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  // The briefing bot: the one picked here, else the first agent.
  const chosenBot = createMemo(() => {
    const chosen = briefingBot();
    return chosen && agentList().some((agent) => agent.id === chosen) ? chosen : (agentList()[0]?.id ?? null);
  });

  /* ---------- reads ---------- */

  let reads = 0;
  // Solid 2 shows signal writes at the next flush, so callers pass the day they just picked.
  const load = (date = untrack(selected)) => {
    const current = ++reads;
    const day0 = plannerLocalDate(new Date());
    void Promise.all([
      planner().agenda({ date }),
      planner().listTasks({ status: ["done"], dueFrom: date, dueTo: date, limit: 200 }),
      planner().week({ date }),
      date === day0 ? null : planner().agenda({ date: day0 }),
      planner().settings(),
      planner().listTasks({ draftState: "ready", limit: 100 }),
    ]).then(
      ([dayAgenda, finished, thisWeek, ofToday, settings, ready]) => {
        if (current !== reads) return;
        setAgenda(dayAgenda);
        if (untrack(reveal) && !revealTimer) revealTimer = setTimeout(() => setReveal(false), REVEAL_MS);
        setDone(finished.tasks);
        setWeek(thisWeek);
        setTodayAgenda(ofToday ?? dayAgenda);
        setDay(plannerDayHours(settings));
        setWaiting(ready.tasks);
        setDoneIds(new Set<string>());
        setFirstRead(false);
      },
      () => setFirstRead(false),
    );
  };
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  const reload = () => {
    if (reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      load();
    }, RELOAD_MS);
  };

  const loadBots = () => {
    void window.openbot.agent.forkTeamBoard({ leadId: null, hours: 24 }, props.serverId).then(
      (board) => {
        const bots = new Map<string, TodayBot>();
        const bot = (agentId: string, name: string) => {
          const known = bots.get(agentId);
          if (known) return known;
          const entry: TodayBot = { agentId, name, activity: "idle", worked: 0, waiting: [] };
          bots.set(agentId, entry);
          return entry;
        };
        for (const lead of board.leads) {
          const leader = bot(lead.leadId, lead.leadName);
          leader.worked += lead.rows.length;
          for (const row of lead.rows) {
            const mate = bot(row.teammateId, row.teammateName);
            if (row.activity === "working" || (row.activity === "queued" && mate.activity !== "working"))
              mate.activity = row.activity;
            if (row.report) mate.worked += 1;
          }
        }
        setBoardBots([...bots.values()]);
      },
      () => setBoardBots([]),
    );
  };

  let routineReads = 0;
  const loadRoutines = (agentId = untrack(chosenBot)) => {
    const current = ++routineReads;
    if (!agentId) return setRoutines([]);
    void window.openbot.agent.listRoutines(agentId, props.serverId).then(
      (list) => current === routineReads && setRoutines(list),
      () => current === routineReads && setRoutines([]),
    );
  };
  createEffect(chosenBot, (agentId) => {
    loadRoutines(agentId);
  });

  onSettled(() => {
    load();
    loadBots();
    let botTimer: ReturnType<typeof setTimeout> | null = null;
    const stopEvents = onScopedAgentEvent(window.openbot.agent, (scoped) => {
      const event = scoped.event;
      if (isPlannerChangedEvent(event)) reload();
      else if (event.type === "routines-changed") loadRoutines();
      else if (BOT_EVENTS.has(event.type) && !botTimer)
        botTimer = setTimeout(() => {
          botTimer = null;
          loadBots();
        }, 800);
    });
    const poll = setInterval(loadBots, BOTS_POLL_MS);
    // The clock: the greeting, the plate card's time and the day change at midnight.
    const clock = setInterval(() => {
      const before = untrack(today);
      const time = new Date();
      const next = plannerLocalDate(time);
      setNow(time);
      if (next === before) return;
      if (untrack(selected) === before) setSelected(next);
      if (untrack(stripStart) === before) setStripStart(next);
      load(untrack(selected) === before ? next : untrack(selected));
    }, 30_000);
    return () => {
      stopEvents();
      clearInterval(poll);
      clearInterval(clock);
      if (botTimer) clearTimeout(botTimer);
    };
  });
  onCleanup(() => {
    reads += 1;
    if (reloadTimer) clearTimeout(reloadTimer);
    if (revealTimer) clearTimeout(revealTimer);
  });

  /* ---------- writes ---------- */

  const dayName = (target: PlannerCarryOverTarget) => {
    if (target === "someday") return t("app.today.someday");
    if (target === today()) return t("app.today.title");
    if (target === plannerAddDays(today(), 1)) return t("app.today.tomorrow");
    return format.date(new Date(`${target}T12:00:00`), { weekday: "long", month: "short", day: "numeric" });
  };

  // Fork (WP-UNDO): the toast's Undo goes through the app's one undo manager (it shows what was undone).
  const undo = (groupId: string) => void appUndo.step("planner", groupId, "undo");

  const move = (input: { from: string; to: PlannerCarryOverTarget; ids?: string[]; includeEarlier?: boolean }) => {
    if (busy()) return;
    setBusy(true);
    void planner()
      .carryOver(input)
      .then(
        (result) => {
          if (result.status !== "applied") return;
          actionToast.success(
            t("app.today.moved", {
              count: result.moved,
              shown: format.number(result.moved),
              day: dayName(input.to),
            }),
            {
              action: { label: t("app.today.undo"), onClick: () => undo(result.groupId) },
            },
          );
        },
        () => actionToast.error(t("app.today.moveFailed")),
      )
      .finally(() => setBusy(false));
  };

  const onMoveAll = (card: "carry" | "plate", to?: PlannerCarryOverTarget) => {
    const day0 = today();
    if (card === "carry") move({ from: plannerAddDays(day0, -1), to: to ?? day0, includeEarlier: true });
    else move({ from: day0, to: to ?? plannerAddDays(day0, 1), includeEarlier: false });
  };
  const onMoveOne = (card: "carry" | "plate", task: PlannerTask) => {
    const day0 = today();
    const from = task.due?.date ?? day0;
    move({ from, to: card === "carry" ? day0 : plannerAddDays(day0, 1), ids: [task.id], includeEarlier: false });
  };
  const onHide = (card: "carry" | "plate") => {
    const next = { ...hidden(), [card]: today() };
    writeHidden(next);
    setHidden(next);
  };
  const onToggle = (task: PlannerTask, isDone: boolean) => {
    setDoneIds((ids) => {
      const next = new Set(ids);
      if (isDone) next.add(task.id);
      else next.delete(task.id);
      return next;
    });
    void planner()
      .apply({ op: { kind: "complete", id: task.id, done: isDone } })
      .catch(() => setDoneIds(new Set<string>()));
  };
  const onAdd = (title: string) => {
    void planner()
      .apply({ op: { kind: "create", entity: "task", item: { title, due: { date: selected() }, source: "ui" } } })
      .catch(() => actionToast.error(t("app.today.addFailed")));
  };
  const onMoreDue = () => {
    const current = agenda();
    if (!current) return;
    void planner()
      .listTasks({ dueFrom: current.from, dueTo: current.to, limit: 200, cursor: String(current.due.length) })
      .then((page) => {
        if (agenda() !== current) return;
        setAgenda({ ...current, due: [...current.due, ...page.tasks] });
      });
  };

  const onBriefing = (kind: PlannerBriefingKind, on: boolean) => {
    const agentId = chosenBot();
    if (!agentId || briefingBusy()) return;
    setBriefingBusy(true);
    const existing = routines().filter((routine) => plannerBriefingKindOf(routine.instruction) === kind);
    const template = plannerBriefingTemplate(kind);
    const work = on
      ? existing.length > 0
        ? Promise.all(
            existing.map((routine) =>
              window.openbot.agent.updateRoutine({ agentId, routineId: routine.id, active: true }, props.serverId),
            ),
          )
        : window.openbot.agent.createRoutine(
            {
              agentId,
              name: template.name,
              instruction: template.instruction,
              active: true,
              timezone: timezone(),
              schedule: template.schedule,
              missedPolicy: template.missedPolicy,
              runIn: template.runIn,
            },
            props.serverId,
          )
      : Promise.all(
          existing.map((routine) =>
            window.openbot.agent.updateRoutine({ agentId, routineId: routine.id, active: false }, props.serverId),
          ),
        );
    void work
      .then(
        () => loadRoutines(agentId),
        () => actionToast.error(t("app.today.briefings.failed")),
      )
      .finally(() => setBriefingBusy(false));
  };
  const onBriefingBot = (agentId: string) => {
    try {
      window.localStorage.setItem(BRIEFING_BOT_KEY, agentId);
    } catch {}
    setBriefingBot(agentId);
    loadRoutines(agentId);
  };

  /* ---------- derived ---------- */

  const agentName = (agentId: string) => agentList().find((agent) => agent.id === agentId)?.name;
  const strip = createMemo(() => stripDays(stripStart(), STRIP_DAYS));
  const summary = createMemo(() => {
    const current = agenda();
    const chips = current ? plannerSummaryChips(current.counts) : [];
    if (current && current.from !== today())
      return { lead: t("app.today.dayHas"), empty: t("app.today.dayNothing"), chips };
    const greeting = plannerGreeting(now());
    const hello =
      greeting === "morning"
        ? t("app.today.hello.morning")
        : greeting === "afternoon"
          ? t("app.today.hello.afternoon")
          : t("app.today.hello.evening");
    return {
      lead: t("app.today.youHave", { hello }),
      empty: t("app.today.nothingPlanned", { hello }),
      chips,
    };
  });
  const carry = createMemo((): TodayCardData | null => {
    const current = todayAgenda();
    if (!current || selected() !== today() || hidden().carry === today() || current.counts.overdue === 0) return null;
    const yesterday = plannerAddDays(today(), -1);
    const onlyYesterday = current.overdue.every((task) => task.due?.date === yesterday);
    return {
      title: onlyYesterday ? t("app.today.carry.title") : t("app.today.carry.titleEarlier"),
      chips: plannerCarryOverChips(current.counts),
      tasks: current.overdue,
      total: current.counts.overdue,
      moveAllLabel: t("app.today.carry.moveAll"),
      moveOneLabel: (task) => t("app.today.carry.moveOne", { title: task.title }),
      targets: todayTargets(today(), carryOverTargets(today(), plannerAddDays(today(), 1)), (to) =>
        t("app.today.moveTo", { day: dayName(to) }),
      ),
    };
  });
  const plate = createMemo((): TodayCardData | null => {
    const current = todayAgenda();
    if (!current || selected() !== today() || hidden().plate === today()) return null;
    if (!plannerPlateShows(now(), day()) || current.counts.due === 0) return null;
    return {
      title: t("app.today.plate.title"),
      chips: plannerSummaryChips({ ...current.counts, events: 0 }),
      tasks: current.due,
      total: current.counts.due,
      moveAllLabel: t("app.today.plate.moveAll"),
      moveOneLabel: (task) => t("app.today.plate.moveOne", { title: task.title }),
      targets: todayTargets(today(), carryOverTargets(today(), plannerAddDays(today(), 2)), (to) =>
        t("app.today.moveTo", { day: dayName(to) }),
      ),
    };
  });
  const bots = createMemo((): TodayBot[] | null => {
    const fromBoard = boardBots();
    if (fromBoard === null) return null;
    const byId = new Map(fromBoard.map((entry) => [entry.agentId, { ...entry, waiting: [...entry.waiting] }]));
    for (const task of waiting())
      for (const draft of task.drafts) {
        if (draft.state !== "ready") continue;
        const entry = byId.get(draft.agentId) ?? {
          agentId: draft.agentId,
          name: agentName(draft.agentId) ?? draft.agentId,
          activity: "idle" as const,
          worked: 0,
          waiting: [],
        };
        entry.waiting.push({ taskId: task.id, title: task.title, kind: draft.kind });
        byId.set(draft.agentId, entry);
      }
    const agents = new Map(agentList().map((agent) => [agent.id, agent]));
    const rank = { working: 0, queued: 1, idle: 2 } as const;
    return [...byId.values()]
      .filter((entry) => entry.activity !== "idle" || entry.worked > 0 || entry.waiting.length > 0)
      .map((entry) => ({
        ...entry,
        agent: agents.get(entry.agentId),
        name: agents.get(entry.agentId)?.name ?? entry.name,
      }))
      .sort((left, right) => rank[left.activity] - rank[right.activity] || right.waiting.length - left.waiting.length);
  });
  const briefings = createMemo((): TodayBriefingSwitch[] =>
    PLANNER_BRIEFING_KINDS.map((kind) => ({
      kind,
      on: routines().some((routine) => routine.active && plannerBriefingKindOf(routine.instruction) === kind),
    })),
  );
  const botChoices = createMemo(() => agentList().map((agent) => ({ id: agent.id, name: agent.name })));

  return (
    <div class="today-page-scroll">
      <TodayPageView
        headerActions={<UndoHistoryButton agents={agentList()} />}
        today={today()}
        selected={selected()}
        strip={strip()}
        agenda={agenda()}
        loading={firstRead()}
        done={done()}
        week={week()}
        summary={summary()}
        reveal={reveal()}
        carry={carry()}
        plate={plate()}
        busy={busy()}
        doneIds={doneIds()}
        bots={bots()}
        briefings={briefings()}
        briefingBusy={briefingBusy()}
        briefingBot={chosenBot()}
        botChoices={botChoices()}
        agentName={agentName}
        onSelect={(date) => {
          setSelected(date);
          if (date < stripStart() || date >= plannerAddDays(stripStart(), STRIP_DAYS)) setStripStart(date);
          load(date);
        }}
        onShiftStrip={(days) => setStripStart((start) => plannerAddDays(start, days))}
        onMoveAll={onMoveAll}
        onMoveOne={onMoveOne}
        onHide={onHide}
        onToggle={onToggle}
        onCompleteSound={() => playTaskCompletionSound()}
        onAdd={onAdd}
        dayNote={(date) => (
          <Loading>
            <DayNote host={notesHost} magic={magicHost} date={date} />
          </Loading>
        )}
        onMoreDue={onMoreDue}
        onOpenBot={(agentId) => navigation.selectAgent(agentId)}
        onBriefing={onBriefing}
        onBriefingBot={onBriefingBot}
      />
    </div>
  );
}

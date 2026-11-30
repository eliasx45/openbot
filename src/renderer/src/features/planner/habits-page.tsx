// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits page's data. It reads this computer's
// habits (`planner:habits`, each with its streak, month rate and dots) and the open habit's two weeks of history,
// reads again on `planner-changed`, and writes only through `window.openbot.planner.apply` as the user: the
// checkbox is `complete` (logs the day, moves to the next day), a history day is `habit` (back-fill), the repeat
// editor is an `update` of `repeat` (and the due day). Each write is its own group: one step of the app-wide ⌘Z
// (WP-UNDO's manager; History is in the header). A tick shows in the click's frame (an optimistic copy until the
// read).

import type { PlannerHabitEntry, PlannerOp, PlannerRepeatRule } from "@openbot/contracts/planner";
import { isPlannerChangedEvent } from "@openbot/contracts/planner";
import {
  type HabitDot,
  habitAddDays,
  habitRepeatPatch,
  type PlannerHabit,
  type PlannerHabitList,
} from "@openbot/contracts/planner-habits";
import { plannerLocalDate } from "@openbot/contracts/planner-today";
import { HabitsPage as HabitsPageView } from "@openbot/ui/features/planner/HabitsPage";
import {
  HABIT_GROUP_BYS,
  HABIT_STRIP_DAYS,
  type HabitGroupBy,
  habitWeekStart,
} from "@openbot/ui/features/planner/habits-model";
import { useText } from "@openbot/ui/text";
import { createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { playTaskCompletionSound } from "../../completion-sound";
import { useAgents } from "../agents/agents-context";
import { appUndo } from "../undo/app-undo";
import { UndoHistoryButton } from "../undo/UndoHistoryButton";
import { createPageHeaderFrame } from "../window/page-header-frame";

const RELOAD_MS = 60;
const GROUP_KEY = "openbot:planner-habits-group";

function readGroupBy(): HabitGroupBy {
  try {
    const stored = window.localStorage.getItem(GROUP_KEY);
    return HABIT_GROUP_BYS.find((value) => value === stored) ?? "date";
  } catch {
    return "date";
  }
}

function newGroupId(): string {
  return `habits:${crypto.randomUUID()}`;
}

/** The habit as it will look after a tick, so the click's frame shows it (the store's read replaces it). */
export function optimisticHabit(habit: PlannerHabit, done: boolean, today: string): PlannerHabit {
  const { stats } = habit;
  const dots: HabitDot[] = stats.dots.map((dot) =>
    dot.date === today ? { date: dot.date, state: done ? "done" : stats.state === "ahead" ? "off" : "upcoming" } : dot,
  );
  if (done)
    return {
      ...habit,
      stats: {
        ...stats,
        streak: stats.streak + 1,
        best: Math.max(stats.best, stats.streak + 1),
        total: stats.total + 1,
        state: "done",
        doneToday: true,
        dots,
      },
    };
  return {
    ...habit,
    stats: {
      ...stats,
      streak: Math.max(0, stats.streak - 1),
      total: Math.max(0, stats.total - 1),
      state: "due",
      doneToday: false,
      dots,
    },
  };
}

export function HabitsPage(props: { onBack?: () => void }) {
  const { t } = useText();
  const frame = createPageHeaderFrame();
  const { agentList } = useAgents();
  const planner = () => window.openbot.planner;
  const [list, setList] = createSignal<PlannerHabitList | null>(null);
  const [groupBy, setGroupBy] = createSignal<HabitGroupBy>(readGroupBy());
  const [tag, setTag] = createSignal<string | null>(null);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [stripEnd, setStripEnd] = createSignal(habitAddDays(habitWeekStart(plannerLocalDate(new Date())), 6));
  const [selectedDay, setSelectedDay] = createSignal<string | null>(null);
  const [history, setHistory] = createSignal<PlannerHabitEntry[] | null>(null);
  let alive = true;

  let reads = 0;
  const load = () => {
    const current = ++reads;
    void planner()
      .habits({})
      .then(
        (next) => {
          if (alive && current === reads) setList(next);
        },
        () => {
          if (alive && current === reads && untrack(list) === null)
            setList({ today: plannerLocalDate(new Date()), habits: [], dueToday: 0, doneToday: 0 });
        },
      );
  };
  let historyReads = 0;
  const loadHistory = (id = untrack(selectedId), end = untrack(stripEnd)) => {
    const current = ++historyReads;
    if (!id) return setHistory(null);
    const from = habitAddDays(habitWeekStart(end), 7 - HABIT_STRIP_DAYS);
    void planner()
      .habitHistory({ id, from, to: end })
      .then(
        (found) => alive && current === historyReads && setHistory(found.entries),
        () => alive && current === historyReads && setHistory([]),
      );
  };
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  const reload = () => {
    if (reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      load();
      loadHistory();
    }, RELOAD_MS);
  };

  /* ---------- writes ---------- */

  const write = (op: PlannerOp, onDone?: (groupId: string) => void) => {
    const groupId = newGroupId();
    void planner()
      .apply({ op, groupId })
      .then(
        () => {
          onDone?.(groupId);
          load();
          loadHistory();
        },
        (error: unknown) => {
          actionToast.warning(error instanceof Error ? error.message : t("app.habits.failed"));
          load();
          loadHistory();
        },
      );
  };
  const patchList = (id: string, change: (habit: PlannerHabit) => PlannerHabit) =>
    setList((current) =>
      current
        ? { ...current, habits: current.habits.map((habit) => (habit.task.id === id ? change(habit) : habit)) }
        : current,
    );

  const onToggle = (habit: PlannerHabit, done: boolean) => {
    const today = untrack(list)?.today ?? plannerLocalDate(new Date());
    patchList(habit.task.id, (current) => optimisticHabit(current, done, today));
    write({ kind: "complete", id: habit.task.id, done });
  };
  const onToggleDay = (habit: PlannerHabit, date: string, done: boolean) => {
    setHistory((entries) =>
      done
        ? [...(entries ?? []), { date, at: new Date().toISOString() }]
        : (entries ?? []).filter((entry) => entry.date !== date),
    );
    write({ kind: "habit", id: habit.task.id, date, done });
  };
  const onCreate = () => {
    const today = untrack(list)?.today ?? plannerLocalDate(new Date());
    const groupId = newGroupId();
    void planner()
      .apply({
        op: {
          kind: "create",
          entity: "task",
          item: {
            title: t("app.habits.newTitle"),
            status: "todo",
            due: { date: today },
            repeat: { every: "day", interval: 1, start: today },
            source: "ui",
          },
        },
        groupId,
      })
      .then(
        (result) => {
          const id = result.status === "applied" ? result.refs[0]?.id : undefined;
          if (id) {
            setSelectedId(id);
            setSelectedDay(null);
            loadHistory(id);
          }
          load();
        },
        () => actionToast.error(t("app.habits.failed")),
      );
  };
  const onRename = (habit: PlannerHabit, title: string) =>
    write({ kind: "update", entity: "task", id: habit.task.id, patch: { title } });
  const onSaveRule = (habit: PlannerHabit, rule: PlannerRepeatRule | null) => {
    const today = untrack(list)?.today ?? plannerLocalDate(new Date());
    const patch = habitRepeatPatch(habit.task, rule, today);
    write({ kind: "update", entity: "task", id: habit.task.id, patch }, (groupId) => {
      if (rule !== null) return;
      if (untrack(selectedId) === habit.task.id) setSelectedId(null);
      // Fork (WP-UNDO): the toast's Undo goes through the app's one undo manager, like ⌘Z.
      actionToast.success(t("app.habits.stopped", { title: habit.task.title }), {
        action: { label: t("app.habits.undo"), onClick: () => void appUndo.step("planner", groupId, "undo") },
      });
    });
  };

  onSettled(() => {
    load();
    const stopEvents = onScopedAgentEvent(window.openbot.agent, (scoped) => {
      if (scoped.serverId === "local" && isPlannerChangedEvent(scoped.event)) reload();
    });
    // The day changes at midnight: read again so "today", the dots and the states move on.
    let day = plannerLocalDate(new Date());
    const clock = setInterval(() => {
      const next = plannerLocalDate(new Date());
      if (next === day) return;
      day = next;
      load();
    }, 30_000);
    return () => {
      stopEvents();
      clearInterval(clock);
    };
  });
  onCleanup(() => {
    alive = false;
    if (reloadTimer) clearTimeout(reloadTimer);
  });

  return (
    <HabitsPageView
      list={list()}
      groupBy={groupBy()}
      tag={tag()}
      selectedId={selectedId()}
      history={history()}
      stripEnd={stripEnd()}
      selectedDay={selectedDay()}
      frame={frame()}
      onBack={props.onBack}
      headerActions={<UndoHistoryButton agents={agentList()} />}
      onGroupBy={(value) => {
        try {
          window.localStorage.setItem(GROUP_KEY, value);
        } catch {}
        setGroupBy(value);
      }}
      onTag={setTag}
      onSelect={(id) => {
        setSelectedId(id);
        setSelectedDay(null);
        const end = habitAddDays(habitWeekStart(untrack(list)?.today ?? plannerLocalDate(new Date())), 6);
        setStripEnd(end);
        setHistory(null);
        loadHistory(id, end);
      }}
      onStrip={(end) => {
        setStripEnd(end);
        loadHistory(untrack(selectedId), end);
      }}
      onSelectDay={setSelectedDay}
      onToggle={onToggle}
      onToggleDay={onToggleDay}
      onCompleteSound={() => playTaskCompletionSound()}
      onCreate={onCreate}
      onRename={onRename}
      onSaveRule={onSaveRule}
    />
  );
}

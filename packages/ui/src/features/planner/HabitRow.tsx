// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): one habit on the Habits page (Woday's row).
// - The checkbox: only today's (or an overdue) day can be checked; a habit whose next day is ahead shows a faded
//   box ("Not due yet"); done today, a click takes it back. Ticking fills the box in 67 ms (WP-MOTION's
//   `CheckboxComplete`) and the streak, dots and rate change in the click's frame.
// - The flame with the streak opens the repeat editor; then the next day with a countdown, the best streak (when
//   higher), the rule, the target ("12/100 · 12%" with a pie) and "80% this month".
// - Seven dots on the right: filled done, hollow grey missed, hollow accent still to come.
// The row never animates in or out, and moving to another group happens in one frame (REPORT §3a).

import type { HabitDot, PlannerHabit } from "@openbot/contracts/planner-habits";
import { habitAnchor } from "@openbot/contracts/planner-habits";
import { Bell, Button, Flame, Trophy } from "@openbot/ui";
import { For, Show } from "solid-js";
import { CheckboxComplete, ProgressPie } from "../../planner-motion/CheckboxComplete";
import { useText } from "../../text";
import { habitNextLabel, habitRuleLabel } from "./habits-model";

export interface HabitRowProps {
  habit: PlannerHabit;
  today: string;
  selected: boolean;
  onToggle: (done: boolean) => void;
  onComplete?: (() => void) | undefined;
  onOpen: () => void;
  onEditRule: (anchor: HTMLElement) => void;
}

/** "Mon" / "Monday" and "Mar 15" in the app's language, for rule words. */
export function useHabitWords() {
  const { t, format } = useText();
  const weekdayName = (weekday: number, length: "short" | "long") =>
    format.date(new Date(2026, 10, 1 + weekday, 12), { weekday: length });
  const monthDay = (month: number, day: number) =>
    format.date(new Date(2026, month - 1, day, 12), { month: "short", day: "numeric" });
  const shortDate = (date: string) =>
    format.date(new Date(`${date}T12:00:00`), { weekday: "short", month: "short", day: "numeric" });
  return {
    rule: (habit: PlannerHabit) =>
      habit.task.repeat ? habitRuleLabel(habit.task.repeat, habitAnchor(habit.task), t, weekdayName, monthDay) : "",
    next: (habit: PlannerHabit, today: string) => habitNextLabel(habit.stats.next, today, t, shortDate),
    shortDate,
  };
}

export function HabitDots(props: { dots: readonly HabitDot[] }) {
  const { t } = useText();
  const words = useHabitWords();
  const label = (dot: HabitDot) => {
    const date = words.shortDate(dot.date);
    switch (dot.state) {
      case "done":
        return t("app.habits.dot.done", { date });
      case "missed":
        return t("app.habits.dot.missed", { date });
      case "upcoming":
        return t("app.habits.dot.upcoming", { date });
      case "off":
        return t("app.habits.dot.off", { date });
    }
  };
  return (
    <span class="habit-dots" role="img" aria-label={props.dots.map(label).join(", ")}>
      <For each={props.dots} keyed={(dot) => dot.date}>
        {(dot) => <span class="habit-dot" data-state={dot().state} title={label(dot())} />}
      </For>
    </span>
  );
}

export function HabitRow(props: HabitRowProps) {
  const { t, format } = useText();
  const words = useHabitWords();
  const stats = () => props.habit.stats;
  const checked = () => stats().state === "done" || stats().state === "ended";
  const ahead = () => stats().state === "ahead";
  const target = () => stats().target;
  const checkTitle = () =>
    ahead()
      ? t("app.habits.notDue")
      : stats().state === "done"
        ? t("app.habits.doneToday")
        : stats().state === "ended"
          ? t("app.habits.ended")
          : undefined;
  return (
    <div
      class="habit-row"
      data-id={props.habit.task.id}
      data-state={stats().state}
      data-selected={props.selected ? "" : undefined}
    >
      <span class="habit-row-check" title={checkTitle()}>
        <CheckboxComplete
          class="habit-check"
          checked={checked()}
          disabled={ahead() || stats().state === "ended"}
          onChange={(done) => props.onToggle(done)}
          onComplete={() => props.onComplete?.()}
          label={<span class="habit-sr">{t("app.habits.checkLabel", { title: props.habit.task.title })}</span>}
        />
      </span>
      <span class="habit-row-main">
        <Button type="button" variant="ghost" size="xs" class="habit-row-title" onClick={props.onOpen}>
          {props.habit.task.title}
        </Button>
        <span class="habit-row-meta">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="habit-streak"
            data-hot={stats().streak > 0 ? "" : undefined}
            aria-label={t("app.habits.streakLabel", { count: stats().streak })}
            onClick={(event: MouseEvent) => {
              if (event.currentTarget instanceof HTMLElement) props.onEditRule(event.currentTarget);
            }}
          >
            <Flame aria-hidden="true" />
            {format.number(stats().streak)}
          </Button>
          <span class="habit-meta" data-kind="next" data-overdue={stats().state === "overdue" ? "" : undefined}>
            {words.next(props.habit, props.today)}
            <Show when={props.habit.task.due?.time}>{(time) => ` · ${time()}`}</Show>
          </span>
          <Show when={stats().best > stats().streak}>
            <span class="habit-meta" title={t("app.habits.bestLabel", { count: stats().best })}>
              <Trophy aria-hidden="true" />
              {format.number(stats().best)}
            </span>
          </Show>
          <span class="habit-meta">{words.rule(props.habit)}</span>
          <Show when={target()}>
            {(goal) => (
              <span class="habit-meta" data-kind="target">
                <ProgressPie
                  class="habit-pie"
                  done={stats().total}
                  total={goal()}
                  label={t("app.habits.targetLabel", { done: stats().total, target: goal() })}
                />
                {t("app.habits.target", {
                  done: format.number(stats().total),
                  target: format.number(goal()),
                  percent: format.percent(Math.min(1, stats().total / goal())),
                })}
              </span>
            )}
          </Show>
          <Show when={stats().month.percent}>
            {(percent) => (
              <span class="habit-meta">{t("app.habits.thisMonth", { percent: format.percent(percent() / 100) })}</span>
            )}
          </Show>
          <Show when={stats().month.percent === 0}>
            <span class="habit-meta">{t("app.habits.thisMonth", { percent: format.percent(0) })}</span>
          </Show>
          <Show when={props.habit.task.repeat?.habit?.remindAt}>
            {(time) => (
              <span class="habit-meta" title={t("app.habits.reminderAt", { time: time() })}>
                <Bell aria-hidden="true" />
                {time()}
              </span>
            )}
          </Show>
        </span>
      </span>
      <HabitDots dots={stats().dots} />
    </div>
  );
}

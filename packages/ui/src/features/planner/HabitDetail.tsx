// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): a habit in the side pane (Woday's detail).
// Badges: streak, best, rule (click streak or rule: the repeat editor), target, this month's rate, reminder.
// The history strip: two weeks, Monday first, with ‹ › and Today. Its days are highlighted when the habit is
// due; done days show a flame. Click a day to select it: the checkbox then ticks or unticks that day (fill in a
// missed day, which fixes the streak); click it again to go back to the current day. Paging the strip and
// selecting a day change in one frame (REPORT §3a).

import type { PlannerHabitEntry } from "@openbot/contracts/planner";
import { habitAddDays, type PlannerHabit } from "@openbot/contracts/planner-habits";
import { Bell, Button, ChevronLeft, ChevronRight, Flame, IconButton, Input, Repeat, Trophy, X } from "@openbot/ui";
import { createMemo, For, Show, untrack } from "solid-js";
import { CheckboxComplete, ProgressPie } from "../../planner-motion/CheckboxComplete";
import { useText } from "../../text";
import { HabitDots, useHabitWords } from "./HabitRow";
import { HABIT_STRIP_DAYS, habitStripDays, habitWeekStart } from "./habits-model";

export interface HabitDetailProps {
  habit: PlannerHabit;
  today: string;
  /** The history rows of the shown weeks (null while they load). */
  history: readonly PlannerHabitEntry[] | null;
  /** The last day of the strip's last week. */
  stripEnd: string;
  selectedDay: string | null;
  onStrip: (end: string) => void;
  onSelectDay: (date: string | null) => void;
  onToggle: (done: boolean) => void;
  onToggleDay: (date: string, done: boolean) => void;
  onComplete?: (() => void) | undefined;
  onRename: (title: string) => void;
  onEditRule: (anchor: HTMLElement) => void;
  onStop: () => void;
  onClose: () => void;
}

export function HabitDetail(props: HabitDetailProps) {
  const { t, format } = useText();
  const words = useHabitWords();
  const stats = () => props.habit.stats;
  const days = createMemo(() => habitStripDays(props.habit.task, props.history ?? [], props.stripEnd, props.today));
  const selected = () => days().find((day) => day.date === props.selectedDay) ?? null;
  const dayLabel = (date: string) =>
    format.date(new Date(`${date}T12:00:00`), { weekday: "long", month: "long", day: "numeric" });
  const range = () => {
    const list = days();
    const first = list[0]?.date ?? props.stripEnd;
    const last = list.at(-1)?.date ?? props.stripEnd;
    return `${words.shortDate(first)} – ${words.shortDate(last)}`;
  };
  const stripState = (state: string) => {
    switch (state) {
      case "done":
        return t("app.habits.strip.done");
      case "missed":
        return t("app.habits.strip.missed");
      case "due":
        return t("app.habits.strip.due");
      case "upcoming":
        return t("app.habits.strip.upcoming");
      default:
        return t("app.habits.strip.off");
    }
  };
  const editRule = (event: MouseEvent) => {
    if (event.currentTarget instanceof HTMLElement) props.onEditRule(event.currentTarget);
  };
  const rename = (value: string) => {
    const title = value.trim();
    if (title !== "" && title !== props.habit.task.title) props.onRename(title);
  };
  const thisWeek = () => habitAddDays(habitWeekStart(props.today), 6);

  return (
    <div class="habit-detail">
      <div class="habit-detail-bar">
        <IconButton variant="ghost" size="icon-sm" label={t("app.habits.close")} onClick={props.onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div class="habit-detail-content">
        <div class="habit-detail-head" data-state={stats().state}>
          <Show
            when={selected()}
            fallback={
              <CheckboxComplete
                class="habit-check"
                checked={stats().state === "done" || stats().state === "ended"}
                disabled={stats().state === "ahead" || stats().state === "ended"}
                onChange={props.onToggle}
                onComplete={() => props.onComplete?.()}
                label={<span class="habit-sr">{t("app.habits.checkLabel", { title: props.habit.task.title })}</span>}
              />
            }
          >
            {(day) => (
              <CheckboxComplete
                class="habit-check"
                checked={day().state === "done"}
                disabled={day().date > props.today}
                onChange={(done) => props.onToggleDay(day().date, done)}
                onComplete={() => props.onComplete?.()}
                label={<span class="habit-sr">{t("app.habits.checkDay", { date: dayLabel(day().date) })}</span>}
              />
            )}
          </Show>
          <Show when={`${props.habit.task.id}\n${props.habit.task.title}`} keyed>
            <Input
              class="habit-detail-title"
              aria-label={t("app.habits.name")}
              defaultValue={untrack(() => props.habit.task.title)}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter" && event.currentTarget instanceof HTMLInputElement) {
                  event.preventDefault();
                  rename(event.currentTarget.value);
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event: FocusEvent) => {
                if (event.currentTarget instanceof HTMLInputElement) rename(event.currentTarget.value);
              }}
            />
          </Show>
        </div>
        <p class="habit-detail-day">
          {selected()
            ? t("app.habits.selectedDay", { date: dayLabel(selected()?.date ?? props.today) })
            : words.next(props.habit, props.today)}
        </p>
        <div class="habit-badges">
          <Button type="button" variant="secondary" size="xs" class="habit-badge" data-hot="" onClick={editRule}>
            <Flame aria-hidden="true" />
            {t("app.habits.streakLabel", { count: stats().streak })}
          </Button>
          <span class="habit-badge">
            <Trophy aria-hidden="true" />
            {t("app.habits.bestLabel", { count: stats().best })}
          </span>
          <Button type="button" variant="secondary" size="xs" class="habit-badge" onClick={editRule}>
            <Repeat aria-hidden="true" />
            {words.rule(props.habit)}
          </Button>
          <Show when={stats().target}>
            {(goal) => (
              <span class="habit-badge">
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
          <Show when={stats().month.percent !== null}>
            <span class="habit-badge">
              {t("app.habits.thisMonth", { percent: format.percent((stats().month.percent ?? 0) / 100) })}
            </span>
          </Show>
          <Show when={props.habit.task.repeat?.habit?.remindAt}>
            {(time) => (
              <Button type="button" variant="secondary" size="xs" class="habit-badge" onClick={editRule}>
                <Bell aria-hidden="true" />
                {time()}
              </Button>
            )}
          </Show>
        </div>
        <section class="habit-history" aria-label={t("app.habits.history")}>
          <div class="habit-history-bar">
            <span class="habit-history-range">{range()}</span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={props.stripEnd === thisWeek()}
              onClick={() => props.onStrip(thisWeek())}
            >
              {t("app.habits.todayButton")}
            </Button>
            <IconButton
              variant="ghost"
              size="icon-sm"
              label={t("app.habits.earlier")}
              onClick={() => props.onStrip(habitAddDays(props.stripEnd, -7))}
            >
              <ChevronLeft />
            </IconButton>
            <IconButton
              variant="ghost"
              size="icon-sm"
              label={t("app.habits.later")}
              disabled={props.stripEnd >= thisWeek()}
              onClick={() => props.onStrip(habitAddDays(props.stripEnd, 7))}
            >
              <ChevronRight />
            </IconButton>
          </div>
          <div class="habit-strip" style={{ "--habit-strip-days": String(HABIT_STRIP_DAYS / 2) }}>
            <For each={days()} keyed={(day) => day.date}>
              {(day) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="habit-strip-day"
                  data-state={day().state}
                  data-scheduled={day().scheduled ? "" : undefined}
                  data-today={day().date === props.today ? "" : undefined}
                  data-late={day().late ? "" : undefined}
                  aria-pressed={props.selectedDay === day().date ? "true" : "false"}
                  aria-label={`${dayLabel(day().date)}: ${stripState(day().state)}`}
                  disabled={day().date > props.today}
                  onClick={() => props.onSelectDay(props.selectedDay === day().date ? null : day().date)}
                >
                  <span class="habit-strip-weekday">
                    {format.date(new Date(`${day().date}T12:00:00`), { weekday: "narrow" })}
                  </span>
                  <span class="habit-strip-date">{Number(day().date.slice(8, 10))}</span>
                  <span class="habit-strip-mark" aria-hidden="true">
                    <Show when={day().state === "done"}>
                      <Flame />
                    </Show>
                  </span>
                </Button>
              )}
            </For>
          </div>
          <p class="habit-history-hint">{t("app.habits.historyHint")}</p>
        </section>
        <section class="habit-detail-week" aria-label={t("app.habits.lastSeven")}>
          <span class="habit-editor-label">{t("app.habits.lastSeven")}</span>
          <HabitDots dots={stats().dots} />
        </section>
        <div class="habit-detail-actions">
          <Button type="button" variant="secondary" size="sm" onClick={editRule}>
            <Repeat aria-hidden="true" />
            {t("app.habits.editRule")}
          </Button>
          <Button type="button" variant="destructive-ghost" size="sm" onClick={props.onStop}>
            {t("app.habits.editor.stop")}
          </Button>
        </div>
      </div>
    </div>
  );
}

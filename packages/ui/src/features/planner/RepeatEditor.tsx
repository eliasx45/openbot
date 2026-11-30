// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): Woday's repeat editor, in WP-MOTION's
// `AnchoredPopover` (grows from the flame, the rule or the ⋯ button in 100 ms, closes at once).
// - Repeat every N day(s), week(s), month(s) or year(s); seven weekday buttons with Weekdays, Weekends and
//   Every day (with days picked, every-N weeks still counts, every-N days does not, as in Woday).
// - Monthly on the due date's day or a chosen day; Ends never, on a date or after N completions.
// - A completion target, "Remind me at" (an OpenBot notification on the habit's days) and whether agents may
//   tick it without asking.
// Save (Start habit for a task that is not a habit yet) or Stop habit (a plain task again).

import type { PlannerRepeatRule } from "@openbot/contracts/planner";
import { HABIT_WEEKDAYS, HABIT_WEEKENDS } from "@openbot/contracts/planner-habits";
import {
  Button,
  IconButton,
  Input,
  Minus,
  Plus,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SwitchField,
} from "@openbot/ui";
import { createSignal, For, Show, untrack } from "solid-js";
import { AnchoredPopover } from "../../planner-motion/AnchoredPopover";
import { useText } from "../../text";

type Unit = PlannerRepeatRule["every"];
type Ends = "never" | "on" | "after";
const UNITS: readonly Unit[] = ["day", "week", "month", "year"];
const ENDS: readonly Ends[] = ["never", "on", "after"];
/** Monday first, as the strip and Woday show them. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const MONTH_DAYS = ["due", ...Array.from({ length: 31 }, (_, index) => String(index + 1))];

export interface RepeatEditorProps {
  open: boolean;
  anchor: HTMLElement | undefined;
  /** Or where the anchor was, when it can go away (a row's ⋯ button shows only while the row is hovered). */
  anchorRect?: DOMRect | undefined;
  /** The rule now, or undefined for a task that is not a habit yet ("Start habit"). */
  rule: PlannerRepeatRule | undefined;
  onSave: (rule: PlannerRepeatRule) => void;
  onStop?: (() => void) | undefined;
  onClose: () => void;
}

function sameDays(days: readonly number[], wanted: readonly number[]): boolean {
  return days.length === wanted.length && wanted.every((day) => days.includes(day));
}

/** The editor's fields as a rule (`start` and other fields the editor does not show are kept). */
export function repeatEditorRule(
  base: PlannerRepeatRule | undefined,
  fields: {
    unit: Unit;
    interval: number;
    weekdays: readonly number[];
    monthDay: string;
    ends: Ends;
    until: string;
    count: number;
    target: number | null;
    remind: boolean;
    remindAt: string;
    agentCanComplete: boolean;
  },
): PlannerRepeatRule {
  const interval = Math.min(99, Math.max(1, Math.round(fields.interval) || 1));
  const days = [...new Set(fields.weekdays)].sort();
  const weekly = fields.unit === "week" || (fields.unit === "day" && days.length > 0);
  const habit = {
    ...(fields.target !== null && fields.target > 0 ? { target: Math.round(fields.target) } : {}),
    ...(fields.remind && /^\d{2}:\d{2}$/u.test(fields.remindAt) ? { remindAt: fields.remindAt } : {}),
    ...(fields.agentCanComplete ? { agentCanComplete: true } : {}),
  };
  return {
    every: weekly ? "week" : fields.unit,
    interval: fields.unit === "day" && days.length > 0 ? 1 : interval,
    ...(weekly && days.length > 0 ? { weekdays: days } : {}),
    ...(fields.unit === "month" && fields.monthDay !== "due" ? { monthDay: Number(fields.monthDay) } : {}),
    ...(base?.start ? { start: base.start } : {}),
    ...(fields.ends === "on" && /^\d{4}-\d{2}-\d{2}$/u.test(fields.until) ? { until: fields.until } : {}),
    ...(fields.ends === "after" && fields.count > 0 ? { count: Math.round(fields.count) } : {}),
    ...(Object.keys(habit).length > 0 ? { habit } : {}),
  };
}

export function RepeatEditor(props: RepeatEditorProps) {
  const { t, format } = useText();
  const initial = untrack(() => props.rule);
  const [unit, setUnit] = createSignal<Unit>(initial?.every ?? "day");
  const [interval, setInterval] = createSignal(initial?.interval ?? 1);
  const [weekdays, setWeekdays] = createSignal<readonly number[]>(initial?.weekdays ?? []);
  const [monthDay, setMonthDay] = createSignal(initial?.monthDay ? String(initial.monthDay) : "due");
  const [ends, setEnds] = createSignal<Ends>(initial?.until ? "on" : initial?.count ? "after" : "never");
  const [until, setUntil] = createSignal(initial?.until ?? "");
  const [count, setCount] = createSignal(initial?.count ?? 30);
  const [target, setTarget] = createSignal<number | null>(initial?.habit?.target ?? null);
  const [remind, setRemind] = createSignal(initial?.habit?.remindAt !== undefined);
  const [remindAt, setRemindAt] = createSignal(initial?.habit?.remindAt ?? "09:00");
  const [agents, setAgents] = createSignal(initial?.habit?.agentCanComplete === true);

  const unitLabel = (value: Unit) => {
    switch (value) {
      case "day":
        return t("app.habits.editor.days", { count: interval() });
      case "week":
        return t("app.habits.editor.weeks", { count: interval() });
      case "month":
        return t("app.habits.editor.months", { count: interval() });
      case "year":
        return t("app.habits.editor.years", { count: interval() });
    }
  };
  const endsLabel = (value: Ends) =>
    value === "never"
      ? t("app.habits.editor.endsNever")
      : value === "on"
        ? t("app.habits.editor.endsOn")
        : t("app.habits.editor.endsAfter");
  const dayName = (weekday: number) => format.date(new Date(2026, 10, 1 + weekday, 12), { weekday: "narrow" });
  const dayLong = (weekday: number) => format.date(new Date(2026, 10, 1 + weekday, 12), { weekday: "long" });
  const monthDayLabel = (value: string) =>
    value === "due" ? t("app.habits.editor.dueDay") : t("app.habits.editor.dayOfMonth", { day: value });
  const toggleDay = (day: number) =>
    setWeekdays((days) => (days.includes(day) ? days.filter((entry) => entry !== day) : [...days, day]));
  const save = () => {
    props.onSave(
      repeatEditorRule(props.rule, {
        unit: unit(),
        interval: interval(),
        weekdays: unit() === "day" || unit() === "week" ? weekdays() : [],
        monthDay: monthDay(),
        ends: ends(),
        until: until(),
        count: count(),
        target: target(),
        remind: remind(),
        remindAt: remindAt(),
        agentCanComplete: agents(),
      }),
    );
  };
  const numberOf = (event: Event) =>
    event.currentTarget instanceof HTMLInputElement ? Number(event.currentTarget.value) : Number.NaN;

  return (
    <AnchoredPopover
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      anchor={props.anchor}
      getAnchorRect={props.anchorRect ? () => props.anchorRect : undefined}
      placement="bottom-start"
      label={t("app.habits.editor.title")}
      class="habit-editor"
    >
      <form
        class="habit-editor-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div class="habit-editor-line">
          <span class="habit-editor-label">{t("app.habits.editor.every")}</span>
          <span class="habit-stepper">
            <IconButton
              type="button"
              variant="ghost"
              size="icon-xs"
              label={t("app.habits.editor.less")}
              disabled={interval() <= 1}
              onClick={() => setInterval((value) => Math.max(1, value - 1))}
            >
              <Minus />
            </IconButton>
            <Input
              class="habit-stepper-input"
              size="sm"
              type="number"
              min="1"
              max="99"
              value={String(interval())}
              aria-label={t("app.habits.editor.interval")}
              onInput={(event: InputEvent) => {
                const value = numberOf(event);
                if (Number.isFinite(value) && value >= 1) setInterval(Math.min(99, Math.round(value)));
              }}
            />
            <IconButton
              type="button"
              variant="ghost"
              size="icon-xs"
              label={t("app.habits.editor.more")}
              disabled={interval() >= 99}
              onClick={() => setInterval((value) => Math.min(99, value + 1))}
            >
              <Plus />
            </IconButton>
          </span>
          <Select<Unit>
            class="habit-editor-select"
            options={[...UNITS]}
            value={unit()}
            onChange={(value) => value && setUnit(value)}
            placement="bottom-start"
            itemComponent={(item) => <SelectItem item={item.item}>{unitLabel(item.item.rawValue)}</SelectItem>}
          >
            <SelectTrigger size="sm" aria-label={t("app.habits.editor.unit")}>
              <SelectValue<Unit>>{(state) => unitLabel(state.selectedOption())}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </div>
        <Show when={unit() === "day" || unit() === "week"}>
          <div class="habit-editor-block">
            <span class="habit-editor-label">{t("app.habits.editor.on")}</span>
            <div class="habit-weekdays">
              <For each={WEEK_ORDER}>
                {(day) => (
                  <Button
                    type="button"
                    variant={weekdays().includes(day) ? "default" : "secondary"}
                    size="xs"
                    class="habit-weekday"
                    aria-pressed={weekdays().includes(day) ? "true" : "false"}
                    aria-label={dayLong(day)}
                    onClick={() => toggleDay(day)}
                  >
                    {dayName(day)}
                  </Button>
                )}
              </For>
            </div>
            <div class="habit-editor-shortcuts">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={sameDays(weekdays(), HABIT_WEEKDAYS) ? "true" : "false"}
                onClick={() => setWeekdays([...HABIT_WEEKDAYS])}
              >
                {t("app.habits.rule.weekdays")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={sameDays(weekdays(), HABIT_WEEKENDS) ? "true" : "false"}
                onClick={() => setWeekdays([...HABIT_WEEKENDS])}
              >
                {t("app.habits.rule.weekends")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={weekdays().length === 0 && unit() === "day" ? "true" : "false"}
                onClick={() => {
                  setWeekdays([]);
                  setUnit("day");
                  setInterval(1);
                }}
              >
                {t("app.habits.editor.everyDay")}
              </Button>
            </div>
          </div>
        </Show>
        <Show when={unit() === "month"}>
          <div class="habit-editor-line">
            <span class="habit-editor-label">{t("app.habits.editor.onThe")}</span>
            <Select<string>
              class="habit-editor-select"
              options={MONTH_DAYS}
              value={monthDay()}
              onChange={(value) => value && setMonthDay(value)}
              placement="bottom-start"
              itemComponent={(item) => <SelectItem item={item.item}>{monthDayLabel(item.item.rawValue)}</SelectItem>}
            >
              <SelectTrigger size="sm" aria-label={t("app.habits.editor.onThe")}>
                <SelectValue<string>>{(state) => monthDayLabel(state.selectedOption())}</SelectValue>
              </SelectTrigger>
              <SelectContent />
            </Select>
          </div>
        </Show>
        <div class="habit-editor-line">
          <span class="habit-editor-label">{t("app.habits.editor.ends")}</span>
          <Select<Ends>
            class="habit-editor-select"
            options={[...ENDS]}
            value={ends()}
            onChange={(value) => value && setEnds(value)}
            placement="bottom-start"
            itemComponent={(item) => <SelectItem item={item.item}>{endsLabel(item.item.rawValue)}</SelectItem>}
          >
            <SelectTrigger size="sm" aria-label={t("app.habits.editor.ends")}>
              <SelectValue<Ends>>{(state) => endsLabel(state.selectedOption())}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
          <Show when={ends() === "on"}>
            <Input
              size="sm"
              type="date"
              class="habit-editor-field"
              value={until()}
              aria-label={t("app.habits.editor.endsOn")}
              onInput={(event: InputEvent) =>
                event.currentTarget instanceof HTMLInputElement && setUntil(event.currentTarget.value)
              }
            />
          </Show>
          <Show when={ends() === "after"}>
            <Input
              size="sm"
              type="number"
              min="1"
              class="habit-editor-field"
              value={String(count())}
              aria-label={t("app.habits.editor.endsAfterCount")}
              onInput={(event: InputEvent) => {
                const value = numberOf(event);
                if (Number.isFinite(value) && value >= 1) setCount(Math.round(value));
              }}
            />
          </Show>
        </div>
        <div class="habit-editor-line">
          <span class="habit-editor-label">{t("app.habits.editor.target")}</span>
          <Input
            size="sm"
            type="number"
            min="1"
            class="habit-editor-field"
            placeholder={t("app.habits.editor.noTarget")}
            value={target() === null ? "" : String(target())}
            aria-label={t("app.habits.editor.target")}
            onInput={(event: InputEvent) => {
              const value = numberOf(event);
              setTarget(Number.isFinite(value) && value >= 1 ? Math.round(value) : null);
            }}
          />
        </div>
        <div class="habit-editor-line">
          <SwitchField
            class="habit-editor-switch"
            checked={remind()}
            onChange={(on: boolean) => setRemind(on)}
            label={t("app.habits.editor.remind")}
            description={t("app.habits.editor.remindHint")}
          />
          <Show when={remind()}>
            <Input
              size="sm"
              type="time"
              class="habit-editor-field"
              value={remindAt()}
              aria-label={t("app.habits.editor.remindAt")}
              onInput={(event: InputEvent) =>
                event.currentTarget instanceof HTMLInputElement && setRemindAt(event.currentTarget.value)
              }
            />
          </Show>
        </div>
        <SwitchField
          class="habit-editor-switch"
          checked={agents()}
          onChange={(on: boolean) => setAgents(on)}
          label={t("app.habits.editor.agents")}
          description={t("app.habits.editor.agentsHint")}
        />
        <div class="habit-editor-actions">
          <Show when={props.rule && props.onStop}>
            {(_) => (
              <Button type="button" variant="destructive-ghost" size="sm" onClick={() => props.onStop?.()}>
                {t("app.habits.editor.stop")}
              </Button>
            )}
          </Show>
          <span class="habit-editor-gap" />
          <Button type="button" variant="ghost" size="sm" onClick={props.onClose}>
            {t("app.habits.editor.cancel")}
          </Button>
          <Button type="submit" size="sm">
            {props.rule ? t("app.habits.editor.save") : t("app.habits.editor.start")}
          </Button>
        </div>
      </form>
    </AnchoredPopover>
  );
}

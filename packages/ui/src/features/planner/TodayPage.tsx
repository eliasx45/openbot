// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page, without data access (the renderer's
// `today-page.tsx` feeds it). Title and date, the day strip, the summary sentence, the carry-over and plate
// cards, a capture line and the day's agenda, This week, "Bots today" and the briefing switches.
//
// Motion (REPORT §3): picking a day cross-fades the selected red in the strip and fades the title and the
// day's content in with a 4 px blur over 120 ms; everything else (page open, list inserts, card hide) changes
// in one frame. Long lists render 100 rows at a time.

import type { PlannerAgenda, PlannerTask } from "@openbot/contracts/planner";
import type {
  PlannerBriefingKind,
  PlannerCarryOverTarget,
  PlannerSummaryChip,
  PlannerWeek,
} from "@openbot/contracts/planner-today";
import {
  Bot,
  Button,
  ChevronLeft,
  ChevronRight,
  IconButton,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sun,
  SwitchField,
} from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { MOTION } from "@openbot/ui/motion-tokens";
import { plannerMotionAllowed } from "@openbot/ui/planner-motion/motion";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { CarryOverCard, type CarryOverTargetOption } from "./CarryOverCard";
import { DayStrip } from "./DayStrip";
import { PlannerEventRow, PlannerTaskRow } from "./PlannerTaskRow";
import { SummarySentence } from "./SummarySentence";
import { type TodayAgendaRow, todayAgendaRows } from "./today-agenda";

export const TODAY_LIST_STEP = 100;
/**
 * The day switch (REPORT §3 #12, not in WP-MOTION's kit): the title and the day's content fade in from 35 % with a
 * 4 px blur, about 100 ms like the strip's red; 120 ms lets the blur clear.
 */
const DAY_FADE_MS = 120;

export interface TodayBotWaiting {
  taskId: string;
  title: string;
  kind: "analysis" | "draft";
}

export interface TodayBot {
  agentId: string;
  name: string;
  agent?: AgentProfile | undefined;
  activity: "working" | "queued" | "idle";
  /** Requests it answered in the last 24 hours (team board). */
  worked: number;
  waiting: TodayBotWaiting[];
}

export interface TodayBriefingSwitch {
  kind: PlannerBriefingKind;
  on: boolean;
}

export interface TodayCardData {
  title: string;
  chips: readonly PlannerSummaryChip[];
  tasks: readonly PlannerTask[];
  total: number;
  moveAllLabel: string;
  moveOneLabel: (task: PlannerTask) => string;
  targets: readonly CarryOverTargetOption[];
}

export interface TodayPageProps {
  /** Fork (WP-UNDO): extra header buttons, such as History. */
  headerActions?: JSX.Element | undefined;
  today: string;
  selected: string;
  strip: readonly string[];
  /** The loaded day; it may lag `selected` for the length of one read. */
  agenda: PlannerAgenda | null;
  /**
   * Fork (ux sweep): the first read has not answered yet. The body stays hidden until it does, so the page never
   * shows "nothing planned" for a frame and then jumps to the real day.
   */
  loading?: boolean | undefined;
  done: readonly PlannerTask[];
  week: PlannerWeek | null;
  summary: { lead: string; empty: string; chips: readonly PlannerSummaryChip[] };
  reveal: boolean;
  carry: TodayCardData | null;
  plate: TodayCardData | null;
  busy: boolean;
  /** Tasks ticked a moment ago, struck through before the store answers. */
  doneIds: ReadonlySet<string>;
  bots: readonly TodayBot[] | null;
  briefings: readonly TodayBriefingSwitch[];
  briefingBusy: boolean;
  briefingBot: string | null;
  botChoices: readonly { id: string; name: string }[];
  agentName: (agentId: string) => string | undefined;
  onSelect: (date: string) => void;
  onShiftStrip: (days: number) => void;
  onMoveAll: (card: "carry" | "plate", to?: PlannerCarryOverTarget) => void;
  onMoveOne: (card: "carry" | "plate", task: PlannerTask) => void;
  onHide: (card: "carry" | "plate") => void;
  onToggle: (task: PlannerTask, done: boolean) => void;
  /** The task sound, played on a click that completes (the app passes `playTaskCompletionSound`). */
  onCompleteSound?: (() => void) | undefined;
  onAdd: (title: string) => void;
  /** The selected day's note editor (the app passes WP-NOTES' `DayNote`); without it a plain capture line. */
  dayNote?: ((date: string) => JSX.Element) | undefined;
  onMoreDue?: (() => void) | undefined;
  onOpenBot: (agentId: string) => void;
  onBriefing: (kind: PlannerBriefingKind, on: boolean) => void;
  onBriefingBot: (agentId: string) => void;
}

type TaskAgendaRow = Extract<TodayAgendaRow, { kind: "task" }>;
type EventAgendaRow = Extract<TodayAgendaRow, { kind: "event" }>;
const taskRowOf = (row: TodayAgendaRow): TaskAgendaRow | null => (row.kind === "task" ? row : null);
const eventRowOf = (row: TodayAgendaRow): EventAgendaRow | null => (row.kind === "event" ? row : null);

function localDate(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

export function TodayPage(props: TodayPageProps) {
  const { t, format } = useText();
  let heading: HTMLDivElement | undefined;
  let body: HTMLDivElement | undefined;
  const [shown, setShown] = createSignal(TODAY_LIST_STEP);
  const loadedDay = () => props.agenda?.from ?? props.selected;
  const title = () =>
    loadedDay() === props.today ? t("app.today.title") : format.date(localDate(loadedDay()), { weekday: "long" });
  const dateLine = () => format.date(localDate(loadedDay()), { year: "numeric", month: "long", day: "numeric" });

  // The day's content fades in with a blur when the loaded day changes (not on the first load, not on reloads).
  createEffect(
    () => props.agenda?.from,
    (day, previous) => {
      setShown(TODAY_LIST_STEP);
      if (previous === undefined || day === previous) return;
      for (const element of [heading, body])
        if (element && plannerMotionAllowed(element))
          element.animate(
            [
              { opacity: 0.35, filter: "blur(4px)" },
              { opacity: 1, filter: "blur(0px)" },
            ],
            { duration: DAY_FADE_MS, easing: MOTION.easeEnter },
          );
    },
  );

  const rows = createMemo((): TodayAgendaRow[] =>
    props.agenda ? todayAgendaRows(props.agenda.from, props.agenda.events, props.agenda.due, props.done) : [],
  );
  const visible = () => rows().slice(0, shown());
  const hiddenRows = () => rows().length - visible().length;
  const moreDue = () => (props.agenda ? props.agenda.counts.due - props.agenda.due.length : 0);
  const eventTime = (row: EventAgendaRow) => (row.allDay ? t("app.today.event.allDay") : `${row.start}–${row.end}`);
  const weekLabel = (task: PlannerTask) =>
    task.due?.date ? format.date(localDate(task.due.date), { weekday: "short", day: "numeric" }) : undefined;
  const assignee = (task: PlannerTask) => {
    const agentId = task.assignees[0];
    return agentId ? props.agentName(agentId) : undefined;
  };

  // The field is read on submit (a signal write shows only at the next flush, and Return can come first).
  let capture: HTMLInputElement | undefined;
  const add = (event: SubmitEvent) => {
    event.preventDefault();
    const title = capture?.value.trim() ?? "";
    if (!title || !capture) return;
    props.onAdd(title);
    capture.value = "";
  };

  return (
    <div class="today-page">
      <header class="today-header">
        <div class="today-heading" ref={heading}>
          <h1 class="today-title">{title()}</h1>
          <p class="today-date">{dateLine()}</p>
        </div>
        <div class="today-nav">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            class="today-go-today"
            disabled={props.selected === props.today && props.strip[0] === props.today}
            onClick={() => props.onSelect(props.today)}
          >
            {t("app.today.todayButton")}
          </Button>
          <IconButton
            variant="ghost"
            size="icon-sm"
            label={t("app.today.earlier")}
            onClick={() => props.onShiftStrip(-7)}
          >
            <ChevronLeft />
          </IconButton>
          <IconButton variant="ghost" size="icon-sm" label={t("app.today.later")} onClick={() => props.onShiftStrip(7)}>
            <ChevronRight />
          </IconButton>
          {props.headerActions}
        </div>
      </header>
      <DayStrip
        days={props.strip}
        selected={props.selected}
        today={props.today}
        label={t("app.today.days")}
        onSelect={props.onSelect}
      />
      <div
        class="today-body"
        ref={body}
        data-day={loadedDay()}
        data-first-load={props.loading ? "" : undefined}
        aria-busy={props.agenda?.from !== props.selected ? "true" : "false"}
      >
        <section class="today-card today-summary-card">
          <SummarySentence
            lead={props.summary.lead}
            empty={props.summary.empty}
            chips={props.summary.chips}
            reveal={props.reveal}
          />
        </section>
        <Show when={props.carry}>
          {(card) => (
            <CarryOverCard
              kind="carry"
              {...card()}
              busy={props.busy}
              doneIds={props.doneIds}
              onMoveAll={(to) => props.onMoveAll("carry", to)}
              onMoveOne={(task) => props.onMoveOne("carry", task)}
              onToggle={props.onToggle}
              onComplete={props.onCompleteSound}
              onHide={() => props.onHide("carry")}
            />
          )}
        </Show>
        <Show when={props.plate}>
          {(card) => (
            <CarryOverCard
              kind="plate"
              {...card()}
              busy={props.busy}
              doneIds={props.doneIds}
              onMoveAll={(to) => props.onMoveAll("plate", to)}
              onMoveOne={(task) => props.onMoveOne("plate", task)}
              onToggle={props.onToggle}
              onComplete={props.onCompleteSound}
              onHide={() => props.onHide("plate")}
            />
          )}
        </Show>
        {/* The day note (WP-NOTES' DayNote): its `[]` lines are tasks due that day, so they join the agenda below.
            Keyed by the day: a day switch opens that day's note. Without it (stories, tests) a capture line. */}
        <Show
          when={props.dayNote}
          fallback={
            <form class="today-capture" onSubmit={add}>
              <Input
                ref={capture}
                class="today-capture-input"
                placeholder={loadedDay() === props.today ? t("app.today.capture.today") : t("app.today.capture.day")}
                aria-label={t("app.today.capture.label")}
              />
            </form>
          }
        >
          {(dayNote) => (
            <section class="today-day-note" aria-label={t("app.today.dayNote")}>
              <Show when={props.agenda ? loadedDay() : null} keyed>
                {(day) => dayNote()(day)}
              </Show>
            </section>
          )}
        </Show>
        <section class="today-agenda" aria-label={t("app.today.agenda.label")}>
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={props.agenda}>
                <p class="today-empty">{t("app.today.agenda.empty")}</p>
              </Show>
            }
          >
            <ul class="today-list">
              <For each={visible()} keyed={(row) => row.id}>
                {(row) => (
                  <Switch>
                    <Match when={taskRowOf(row())}>
                      {(taskRow) => (
                        <PlannerTaskRow
                          task={taskRow().task}
                          done={taskRow().task.status === "done" || props.doneIds.has(taskRow().id)}
                          assignee={assignee(taskRow().task)}
                          onToggle={(done) => props.onToggle(taskRow().task, done)}
                          onComplete={props.onCompleteSound}
                        />
                      )}
                    </Match>
                    <Match when={eventRowOf(row())}>
                      {(eventRow) => <PlannerEventRow event={eventRow().event} time={eventTime(eventRow())} />}
                    </Match>
                  </Switch>
                )}
              </For>
            </ul>
            <Show when={hiddenRows() > 0 || moreDue() > 0}>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="today-more"
                onClick={() => {
                  if (hiddenRows() > 0) setShown((count) => count + TODAY_LIST_STEP);
                  else props.onMoreDue?.();
                }}
              >
                {t("app.today.agenda.showMore", {
                  count: hiddenRows() > 0 ? hiddenRows() : moreDue(),
                  shown: format.number(hiddenRows() > 0 ? hiddenRows() : moreDue()),
                })}
              </Button>
            </Show>
          </Show>
        </section>
        <Show when={props.week}>
          {(week) => (
            <ThisWeekCard
              week={week()}
              label={weekLabel}
              doneIds={props.doneIds}
              onToggle={props.onToggle}
              onCompleteSound={props.onCompleteSound}
              agentName={props.agentName}
            />
          )}
        </Show>
      </div>
      <BotsToday bots={props.bots} onOpenBot={props.onOpenBot} />
      <Briefings {...props} />
    </div>
  );
}

function ThisWeekCard(
  props: { week: PlannerWeek; label: (task: PlannerTask) => string | undefined } & Pick<
    TodayPageProps,
    "doneIds" | "onToggle" | "onCompleteSound" | "agentName"
  >,
) {
  const { t, format } = useText();
  const [open, setOpen] = createSignal(true);
  const total = () => props.week.tasks.length + props.week.more;
  return (
    <section class="today-card today-week" data-open={open() ? "" : undefined}>
      <Button
        type="button"
        variant="ghost"
        class="today-card-heading"
        aria-expanded={open() ? "true" : "false"}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span>{t("app.today.week.title")}</span>
        <span class="today-count">{total()}</span>
        <ChevronRight class="today-card-chevron" aria-hidden="true" />
      </Button>
      <Show when={open()}>
        <Show when={props.week.tasks.length > 0} fallback={<p class="today-empty">{t("app.today.week.empty")}</p>}>
          <ul class="today-list">
            <For each={props.week.tasks} keyed={(task) => task.id}>
              {(task) => (
                <PlannerTaskRow
                  task={task()}
                  done={props.doneIds.has(task().id)}
                  dateLabel={props.label(task())}
                  onToggle={(done) => props.onToggle(task(), done)}
                  onComplete={props.onCompleteSound}
                />
              )}
            </For>
          </ul>
          <Show when={props.week.more > 0}>
            <p class="today-card-more">
              {t("app.today.week.more", { count: props.week.more, shown: format.number(props.week.more) })}
            </p>
          </Show>
        </Show>
      </Show>
    </section>
  );
}

function BotsToday(props: { bots: readonly TodayBot[] | null; onOpenBot: (agentId: string) => void }) {
  const { t } = useText();
  const state = (bot: TodayBot) => {
    if (bot.activity === "working") return t("app.today.bots.working");
    if (bot.activity === "queued") return t("app.today.bots.queued");
    return t("app.today.bots.worked", { count: bot.worked });
  };
  return (
    <section class="today-bots" aria-label={t("app.today.bots.title")}>
      <h2 class="today-section-title">
        <Bot aria-hidden="true" />
        {t("app.today.bots.title")}
      </h2>
      <Show when={props.bots} fallback={<p class="today-empty" />}>
        {(bots) => (
          <Show when={bots().length > 0} fallback={<p class="today-empty">{t("app.today.bots.empty")}</p>}>
            <ul class="today-bots-strip">
              <For each={bots()} keyed={(bot) => bot.agentId}>
                {(bot) => (
                  <li class="today-bot" data-activity={bot().activity}>
                    <Button
                      type="button"
                      variant="ghost"
                      class="today-bot-button"
                      aria-label={t("app.today.bots.open", { name: bot().name })}
                      onClick={() => props.onOpenBot(bot().agentId)}
                    >
                      <AgentAvatar
                        agent={bot().agent}
                        seed={bot().agent ? undefined : bot().agentId}
                        class="today-bot-avatar"
                        mood={bot().activity === "working" ? "working" : "idle"}
                      />
                      <span class="today-bot-text">
                        <span class="today-bot-name">{bot().name}</span>
                        <span class="today-bot-state">{state(bot())}</span>
                      </span>
                      <Show when={bot().waiting.length > 0}>
                        <span
                          class="today-bot-waiting"
                          title={bot()
                            .waiting.map((item) => item.title)
                            .join("\n")}
                        >
                          {t("app.today.bots.waiting", { count: bot().waiting.length })}
                        </span>
                      </Show>
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </section>
  );
}

const BRIEFING_TEXT = {
  morning: { name: "app.today.briefings.morning", when: "app.today.briefings.morningWhen" },
  evening: { name: "app.today.briefings.evening", when: "app.today.briefings.eveningWhen" },
  weekly: { name: "app.today.briefings.weekly", when: "app.today.briefings.weeklyWhen" },
} as const;

function Briefings(
  props: Pick<
    TodayPageProps,
    "briefings" | "briefingBusy" | "briefingBot" | "botChoices" | "onBriefing" | "onBriefingBot"
  >,
) {
  const { t } = useText();
  const botName = (id: string) => props.botChoices.find((choice) => choice.id === id)?.name ?? id;
  return (
    <section class="today-briefings" aria-label={t("app.today.briefings.title")}>
      <h2 class="today-section-title">
        <Sun aria-hidden="true" />
        {t("app.today.briefings.title")}
      </h2>
      <p class="today-briefings-text">{t("app.today.briefings.description")}</p>
      <Show when={props.botChoices.length > 0} fallback={<p class="today-empty">{t("app.today.briefings.noBot")}</p>}>
        <div class="today-briefings-bot">
          <span>{t("app.today.briefings.bot")}</span>
          <Select<string>
            class="today-select"
            options={props.botChoices.map((choice) => choice.id)}
            value={props.briefingBot ?? props.botChoices[0]?.id ?? ""}
            disabled={props.briefingBusy}
            onChange={(value) => value && value !== props.briefingBot && props.onBriefingBot(value)}
            placement="bottom-start"
            itemComponent={(selectProps) => (
              <SelectItem item={selectProps.item}>{botName(selectProps.item.rawValue)}</SelectItem>
            )}
          >
            <SelectTrigger size="sm" aria-label={t("app.today.briefings.bot")}>
              <SelectValue<string>>{(state) => botName(state.selectedOption())}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </div>
        <div class="today-briefings-list">
          <For each={props.briefings}>
            {(briefing) => (
              <SwitchField
                class="today-briefing"
                data-kind={briefing.kind}
                checked={briefing.on}
                disabled={props.briefingBusy || !props.briefingBot}
                onChange={(on: boolean) => props.onBriefing(briefing.kind, on)}
                label={t(BRIEFING_TEXT[briefing.kind].name)}
                description={t(BRIEFING_TEXT[briefing.kind].when)}
              />
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}

/** The ▾ options of a "Move all" button. */
export function todayTargets(
  day: string,
  targets: readonly PlannerCarryOverTarget[],
  label: (target: PlannerCarryOverTarget) => string,
): CarryOverTargetOption[] {
  return targets.filter((target) => target !== day).map((to) => ({ to, label: label(to) }));
}

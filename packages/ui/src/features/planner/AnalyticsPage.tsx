// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Analytics page (Woday's monthly overview),
// without data access (the renderer's `analytics-page.tsx` feeds it). Month tiles with the change against last
// month, daily activity as bars, highlights, and each bot's output (tasks closed, habits ticked, analyses run,
// drafts accepted vs discarded). A month switch changes the page in one frame (REPORT §3a: no layout tweens).

import type { PlannerMonthStats, PlannerStatTile, PlannerStatValue } from "@openbot/contracts/planner-habits";
import { Button, ChevronLeft, ChevronRight, IconButton } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { createMemo, For, Show } from "solid-js";
import { useText } from "../../text";
import { PageHeader, type PageHeaderFrame } from "../window/PageHeader";

export interface AnalyticsBot {
  name: string;
  agent?: AgentProfile | undefined;
}

export interface AnalyticsPageProps {
  stats: PlannerMonthStats | null;
  /** `YYYY-MM` shown. */
  month: string;
  thisMonth: string;
  error?: string | null | undefined;
  bot: (agentId: string) => AnalyticsBot;
  frame?: PageHeaderFrame | undefined;
  onBack?: (() => void) | undefined;
  onMonth: (month: string) => void;
  onShift: (months: number) => void;
}

function localDate(date: string): Date {
  return new Date(`${date}T12:00:00`);
}

export function AnalyticsPage(props: AnalyticsPageProps) {
  const { t, format } = useText();
  const title = () => format.date(localDate(`${props.month}-01`), { month: "long", year: "numeric" });
  const tileLabel = (key: PlannerStatTile) => {
    switch (key) {
      case "tasksCreated":
        return t("app.analytics.tile.tasksCreated");
      case "tasksCompleted":
        return t("app.analytics.tile.tasksCompleted");
      case "doneOnTime":
        return t("app.analytics.tile.doneOnTime");
      case "events":
        return t("app.analytics.tile.events");
      case "notesCreated":
        return t("app.analytics.tile.notesCreated");
      case "habitRate":
        return t("app.analytics.tile.habitRate");
    }
  };
  const value = (tile: PlannerStatValue, amount: number | null) =>
    amount === null ? "–" : tile.unit === "percent" ? format.percent(amount / 100) : format.number(amount);
  const delta = (tile: PlannerStatValue) =>
    tile.delta === null
      ? null
      : `${tile.delta > 0 ? "+" : tile.delta < 0 ? "−" : "±"}${format.percent(Math.abs(tile.delta) / 100)}`;
  // Done work (completed + habits) and new tasks each have their own scale, so a day with a big import does not
  // flatten the rest.
  const peak = createMemo(() => Math.max(1, ...(props.stats?.days ?? []).map((day) => day.completed + day.habits)));
  const peakCreated = createMemo(() => Math.max(1, ...(props.stats?.days ?? []).map((day) => day.created)));
  const dayTitle = (day: PlannerMonthStats["days"][number]) =>
    t("app.analytics.dayTitle", {
      date: format.date(localDate(day.date), { weekday: "short", month: "short", day: "numeric" }),
      completed: day.completed,
      habits: day.habits,
      created: day.created,
      events: day.events,
    });
  const weekdayName = (weekday: number) => format.date(new Date(2026, 10, 1 + weekday, 12), { weekday: "long" });
  const highlights = () => props.stats?.highlights;
  const totalDrafts = (bot: PlannerMonthStats["bots"][number]) => bot.draftsAccepted + bot.draftsDiscarded;

  return (
    <div class="analytics-page">
      <PageHeader title={t("app.analytics.title")} frame={props.frame} onBack={props.onBack}>
        <span class="analytics-month">{title()}</span>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={props.month === props.thisMonth}
          onClick={() => props.onMonth(props.thisMonth)}
        >
          {t("app.analytics.thisMonth")}
        </Button>
        <IconButton
          variant="ghost"
          size="icon-sm"
          label={t("app.analytics.previous")}
          onClick={() => props.onShift(-1)}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          variant="ghost"
          size="icon-sm"
          label={t("app.analytics.next")}
          disabled={props.month >= props.thisMonth}
          onClick={() => props.onShift(1)}
        >
          <ChevronRight />
        </IconButton>
      </PageHeader>
      <div class="analytics-scroll">
        <div
          class="analytics-body"
          data-first-load={props.stats || props.error ? undefined : ""}
          aria-busy={props.stats?.month !== props.month ? "true" : "false"}
        >
          <Show when={props.error}>{(error) => <p class="analytics-error">{error()}</p>}</Show>
          <section class="analytics-tiles" aria-label={t("app.analytics.overview")}>
            <For each={props.stats?.tiles ?? []} keyed={(tile) => tile.key}>
              {(tile) => (
                <div class="analytics-tile" data-key={tile().key}>
                  <span class="analytics-tile-label">{tileLabel(tile().key)}</span>
                  <span class="analytics-tile-value">{value(tile(), tile().value)}</span>
                  <span class="analytics-tile-foot">
                    <Show when={delta(tile())}>
                      {(text) => (
                        <span
                          class="analytics-delta"
                          data-trend={(tile().delta ?? 0) > 0 ? "up" : (tile().delta ?? 0) < 0 ? "down" : "flat"}
                        >
                          {text()}
                        </span>
                      )}
                    </Show>
                    <Show
                      when={tile().previous !== null}
                      fallback={<span class="analytics-previous">{t("app.analytics.noPrevious")}</span>}
                    >
                      <span class="analytics-previous">
                        {t("app.analytics.previousValue", { value: value(tile(), tile().previous) })}
                      </span>
                    </Show>
                  </span>
                </div>
              )}
            </For>
          </section>
          <section class="analytics-card" aria-label={t("app.analytics.daily")}>
            <header class="analytics-card-head">
              <h2>{t("app.analytics.daily")}</h2>
              <span class="analytics-legend">
                <span class="analytics-key" data-kind="completed">
                  {t("app.analytics.legend.completed")}
                </span>
                <span class="analytics-key" data-kind="habits">
                  {t("app.analytics.legend.habits")}
                </span>
                <span class="analytics-key" data-kind="created">
                  {t("app.analytics.legend.created")}
                </span>
              </span>
            </header>
            <div class="analytics-bars" role="img" aria-label={t("app.analytics.dailyLabel")}>
              <For each={props.stats?.days ?? []} keyed={(day) => day.date}>
                {(day) => (
                  <span
                    class="analytics-bar"
                    data-future={props.stats && day().date > props.stats.through ? "" : undefined}
                    title={dayTitle(day())}
                  >
                    <span class="analytics-bar-stack">
                      <span
                        class="analytics-bar-created"
                        style={{ height: `${(day().created / peakCreated()) * 100}%` }}
                      />
                      <span
                        class="analytics-bar-part"
                        data-kind="habits"
                        style={{ height: `${(day().habits / peak()) * 100}%` }}
                      />
                      <span
                        class="analytics-bar-part"
                        data-kind="completed"
                        style={{ height: `${(day().completed / peak()) * 100}%` }}
                      />
                    </span>
                    <span class="analytics-bar-day">{Number(day().date.slice(8, 10))}</span>
                  </span>
                )}
              </For>
            </div>
          </section>
          <section class="analytics-card" aria-label={t("app.analytics.highlights")}>
            <header class="analytics-card-head">
              <h2>{t("app.analytics.highlights")}</h2>
            </header>
            <ul class="analytics-highlights">
              <li>
                <span class="analytics-highlight-label">{t("app.analytics.busiestDay")}</span>
                <span class="analytics-highlight-value">
                  <Show when={highlights()?.busiestDay} fallback={t("app.analytics.none")}>
                    {(busiest) =>
                      t("app.analytics.busiestDayValue", {
                        date: format.date(localDate(busiest().date), {
                          weekday: "long",
                          month: "long",
                          day: "numeric",
                        }),
                        count: busiest().count,
                      })
                    }
                  </Show>
                </span>
              </li>
              <li>
                <span class="analytics-highlight-label">{t("app.analytics.bestWeekday")}</span>
                <span class="analytics-highlight-value">
                  <Show when={highlights()?.bestWeekday} fallback={t("app.analytics.none")}>
                    {(best) => weekdayName(best().weekday)}
                  </Show>
                </span>
              </li>
              <li>
                <span class="analytics-highlight-label">{t("app.analytics.bestStreak")}</span>
                <span class="analytics-highlight-value">
                  <Show when={highlights()?.bestStreak} fallback={t("app.analytics.none")}>
                    {(best) => t("app.analytics.streakValue", { title: best().title, count: best().streak })}
                  </Show>
                </span>
              </li>
              <li>
                <span class="analytics-highlight-label">{t("app.analytics.bestHabit")}</span>
                <span class="analytics-highlight-value">
                  <Show when={highlights()?.bestHabit} fallback={t("app.analytics.none")}>
                    {(best) =>
                      t("app.analytics.habitValue", {
                        title: best().title,
                        percent: format.percent(best().percent / 100),
                      })
                    }
                  </Show>
                </span>
              </li>
            </ul>
          </section>
          <section class="analytics-card" aria-label={t("app.analytics.bots")}>
            <header class="analytics-card-head">
              <h2>{t("app.analytics.bots")}</h2>
            </header>
            <Show
              when={(props.stats?.bots.length ?? 0) > 0}
              fallback={<p class="analytics-empty">{t("app.analytics.noBots")}</p>}
            >
              <ul class="analytics-bots">
                <For each={props.stats?.bots ?? []} keyed={(bot) => bot.agentId}>
                  {(entry) => {
                    const who = () => props.bot(entry().agentId);
                    return (
                      <li class="analytics-bot">
                        <span class="analytics-bot-who">
                          <AgentAvatar
                            agent={who().agent}
                            seed={who().agent ? undefined : entry().agentId}
                            class="analytics-bot-avatar"
                          />
                          <span class="analytics-bot-name">{who().name}</span>
                        </span>
                        <span class="analytics-bot-stat">
                          <strong>{format.number(entry().tasksClosed)}</strong>
                          {t("app.analytics.bot.closed")}
                        </span>
                        <span class="analytics-bot-stat">
                          <strong>{format.number(entry().habitsTicked)}</strong>
                          {t("app.analytics.bot.habits")}
                        </span>
                        <span class="analytics-bot-stat">
                          <strong>{format.number(entry().analysesRun)}</strong>
                          {t("app.analytics.bot.analyses")}
                        </span>
                        <span
                          class="analytics-bot-drafts"
                          title={t("app.analytics.bot.draftsTitle", {
                            accepted: entry().draftsAccepted,
                            discarded: entry().draftsDiscarded,
                            open: entry().draftsOpen,
                          })}
                        >
                          <span class="analytics-bot-ratio" aria-hidden="true">
                            <span
                              class="analytics-bot-accepted"
                              style={{
                                width: `${totalDrafts(entry()) > 0 ? (entry().draftsAccepted / totalDrafts(entry())) * 100 : 0}%`,
                              }}
                            />
                          </span>
                          {t("app.analytics.bot.drafts", {
                            accepted: format.number(entry().draftsAccepted),
                            discarded: format.number(entry().draftsDiscarded),
                          })}
                        </span>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </section>
        </div>
      </div>
    </div>
  );
}

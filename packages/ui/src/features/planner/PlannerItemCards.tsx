// Fork (docs/fork/FEATURES.md #151, WP-TODAY): live planner item cards in a chat message. An agent (a briefing
// routine, `plan_briefing`) writes a ```openbot-planner block with item ids; the chat shows the items as they
// are now, and ticking a task completes it. Without the planner (another computer's chat) it says so.

import type { PlannerEvent, PlannerItemRef, PlannerTask } from "@openbot/contracts/planner";
import { CalendarDays } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { For, Match, Show, Switch } from "solid-js";
import { PlannerTaskRow } from "./PlannerTaskRow";

export type PlannerCardItem =
  | { ref: PlannerItemRef; kind: "task"; task: PlannerTask }
  | { ref: PlannerItemRef; kind: "event"; event: PlannerEvent }
  | { ref: PlannerItemRef; kind: "missing" };

export interface PlannerItemCardsProps {
  title?: string | undefined;
  state: "loading" | "ready" | "unavailable" | "invalid";
  items: readonly PlannerCardItem[];
  count: number;
  doneIds?: ReadonlySet<string>;
  onToggle: (task: PlannerTask, done: boolean) => void;
  onComplete?: (() => void) | undefined;
}

const taskOf = (item: PlannerCardItem) => (item.kind === "task" ? item.task : null);
const eventOf = (item: PlannerCardItem) => (item.kind === "event" ? item.event : null);

function eventTime(event: PlannerEvent): string {
  if (event.allDay) return event.start.slice(0, 10);
  return `${event.start.slice(0, 10)} ${event.start.slice(11, 16)}–${event.end.slice(11, 16)}`;
}

export function PlannerItemCards(props: PlannerItemCardsProps) {
  const { t } = useText();
  return (
    <section class="planner-item-cards" aria-label={props.title ?? t("app.plannerCards.label")}>
      <Show when={props.title}>{(title) => <p class="planner-item-cards-title">{title()}</p>}</Show>
      <Show
        when={props.state === "ready"}
        fallback={
          <p class="planner-item-cards-note" role="status">
            {props.state === "loading"
              ? t("app.plannerCards.loading", { count: props.count })
              : props.state === "invalid"
                ? t("app.plannerCards.invalid")
                : t("app.plannerCards.unavailable", { count: props.count })}
          </p>
        }
      >
        <ul class="today-list planner-item-cards-list">
          <For each={props.items} keyed={(item) => `${item.ref.entity}:${item.ref.id}`}>
            {(item) => (
              <Switch
                fallback={
                  <li class="today-row" data-missing="">
                    <span class="today-row-main">
                      <span class="today-row-title">{t("app.plannerCards.missing")}</span>
                    </span>
                  </li>
                }
              >
                <Match when={taskOf(item())}>
                  {(task) => (
                    <PlannerTaskRow
                      task={task()}
                      done={task().status === "done" || (props.doneIds?.has(task().id) ?? false)}
                      dateLabel={task().due?.date}
                      onToggle={(done) => props.onToggle(task(), done)}
                      onComplete={props.onComplete}
                    />
                  )}
                </Match>
                <Match when={eventOf(item())}>
                  {(event) => (
                    <li class="today-row" data-entity="event" data-id={event().id}>
                      <CalendarDays class="planner-item-cards-event" aria-hidden="true" />
                      <span class="today-row-main">
                        <span class="today-row-title">{event().title}</span>
                        <span class="today-row-badges">
                          <span class="today-badge">{eventTime(event())}</span>
                        </span>
                      </span>
                    </li>
                  )}
                </Match>
              </Switch>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}

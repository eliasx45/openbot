// Fork (docs/fork/FEATURES.md #151, WP-TODAY): one planner task or event in a Today list. The ring's colour is
// the priority (orange = important); ticking it fills it in 67 ms (REPORT §3 #9) and strikes the title on the
// click frame. A row never animates in or out (the rule: no animation on list inserts).

import type { PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import { PLANNER_IMPORTANT_PRIORITY } from "@openbot/contracts/planner";
import { Flame } from "@openbot/ui";
import { CheckboxComplete } from "@openbot/ui/planner-motion/CheckboxComplete";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

export interface PlannerTaskRowProps {
  task: PlannerTask;
  done: boolean;
  compact?: boolean;
  /** A short date to show, for rows outside the selected day ("Thu 3"). */
  dateLabel?: string | undefined;
  /** The bot the task is assigned to, by name. */
  assignee?: string | undefined;
  onToggle: (done: boolean) => void;
  /** Plays the task sound on the click that completes (the app passes `playTaskCompletionSound`). */
  onComplete?: (() => void) | undefined;
  action?: JSX.Element;
}

/** WP-MOTION's `CheckboxComplete` (67 ms fill, strike in the click frame); the ring's colour is the priority. */
export function PlannerTaskRow(props: PlannerTaskRowProps) {
  const { t } = useText();
  const tone = () =>
    props.task.priority >= PLANNER_IMPORTANT_PRIORITY
      ? "important"
      : props.task.status === "in_progress"
        ? "progress"
        : props.task.priority > 0
          ? "medium"
          : "none";
  const badges = () => (
    <span class="today-row-badges">
      <Show when={props.dateLabel}>{(date) => <span class="today-badge">{date()}</span>}</Show>
      <Show when={props.task.due?.time}>{(time) => <span class="today-badge">{time()}</span>}</Show>
      <Show when={props.task.repeat}>
        <span class="today-badge" data-kind="habit">
          <Flame aria-hidden="true" />
          {t("app.today.habit")}
        </span>
      </Show>
      <Show when={props.assignee}>
        {(name) => (
          <span class="today-badge" data-kind="bot">
            {name()}
          </span>
        )}
      </Show>
      <For each={props.task.tags.slice(0, 3)}>{(tag) => <span class="today-badge">#{tag}</span>}</For>
    </span>
  );
  const hasBadges = () =>
    !props.compact &&
    (props.dateLabel !== undefined ||
      props.task.due?.time !== undefined ||
      props.task.repeat !== undefined ||
      props.assignee !== undefined ||
      props.task.tags.length > 0);
  return (
    <li
      class="today-row"
      data-entity="task"
      data-id={props.task.id}
      data-tone={tone()}
      data-done={props.done ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
    >
      <CheckboxComplete
        class="today-task"
        checked={props.done}
        onChange={(done) => props.onToggle(done)}
        onComplete={() => props.onComplete?.()}
        label={<span class="today-row-title">{props.task.title}</span>}
        meta={hasBadges() ? badges() : undefined}
      />
      <Show when={props.action}>
        <span class="today-row-action">{props.action}</span>
      </Show>
    </li>
  );
}

export function PlannerEventRow(props: { event: PlannerEvent; time: string }) {
  return (
    <li class="today-row" data-entity="event" data-id={props.event.id}>
      <span class="today-event-dot" aria-hidden="true" />
      <span class="today-row-main">
        <span class="today-row-title">{props.event.title}</span>
        <span class="today-row-badges">
          <span class="today-badge">{props.time}</span>
          <Show when={props.event.location}>{(where) => <span class="today-badge">{where()}</span>}</Show>
        </span>
      </span>
    </li>
  );
}

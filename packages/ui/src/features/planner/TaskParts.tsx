import type { PlannerTask } from "@openbot/contracts/planner";
import { plannerTaskBot, plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import {
  Bell,
  CalendarDays,
  Checkbox,
  Clock3,
  Flame,
  Hourglass,
  ListChecks,
  MessageSquare,
  UserRound,
} from "@openbot/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { type PlannerTaskAgent, PRIORITY_LABEL, plannerAgentName, plannerDueLabel } from "./planner-tasks-model";

export function TaskCheck(props: { task: PlannerTask; onToggle: (done: boolean) => void }) {
  const { t } = useText();
  return (
    <Checkbox
      class="planner-task-check"
      data-priority={props.task.priority}
      checked={plannerTaskDone(props.task)}
      aria-label={t("app.planner.tasks.complete", { title: props.task.title })}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onChange={(event) => props.onToggle(event.currentTarget.checked)}
    />
  );
}

export function TaskBotAvatar(props: { task: PlannerTask; agents: readonly PlannerTaskAgent[] }) {
  const { t } = useText();
  const bot = () => plannerTaskBot(props.task);
  const agent = () => props.agents.find((entry) => entry.id === bot());
  return (
    <Show
      when={bot()}
      fallback={
        <span class="planner-owner-avatar planner-owner-user" title={t("app.planner.tasks.owner.you")}>
          <UserRound aria-hidden="true" />
        </span>
      }
    >
      <span class="planner-owner-avatar" title={plannerAgentName(props.agents, bot()) ?? ""}>
        <AgentAvatar agent={agent()?.avatar} seed={agent()?.avatar ? undefined : (bot() ?? "agent")} motion="idle" />
      </span>
    </Show>
  );
}

export function TaskMeta(props: {
  task: PlannerTask;
  today: string;
  subtasks: { done: number; total: number } | null;
  showDue?: boolean;
}) {
  const { t, format } = useText();
  const due = () => (props.showDue === false ? null : plannerDueLabel(props.task, props.today, t, format.date));
  const overdue = () =>
    !plannerTaskDone(props.task) && !props.task.due?.period && (props.task.due?.date ?? "9999") < props.today;
  const runs = () =>
    props.task.links.filter((link) => link.kind === "run" || link.kind === "chat").length +
    props.task.drafts.filter((draft) => draft.threadId).length;
  return (
    <span class="planner-task-meta">
      <Show when={props.subtasks}>
        {(count) => (
          <span class="planner-meta-chip">
            <ListChecks aria-hidden="true" />
            {`${count().done}/${count().total}`}
          </span>
        )}
      </Show>
      <Show when={due()}>
        {(label) => (
          <span class="planner-meta-chip" data-overdue={overdue() ? "" : undefined}>
            <CalendarDays aria-hidden="true" />
            {label()}
          </span>
        )}
      </Show>
      <Show when={props.task.status === "waiting" && props.task.waitUntil}>
        {(until) => (
          <span class="planner-meta-chip">
            <Hourglass aria-hidden="true" />
            {t("app.planner.tasks.badge.waitUntil", { date: until() })}
          </span>
        )}
      </Show>
      <Show when={props.task.priority > 0}>
        <span class="planner-meta-chip" data-priority={props.task.priority}>
          <Flame aria-hidden="true" />
          {t(PRIORITY_LABEL[props.task.priority])}
        </span>
      </Show>
      <Show when={props.task.durationMin}>
        {(minutes) => (
          <span class="planner-meta-chip">
            <Clock3 aria-hidden="true" />
            {t("app.planner.tasks.badge.minutes", { count: minutes() })}
          </span>
        )}
      </Show>
      <Show when={props.task.reminderAt}>
        <span class="planner-meta-chip">
          <Bell aria-hidden="true" />
        </span>
      </Show>
      <Show when={runs() > 0}>
        <span class="planner-meta-chip">
          <MessageSquare aria-hidden="true" />
          {t("app.planner.tasks.badge.runs", { count: runs() })}
        </span>
      </Show>
      <For each={props.task.tags}>{(tag) => <span class="planner-meta-chip planner-meta-tag">{`#${tag}`}</span>}</For>
    </span>
  );
}

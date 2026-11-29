import type {
  PlannerOp,
  PlannerPriority,
  PlannerTask,
  PlannerTaskPatch,
  PlannerTaskStatus,
} from "@openbot/contracts/planner";
import { plannerAddDays, plannerParseDateWord, plannerTaskBot } from "@openbot/contracts/planner-task-groups";
import type { AppTextKey } from "@openbot/i18n";
import {
  Bell,
  buttonVariants,
  CalendarDays,
  CircleDot,
  Clock3,
  CornerDownLeft,
  DropdownMenu,
  Flame,
  Hourglass,
  Input,
  Plus,
  Repeat,
  Tag,
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import {
  DURATION_CHOICES,
  type PlannerTaskAgent,
  PRIORITY_LABEL,
  plannerAgentName,
  plannerDueLabel,
  plannerDueOp,
  plannerReminderAt,
  STATUS_LABEL,
} from "./planner-tasks-model";

const DUE_WORDS: readonly { word: string; label: AppTextKey }[] = [
  { word: "today", label: "app.planner.tasks.move.today" },
  { word: "tomorrow", label: "app.planner.tasks.move.tomorrow" },
  { word: "next week", label: "app.planner.tasks.move.nextWeek" },
  { word: "this week", label: "app.planner.tasks.move.thisWeek" },
  { word: "this month", label: "app.planner.tasks.move.thisMonth" },
  { word: "someday", label: "app.planner.tasks.move.someday" },
];

const REMINDERS = [
  { choice: "hour", label: "app.planner.tasks.reminder.hour" },
  { choice: "threeHours", label: "app.planner.tasks.reminder.threeHours" },
  { choice: "evening", label: "app.planner.tasks.reminder.evening" },
  { choice: "morning", label: "app.planner.tasks.reminder.morning" },
  { choice: "nextWeek", label: "app.planner.tasks.reminder.nextWeek" },
] as const satisfies readonly { choice: string; label: AppTextKey }[];

const PRIORITIES: readonly PlannerPriority[] = [3, 2, 1, 0];
const STATUSES: readonly PlannerTaskStatus[] = ["inbox", "todo", "in_progress", "waiting", "done", "cancelled"];

interface BadgeRowProps {
  task: PlannerTask;
  today: string;
  agents: readonly PlannerTaskAgent[];
  onApply: (op: PlannerOp) => void;
  onSelect: (id: string) => void;
  parentTitle: string | null;
}

function Badge(props: { label: string; icon?: JSX.Element; children: JSX.Element; tone?: string }) {
  return (
    <DropdownMenu.Root placement="bottom-start" gutter={4}>
      <DropdownMenu.Trigger
        class={[buttonVariants({ variant: "secondary", size: "xs" }), "planner-badge"]}
        data-tone={props.tone}
        aria-label={props.label}
      >
        {props.icon}
        <span class="planner-badge-text">{props.label}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="planner-menu" aria-label={props.label}>
          {props.children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function BadgeRow(props: BadgeRowProps) {
  const { t, format } = useText();
  const [editing, setEditing] = createSignal<"date" | "tag" | null>(null);
  const [invalid, setInvalid] = createSignal(false);
  const patch = (value: PlannerTaskPatch) =>
    props.onApply({ kind: "update", entity: "task", id: props.task.id, patch: value });
  const setDue = (word: string) => {
    const due = plannerParseDateWord(word, props.today);
    if (due === undefined) return false;
    props.onApply(plannerDueOp(props.task, due));
    return true;
  };
  const bot = () => plannerTaskBot(props.task);
  const botAgent = () => props.agents.find((agent) => agent.id === bot());
  const remove = (action: () => void) => (
    <>
      <DropdownMenu.Separator />
      <DropdownMenu.Item class="planner-menu-danger" onSelect={action}>
        {t("app.planner.tasks.badge.remove")}
      </DropdownMenu.Item>
    </>
  );
  const dueItems = () => (
    <>
      <For each={DUE_WORDS}>
        {(entry) => <DropdownMenu.Item onSelect={() => setDue(entry.word)}>{t(entry.label)}</DropdownMenu.Item>}
      </For>
      <DropdownMenu.Item onSelect={() => setEditing("date")}>{t("app.planner.tasks.badge.custom")}</DropdownMenu.Item>
    </>
  );
  const priorityItems = () => (
    <For each={PRIORITIES}>
      {(value) => (
        <DropdownMenu.Item onSelect={() => patch({ priority: value })}>{t(PRIORITY_LABEL[value])}</DropdownMenu.Item>
      )}
    </For>
  );
  const durationItems = () => (
    <For each={DURATION_CHOICES}>
      {(minutes) => (
        <DropdownMenu.Item onSelect={() => patch({ durationMin: minutes })}>
          {t("app.planner.tasks.badge.minutes", { count: minutes })}
        </DropdownMenu.Item>
      )}
    </For>
  );
  const reminderItems = () => (
    <For each={REMINDERS}>
      {(entry) => (
        <DropdownMenu.Item onSelect={() => patch({ reminderAt: plannerReminderAt(entry.choice, new Date()) })}>
          {t(entry.label)}
        </DropdownMenu.Item>
      )}
    </For>
  );
  const botItems = () => (
    <>
      <DropdownMenu.Item onSelect={() => patch({ assignees: [] })}>
        {t("app.planner.tasks.owner.noBot")}
      </DropdownMenu.Item>
      <For each={props.agents}>
        {(agent) => (
          <DropdownMenu.Item
            onSelect={() => patch({ assignees: [agent.id, ...props.task.assignees.filter((id) => id !== agent.id)] })}
          >
            {agent.name}
          </DropdownMenu.Item>
        )}
      </For>
    </>
  );
  const statusItems = () => (
    <For each={STATUSES}>
      {(status) => (
        <DropdownMenu.Item
          onSelect={() =>
            props.onApply(
              status === "done"
                ? { kind: "complete", id: props.task.id, done: true }
                : {
                    kind: "move",
                    ids: [props.task.id],
                    to:
                      status === "waiting"
                        ? { status, waitUntil: plannerAddDays(props.today, 1) }
                        : { status, ...(props.task.waitUntil ? { waitUntil: null } : {}) },
                  },
            )
          }
        >
          {t(STATUS_LABEL[status])}
        </DropdownMenu.Item>
      )}
    </For>
  );
  const sub = (label: AppTextKey, items: () => JSX.Element) => (
    <DropdownMenu.Sub overlap gutter={4}>
      <DropdownMenu.SubTrigger>{t(label)}</DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent class="ui-action-menu planner-menu">{items()}</DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
  const commitEdit = (value: string) => {
    if (editing() === "date") {
      if (!setDue(value)) return setInvalid(true);
    } else if (value.trim() !== "") {
      const tag = value.trim().replace(/^#/u, "");
      if (!props.task.tags.includes(tag)) patch({ tags: [...props.task.tags, tag] });
    }
    setInvalid(false);
    setEditing(null);
  };
  return (
    <div class="planner-badges">
      <Show when={plannerDueLabel(props.task, props.today, t, format.date)}>
        {(label) => (
          <Badge label={label()} icon={<CalendarDays aria-hidden="true" />}>
            {dueItems()}
            {remove(() => props.onApply(plannerDueOp(props.task, null)))}
          </Badge>
        )}
      </Show>
      <Show when={props.task.status !== "inbox" && props.task.status !== "todo"}>
        <Badge
          label={t(STATUS_LABEL[props.task.status])}
          icon={<CircleDot aria-hidden="true" />}
          tone={props.task.status}
        >
          {statusItems()}
        </Badge>
      </Show>
      <Show when={props.task.waitUntil}>
        {(until) => (
          <Badge
            label={t("app.planner.tasks.badge.waitUntil", { date: until() })}
            icon={<Hourglass aria-hidden="true" />}
          >
            <DropdownMenu.Item
              onSelect={() =>
                props.onApply({ kind: "move", ids: [props.task.id], to: { waitUntil: plannerAddDays(props.today, 1) } })
              }
            >
              {t("app.planner.tasks.move.tomorrow")}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() =>
                props.onApply({ kind: "move", ids: [props.task.id], to: { waitUntil: plannerAddDays(props.today, 7) } })
              }
            >
              {t("app.planner.tasks.move.nextWeek")}
            </DropdownMenu.Item>
            {remove(() =>
              props.onApply({ kind: "move", ids: [props.task.id], to: { waitUntil: null, status: "todo" } }),
            )}
          </Badge>
        )}
      </Show>
      <Show when={props.task.priority > 0}>
        <Badge
          label={t(PRIORITY_LABEL[props.task.priority])}
          icon={<Flame aria-hidden="true" />}
          tone={`priority-${props.task.priority}`}
        >
          {priorityItems()}
        </Badge>
      </Show>
      <Show when={props.task.durationMin}>
        {(minutes) => (
          <Badge
            label={t("app.planner.tasks.badge.minutes", { count: minutes() })}
            icon={<Clock3 aria-hidden="true" />}
          >
            {durationItems()}
            {remove(() => patch({ durationMin: null }))}
          </Badge>
        )}
      </Show>
      <Show when={props.task.reminderAt}>
        {(at) => (
          <Badge
            label={format.date(new Date(at()), { weekday: "short", hour: "numeric", minute: "2-digit" })}
            icon={<Bell aria-hidden="true" />}
          >
            {reminderItems()}
            {remove(() => patch({ reminderAt: null }))}
          </Badge>
        )}
      </Show>
      <Show when={bot()}>
        <Badge
          label={plannerAgentName(props.agents, bot()) ?? ""}
          icon={
            <span class="planner-owner-avatar">
              <AgentAvatar
                agent={botAgent()?.avatar}
                seed={botAgent()?.avatar ? undefined : (bot() ?? "agent")}
                motion="idle"
              />
            </span>
          }
        >
          {botItems()}
        </Badge>
      </Show>
      <For each={props.task.tags}>
        {(tag) => (
          <Badge label={`#${tag}`} icon={<Tag aria-hidden="true" />}>
            {remove(() => patch({ tags: props.task.tags.filter((entry) => entry !== tag) }))}
          </Badge>
        )}
      </For>
      <Show when={props.parentTitle}>
        {(title) => (
          <Badge
            label={t("app.planner.tasks.badge.subtaskOf", { title: title() })}
            icon={<CornerDownLeft aria-hidden="true" />}
          >
            <DropdownMenu.Item onSelect={() => props.task.parentId && props.onSelect(props.task.parentId)}>
              {t("app.planner.tasks.badge.openParent")}
            </DropdownMenu.Item>
            {remove(() => props.onApply({ kind: "move", ids: [props.task.id], to: { parentId: null } }))}
          </Badge>
        )}
      </Show>
      <Show when={props.task.repeat}>
        <span class="planner-badge planner-badge-static">
          <Repeat aria-hidden="true" />
          <span class="planner-badge-text">{t("app.planner.tasks.badge.repeats")}</span>
        </span>
      </Show>
      <DropdownMenu.Root placement="bottom-start" gutter={4}>
        <DropdownMenu.Trigger
          class={[buttonVariants({ variant: "ghost", size: "xs" }), "planner-badge planner-badge-add"]}
          aria-label={t("app.planner.tasks.badge.add")}
        >
          <Plus aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.tasks.badge.add")}>
            <Show when={!props.task.due}>{sub("app.planner.tasks.field.due", dueItems)}</Show>
            <Show when={props.task.priority === 0}>{sub("app.planner.tasks.field.priority", priorityItems)}</Show>
            <Show when={!props.task.reminderAt}>{sub("app.planner.tasks.field.reminder", reminderItems)}</Show>
            <Show when={!props.task.durationMin}>{sub("app.planner.tasks.field.duration", durationItems)}</Show>
            <Show when={!bot()}>{sub("app.planner.tasks.field.bot", botItems)}</Show>
            <Show when={props.task.status === "inbox" || props.task.status === "todo"}>
              {sub("app.planner.tasks.field.status", statusItems)}
            </Show>
            <DropdownMenu.Item onSelect={() => setEditing("tag")}>{t("app.planner.tasks.field.tag")}</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Show when={editing()}>
        {(kind) => (
          <Input
            ref={(element: HTMLInputElement) => queueMicrotask(() => element.focus())}
            class="planner-badge-input"
            size="sm"
            invalid={invalid()}
            aria-label={kind() === "date" ? t("app.planner.tasks.field.due") : t("app.planner.tasks.field.tag")}
            placeholder={
              kind() === "date" ? t("app.planner.tasks.datePlaceholder") : t("app.planner.tasks.tagPlaceholder")
            }
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (event.currentTarget instanceof HTMLInputElement) commitEdit(event.currentTarget.value);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setInvalid(false);
                setEditing(null);
              }
            }}
            onBlur={() => {
              setInvalid(false);
              setEditing(null);
            }}
          />
        )}
      </Show>
    </div>
  );
}

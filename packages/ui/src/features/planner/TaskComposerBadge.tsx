import { parsePlannerQuickAdd, plannerSlashTaskText } from "@openbot/contracts/planner-quick-add";
import { CalendarDays, Hash, ListTodo, UserRound } from "@openbot/ui";
import { createMemo, For, Show } from "solid-js";
import { useText } from "../../text";
import { plannerDueLabel, plannerPriorityKey } from "./task-card-format";

/**
 * Fork (docs/fork/FEATURES.md #150): under a composer line that starts with `/task`, the kind badge and what the
 * line will set (date and time, tags, priority, bot), parsed on each keystroke by the same parser the backend
 * uses. The chips show at once, with no animation (REPORT.md §3b #13, #15): a date word turns into a red date
 * chip the moment it is complete.
 */

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function TaskComposerBadge(props: { value: string }) {
  const { t, locale } = useText();
  const text = createMemo(() => plannerSlashTaskText(props.value));
  const day = today();
  const parsed = createMemo(() => {
    const line = text();
    return line === null ? null : parsePlannerQuickAdd(line, { today: day });
  });
  const due = createMemo(() => {
    const label = plannerDueLabel(parsed()?.due, day, locale());
    if (!label) return null;
    const name =
      label.kind === "date"
        ? label.text
        : t(
            label.kind === "today"
              ? "app.plannerTask.today"
              : label.kind === "tomorrow"
                ? "app.plannerTask.tomorrow"
                : label.kind === "yesterday"
                  ? "app.plannerTask.yesterday"
                  : "app.plannerTask.someday",
          );
    return label.time ? `${name} ${label.time}` : name;
  });
  const others = createMemo(() =>
    (parsed()?.tokens ?? []).filter((token) => token.kind === "tag" || token.kind === "assignee"),
  );
  return (
    <Show when={parsed()}>
      {(task) => (
        <div class="planner-composer-task" data-planner-composer-task="">
          <span class="planner-task-badge planner-task-kind">
            <ListTodo aria-hidden="true" />
            {t("app.plannerTask.kind")}
          </span>
          <Show when={due()}>
            {(label) => (
              <span class="planner-task-badge planner-task-due">
                <CalendarDays aria-hidden="true" />
                {label()}
              </span>
            )}
          </Show>
          <Show when={plannerPriorityKey(task().priority ?? 0)}>
            {(key) => (
              <span class="planner-task-badge planner-task-priority" data-priority={task().priority}>
                {"!".repeat(task().priority ?? 0)} {t(key())}
              </span>
            )}
          </Show>
          <For each={others()}>
            {(token) => (
              <span class={token.kind === "tag" ? "planner-task-badge planner-task-tag" : "planner-task-badge"}>
                {token.kind === "tag" ? <Hash aria-hidden="true" /> : <UserRound aria-hidden="true" />}
                {token.kind === "tag" ? token.text.replace(/^#/u, "") : token.text}
              </span>
            )}
          </For>
          <Show when={task().tokens.length === 0}>
            <span class="planner-composer-hint">{t("app.plannerTask.composerHint")}</span>
          </Show>
        </div>
      )}
    </Show>
  );
}

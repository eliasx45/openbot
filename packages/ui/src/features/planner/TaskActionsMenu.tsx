import type { PlannerTask } from "@openbot/contracts/planner";
import type { AppTextKey } from "@openbot/i18n";
import { buttonVariants, DropdownMenu, Ellipsis } from "@openbot/ui";
import { For } from "solid-js";
import { useText } from "../../text";

const QUICK_MOVES: readonly { word: string; label: AppTextKey }[] = [
  { word: "today", label: "app.planner.tasks.move.today" },
  { word: "tomorrow", label: "app.planner.tasks.move.tomorrow" },
  { word: "next week", label: "app.planner.tasks.move.nextWeek" },
  { word: "someday", label: "app.planner.tasks.move.someday" },
  { word: "waiting", label: "app.planner.tasks.move.waiting" },
  { word: "inbox", label: "app.planner.tasks.move.inbox" },
  { word: "in progress", label: "app.planner.tasks.move.inProgress" },
];

export function TaskActionsMenu(props: {
  task: PlannerTask;
  actions: { onQuickMove: (task: PlannerTask, word: string) => void; onTrash: (task: PlannerTask) => void };
}) {
  const { t } = useText();
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4}>
      <DropdownMenu.Trigger
        class={buttonVariants({ variant: "ghost", size: "icon-xs" })}
        aria-label={t("app.planner.tasks.actions", { title: props.task.title })}
        onClick={(event: MouseEvent) => event.stopPropagation()}
        onPointerDown={(event: PointerEvent) => event.stopPropagation()}
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="planner-menu"
          aria-label={t("app.planner.tasks.actions", { title: props.task.title })}
        >
          <For each={QUICK_MOVES}>
            {(move) => (
              <DropdownMenu.Item onSelect={() => props.actions.onQuickMove(props.task, move.word)}>
                {t(move.label)}
              </DropdownMenu.Item>
            )}
          </For>
          <DropdownMenu.Separator />
          <DropdownMenu.Item class="planner-menu-danger" onSelect={() => props.actions.onTrash(props.task)}>
            {t("app.planner.tasks.trash")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

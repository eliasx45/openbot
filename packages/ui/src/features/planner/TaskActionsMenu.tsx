import type { PlannerTask } from "@openbot/contracts/planner";
import type { AppTextKey } from "@openbot/i18n";
import { buttonVariants, DropdownMenu, Ellipsis } from "@openbot/ui";
import { For, Show } from "solid-js";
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

/** Fork (WP-HABITS): "Repeat as habit…" opens the repeat editor at the ⋯ button; "Stop habit" makes it a task. */
export interface TaskHabitActions {
  onRepeat?: ((task: PlannerTask, anchor: HTMLElement) => void) | undefined;
  onStopHabit?: ((task: PlannerTask) => void) | undefined;
}

export function TaskActionsMenu(props: {
  task: PlannerTask;
  actions: {
    onQuickMove: (task: PlannerTask, word: string) => void;
    onTrash: (task: PlannerTask) => void;
  } & TaskHabitActions;
  /** Fork (WP-HABITS): the row keeps its hover buttons while the menu is open (the pointer is on the menu). */
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const { t } = useText();
  let trigger: HTMLElement | undefined;
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4} onOpenChange={(open: boolean) => props.onOpenChange?.(open)}>
      <DropdownMenu.Trigger
        class={buttonVariants({ variant: "ghost", size: "icon-xs" })}
        aria-label={t("app.planner.tasks.actions", { title: props.task.title })}
        onClick={(event: MouseEvent) => {
          event.stopPropagation();
          if (event.currentTarget instanceof HTMLElement) trigger = event.currentTarget;
        }}
        onPointerDown={(event: PointerEvent) => {
          event.stopPropagation();
          if (event.currentTarget instanceof HTMLElement) trigger = event.currentTarget;
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.currentTarget instanceof HTMLElement) trigger = event.currentTarget;
        }}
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
          <Show when={props.actions.onRepeat}>
            {(onRepeat) => (
              <>
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => trigger && onRepeat()(props.task, trigger)}>
                  {props.task.repeat ? t("app.planner.tasks.repeatHabit") : t("app.planner.tasks.repeatAsHabit")}
                </DropdownMenu.Item>
                <Show when={props.task.repeat && props.actions.onStopHabit}>
                  {(onStop) => (
                    <DropdownMenu.Item onSelect={() => onStop()(props.task)}>
                      {t("app.planner.tasks.stopHabit")}
                    </DropdownMenu.Item>
                  )}
                </Show>
              </>
            )}
          </Show>
          <DropdownMenu.Separator />
          <DropdownMenu.Item class="planner-menu-danger" onSelect={() => props.actions.onTrash(props.task)}>
            {t("app.planner.tasks.trash")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

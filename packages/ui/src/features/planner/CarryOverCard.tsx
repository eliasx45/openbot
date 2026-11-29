// Fork (docs/fork/FEATURES.md #151, WP-TODAY): "From yesterday you still have…" and "Still on your plate today".
// "Move all to today ▾" is a split button: the main part moves every task (one change, one ⌘Z), the arrow offers
// other days. Each row's → moves that one task. Hide hides the card until tomorrow. The card shows at most
// `PREVIEW` rows; "Move all" still moves all of them (the backend finds them, not this list).

import type { PlannerTask } from "@openbot/contracts/planner";
import type { PlannerCarryOverTarget, PlannerSummaryChip } from "@openbot/contracts/planner-today";
import { ArrowDown, ArrowRight, Button, ChevronDown, DropdownMenu, IconButton } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { For, Show } from "solid-js";
import { PlannerTaskRow } from "./PlannerTaskRow";
import { ChipList } from "./SummarySentence";

export const CARRY_OVER_PREVIEW = 5;

export interface CarryOverTargetOption {
  to: PlannerCarryOverTarget;
  label: string;
}

export interface CarryOverCardProps {
  kind: "carry" | "plate";
  title: string;
  chips: readonly PlannerSummaryChip[];
  tasks: readonly PlannerTask[];
  /** How many tasks the card stands for (may be more than `tasks`). */
  total: number;
  moveAllLabel: string;
  moveOneLabel: (task: PlannerTask) => string;
  /** The ▾ menu: other days. */
  targets: readonly CarryOverTargetOption[];
  busy?: boolean;
  doneIds?: ReadonlySet<string>;
  onMoveAll: (to?: PlannerCarryOverTarget) => void;
  onMoveOne: (task: PlannerTask) => void;
  onToggle: (task: PlannerTask, done: boolean) => void;
  onComplete?: (() => void) | undefined;
  onHide: () => void;
}

export function CarryOverCard(props: CarryOverCardProps) {
  const { t, format } = useText();
  const shown = () => props.tasks.slice(0, CARRY_OVER_PREVIEW);
  const more = () => Math.max(0, props.total - shown().length);
  return (
    <section class="today-card today-carry" data-kind={props.kind} aria-label={props.title}>
      <p class="today-card-sentence">
        <span>{props.title}</span>
        <ChipList chips={props.chips} />
      </p>
      <ul class="today-list today-carry-list">
        <For each={shown()} keyed={(task) => task.id}>
          {(task) => (
            <PlannerTaskRow
              task={task()}
              done={props.doneIds?.has(task().id) ?? false}
              compact
              onToggle={(done) => props.onToggle(task(), done)}
              onComplete={props.onComplete}
              action={
                <IconButton
                  variant="ghost"
                  size="icon-sm"
                  class="today-row-move"
                  label={props.moveOneLabel(task())}
                  disabled={props.busy}
                  onClick={() => props.onMoveOne(task())}
                >
                  <ArrowRight />
                </IconButton>
              }
            />
          )}
        </For>
      </ul>
      <Show when={more() > 0}>
        <p class="today-card-more">{t("app.today.carry.more", { count: more(), shown: format.number(more()) })}</p>
      </Show>
      <div class="today-card-actions">
        <div class="today-split" data-busy={props.busy ? "" : undefined}>
          <Button
            type="button"
            size="sm"
            class="today-split-main"
            disabled={props.busy}
            onClick={() => props.onMoveAll()}
          >
            <ArrowDown aria-hidden="true" />
            <span>{props.moveAllLabel}</span>
          </Button>
          <DropdownMenu.Root placement="bottom-start" gutter={6}>
            <DropdownMenu.Trigger
              class="ui-button ui-button-size-sm today-split-more"
              aria-label={t("app.today.moreTargets")}
              disabled={props.busy}
            >
              <ChevronDown aria-hidden="true" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="today-split-menu">
                <For each={props.targets}>
                  {(target) => (
                    <DropdownMenu.Item onSelectAfterClose={() => props.onMoveAll(target.to)}>
                      <span>{target.label}</span>
                    </DropdownMenu.Item>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
        <Button type="button" variant="ghost" size="sm" class="today-hide" onClick={() => props.onHide()}>
          {t("app.today.hide")}
        </Button>
      </div>
    </section>
  );
}

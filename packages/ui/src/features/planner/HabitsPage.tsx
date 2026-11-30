// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits page, without data access (the
// renderer's `habits-page.tsx` feeds it). Header "3 due today · 1 done today" with New habit, a funnel (group by
// None, Date or Tag; filter by tag), one row per habit (virtualized), and the habit's detail in WP-MOTION's
// `SidePane`. The repeat editor is WP-MOTION's `AnchoredPopover`. Rows, groups and the pane's layout change in
// one frame (REPORT §3a); the checkbox, the popover and the pane fade use the kit's timings.

import type { PlannerHabitEntry, PlannerRepeatRule } from "@openbot/contracts/planner";
import type { PlannerHabit, PlannerHabitList } from "@openbot/contracts/planner-habits";
import { Button, buttonVariants, Check, DropdownMenu, Filter, Flame, Plus } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";
import { SidePane } from "../../planner-motion/SidePane";
import { useText } from "../../text";
import { PageHeader, type PageHeaderFrame } from "../window/PageHeader";
import { HabitDetail } from "./HabitDetail";
import { HabitRow } from "./HabitRow";
import {
  HABIT_GROUP_BYS,
  HABIT_GROUP_HEIGHT,
  HABIT_ROW_HEIGHT,
  type HabitDateGroup,
  type HabitGroupBy,
  type HabitListRow,
  habitListRows,
  habitTags,
} from "./habits-model";
import { PlannerVirtualRows } from "./PlannerVirtualRows";
import { RepeatEditor } from "./RepeatEditor";

export interface HabitsPageProps {
  list: PlannerHabitList | null;
  groupBy: HabitGroupBy;
  tag: string | null;
  selectedId: string | null;
  history: readonly PlannerHabitEntry[] | null;
  stripEnd: string;
  selectedDay: string | null;
  frame?: PageHeaderFrame | undefined;
  onBack?: (() => void) | undefined;
  /** Fork (WP-UNDO): the History button. */
  headerActions?: JSX.Element | undefined;
  onGroupBy: (groupBy: HabitGroupBy) => void;
  onTag: (tag: string | null) => void;
  onSelect: (id: string | null) => void;
  onStrip: (end: string) => void;
  onSelectDay: (date: string | null) => void;
  onToggle: (habit: PlannerHabit, done: boolean) => void;
  onToggleDay: (habit: PlannerHabit, date: string, done: boolean) => void;
  onCompleteSound?: (() => void) | undefined;
  onCreate: () => void;
  onRename: (habit: PlannerHabit, title: string) => void;
  onSaveRule: (habit: PlannerHabit, rule: PlannerRepeatRule | null) => void;
}

function Mark(props: { on: boolean }) {
  return (
    <span class="ui-menu-check" data-checked={props.on ? "" : undefined} aria-hidden="true">
      <Show when={props.on}>
        <Check />
      </Show>
    </span>
  );
}

type GroupRow = Extract<HabitListRow, { kind: "group" }>;
type HabitItemRow = Extract<HabitListRow, { kind: "habit" }>;

export function HabitsPage(props: HabitsPageProps) {
  const { t, format } = useText();
  let scroller: HTMLDivElement | undefined;
  const [editing, setEditing] = createSignal<{ id: string; anchor: HTMLElement } | null>(null);
  const today = () => props.list?.today ?? "";
  const habits = createMemo(() => {
    const all = props.list?.habits ?? [];
    const tag = props.tag?.toLowerCase();
    return tag ? all.filter((habit) => habit.task.tags.some((entry) => entry.toLowerCase() === tag)) : all;
  });
  const rows = createMemo(() => habitListRows(habits(), props.groupBy, today()));
  const tags = createMemo(() => habitTags(props.list?.habits ?? []));
  const byId = createMemo(() => new Map((props.list?.habits ?? []).map((habit) => [habit.task.id, habit])));
  const selected = () => (props.selectedId ? (byId().get(props.selectedId) ?? null) : null);
  const groupLabel = (row: GroupRow) => {
    const group = row.group;
    if (typeof group === "object") return group.tag === null ? t("app.habits.group.noTag") : `#${group.tag}`;
    const labels: Record<HabitDateGroup, string> = {
      today: t("app.habits.group.today"),
      tomorrow: t("app.habits.group.tomorrow"),
      week: t("app.habits.group.week"),
      later: t("app.habits.group.later"),
      completed: t("app.habits.group.completed"),
    };
    return labels[group];
  };
  const groupByLabel = (value: HabitGroupBy) =>
    value === "none"
      ? t("app.habits.groupBy.none")
      : value === "date"
        ? t("app.habits.groupBy.date")
        : t("app.habits.groupBy.tag");
  const asGroup = (row: HabitListRow): GroupRow | null => (row.kind === "group" ? row : null);
  const asHabit = (row: HabitListRow): HabitItemRow | null => (row.kind === "habit" ? row : null);
  const summary = () =>
    props.list
      ? t("app.habits.summary", {
          due: format.number(props.list.dueToday),
          done: format.number(props.list.doneToday),
        })
      : "";

  return (
    <div class="habits-page" data-pane={selected() ? "" : undefined}>
      <PageHeader title={t("app.habits.title")} frame={props.frame} onBack={props.onBack}>
        <span class="habits-summary" role="status">
          {summary()}
        </span>
        <DropdownMenu.Root placement="bottom-end" gutter={4}>
          <DropdownMenu.Trigger
            class={[
              buttonVariants({ variant: "ghost", size: "icon-sm" }),
              "habits-funnel",
              props.tag || props.groupBy !== "date" ? "habits-funnel-active" : "",
            ]}
            aria-label={t("app.habits.funnel")}
          >
            <Filter aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="planner-menu" aria-label={t("app.habits.funnel")}>
              <span class="planner-menu-label">{t("app.habits.groupBy")}</span>
              <For each={HABIT_GROUP_BYS}>
                {(value) => (
                  <DropdownMenu.Item closeOnSelect={false} onSelect={() => props.onGroupBy(value)}>
                    <Mark on={props.groupBy === value} />
                    <span>{groupByLabel(value)}</span>
                  </DropdownMenu.Item>
                )}
              </For>
              <DropdownMenu.Separator />
              <span class="planner-menu-label">{t("app.habits.tags")}</span>
              <DropdownMenu.Item closeOnSelect={false} onSelect={() => props.onTag(null)}>
                <Mark on={props.tag === null} />
                <span>{t("app.habits.allTags")}</span>
              </DropdownMenu.Item>
              <For each={tags()}>
                {(tag) => (
                  <DropdownMenu.Item closeOnSelect={false} onSelect={() => props.onTag(tag)}>
                    <Mark on={props.tag?.toLowerCase() === tag.toLowerCase()} />
                    <span>#{tag}</span>
                  </DropdownMenu.Item>
                )}
              </For>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {props.headerActions}
        <Button type="button" size="sm" class="habits-new" onClick={props.onCreate}>
          <Plus aria-hidden="true" />
          {t("app.habits.new")}
        </Button>
      </PageHeader>
      <div class="habits-body">
        <div class="habits-scroll" ref={scroller}>
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={props.list}>
                <div class="habits-empty">
                  <Flame aria-hidden="true" />
                  <p>{props.tag ? t("app.habits.emptyTag") : t("app.habits.empty")}</p>
                </div>
              </Show>
            }
          >
            <PlannerVirtualRows
              class="habits-list"
              rows={rows()}
              size={(row) => (row.kind === "group" ? HABIT_GROUP_HEIGHT : HABIT_ROW_HEIGHT)}
              scrollElement={() => scroller}
              renderRow={(row, rowProps) => (
                <div
                  class="habits-virtual-row"
                  data-index={rowProps["data-index"]}
                  style={rowProps.style}
                  ref={rowProps.ref}
                >
                  <Show when={asGroup(row())}>
                    {(group) => (
                      <h2 class="habits-group">
                        {groupLabel(group())}
                        <span class="habits-group-count">{format.number(group().count)}</span>
                      </h2>
                    )}
                  </Show>
                  <Show when={asHabit(row())}>
                    {(item) => (
                      <HabitRow
                        habit={item().habit}
                        today={today()}
                        selected={props.selectedId === item().habit.task.id}
                        onToggle={(done) => props.onToggle(item().habit, done)}
                        onComplete={props.onCompleteSound}
                        onOpen={() => props.onSelect(item().habit.task.id)}
                        onEditRule={(anchor) => setEditing({ id: item().habit.task.id, anchor })}
                      />
                    )}
                  </Show>
                </div>
              )}
            />
          </Show>
        </div>
        <SidePane
          class="habits-pane"
          open={selected() !== null}
          itemKey={props.selectedId ?? ""}
          label={t("app.habits.detail")}
        >
          {(key) => (
            <Show when={byId().get(key)}>
              {(habit) => (
                <HabitDetail
                  habit={habit()}
                  today={today()}
                  history={props.history}
                  stripEnd={props.stripEnd}
                  selectedDay={props.selectedDay}
                  onStrip={props.onStrip}
                  onSelectDay={props.onSelectDay}
                  onToggle={(done) => props.onToggle(habit(), done)}
                  onToggleDay={(date, done) => props.onToggleDay(habit(), date, done)}
                  onComplete={props.onCompleteSound}
                  onRename={(title) => props.onRename(habit(), title)}
                  onEditRule={(anchor) => setEditing({ id: habit().task.id, anchor })}
                  onStop={() => props.onSaveRule(habit(), null)}
                  onClose={() => props.onSelect(null)}
                />
              )}
            </Show>
          )}
        </SidePane>
      </div>
      <Show when={editing()} keyed>
        {(current) => (
          <RepeatEditor
            open
            anchor={current.anchor}
            rule={byId().get(current.id)?.task.repeat}
            onSave={(rule) => {
              setEditing(null);
              const habit = byId().get(current.id);
              if (habit) props.onSaveRule(habit, rule);
            }}
            onStop={() => {
              setEditing(null);
              const habit = byId().get(current.id);
              if (habit) props.onSaveRule(habit, null);
            }}
            onClose={() => setEditing(null)}
          />
        )}
      </Show>
    </div>
  );
}

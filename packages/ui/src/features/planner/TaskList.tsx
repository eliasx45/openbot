import type { PlannerTask } from "@openbot/contracts/planner";
import { type PlannerTaskGroup, plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import { Button, ChevronDown, ChevronRight, Plus } from "@openbot/ui";
import { createSignal, Match, Show, Switch } from "solid-js";
import { ProgressPie } from "../../planner-motion/CheckboxComplete";
import { useText } from "../../text";
import { PlannerVirtualRows } from "./PlannerVirtualRows";
import type { PlannerDragState } from "./planner-task-drag";
import {
  GROUP_ROW_SIZE,
  groupRowOf,
  LIST_ROW_SIZE,
  type PlannerTaskAgent,
  type PlannerTaskRow,
  plannerGroupTitle,
  rowGroupKey,
  taskRowOf,
} from "./planner-tasks-model";
import { captureRows, playCollapse } from "./planner-tasks-motion";
import { TaskActionsMenu, type TaskHabitActions } from "./TaskActionsMenu";
import { TaskBotAvatar, TaskCheck, TaskMeta } from "./TaskParts";

export interface TaskRowActions extends TaskHabitActions {
  onSelect: (id: string) => void;
  onToggleDone: (task: PlannerTask, done: boolean) => void;
  onToggleGroup: (key: string) => void;
  onDragStart: (event: PointerEvent, task: PlannerTask, groupKey: string, element: HTMLElement) => void;
  onQuickMove: (task: PlannerTask, groupKey: string) => void;
  onTrash: (task: PlannerTask) => void;
  onAddSubtask: (task: PlannerTask) => void;
}

export function GroupHeader(props: {
  group: PlannerTaskGroup;
  collapsed: boolean;
  today: string;
  agents: readonly PlannerTaskAgent[];
  dropOver: boolean;
  onToggle: () => void;
}) {
  const { t, format } = useText();
  const title = () => plannerGroupTitle(props.group, props.today, props.agents, t, format.date);
  return (
    <Button
      variant="ghost"
      size="sm"
      class="planner-group-header"
      aria-expanded={!props.collapsed ? "true" : "false"}
      data-drop-over={props.dropOver ? "" : undefined}
      data-overdue={props.group.kind === "overdue" ? "" : undefined}
      onClick={() => props.onToggle()}
    >
      <Show when={props.collapsed} fallback={<ChevronDown class="planner-group-chevron" aria-hidden="true" />}>
        <ChevronRight class="planner-group-chevron" aria-hidden="true" />
      </Show>
      <span class="planner-group-title">{title()}</span>
      <span class="planner-group-count">{props.group.tasks.length}</span>
      <Show when={props.group.progress}>
        {(progress) => (
          <ProgressPie
            class="planner-day-pie"
            done={progress().done}
            total={progress().total}
            label={t("app.planner.tasks.progress", { done: progress().done, total: progress().total })}
          />
        )}
      </Show>
    </Button>
  );
}

export function dragFromRow(event: PointerEvent): boolean {
  if (!(event.target instanceof Element)) return true;
  const control = event.target.closest("button, input, textarea, [role='menuitem']");
  return !control || control.classList.contains("planner-row-open");
}

export function RowOpenButton(props: { title: string; onOpen: () => void }) {
  const { t } = useText();
  return (
    <Button
      variant="ghost"
      class="planner-row-open"
      aria-label={t("app.planner.tasks.open", { title: props.title })}
      onClick={() => props.onOpen()}
    />
  );
}

function TaskListRow(props: {
  task: PlannerTask;
  groupKey: string;
  today: string;
  agents: readonly PlannerTaskAgent[];
  subtasks: { done: number; total: number } | null;
  selected: boolean;
  dragging: boolean;
  actions: TaskRowActions;
}) {
  const { t } = useText();
  const [pointerOn, setHot] = createSignal(false);
  // Fork (WP-HABITS): moving onto the open ⋯ menu leaves the row; keep its buttons (and so the menu) meanwhile.
  const [menuOpen, setMenuOpen] = createSignal(false);
  const hot = () => pointerOn() || menuOpen();
  let row: HTMLDivElement | undefined;
  return (
    <div
      ref={row}
      class="planner-list-row"
      aria-current={props.selected ? "true" : undefined}
      data-done={plannerTaskDone(props.task) ? "" : undefined}
      data-dragging={props.dragging ? "" : undefined}
      data-task-id={props.task.id}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      onFocusIn={() => setHot(true)}
      onPointerDown={(event) => {
        if (!dragFromRow(event)) return;
        if (row) props.actions.onDragStart(event, props.task, props.groupKey, row);
      }}
    >
      <RowOpenButton title={props.task.title} onOpen={() => props.actions.onSelect(props.task.id)} />
      <TaskCheck task={props.task} onToggle={(done) => props.actions.onToggleDone(props.task, done)} />
      <span class="planner-list-body">
        <span class="planner-task-title">{props.task.title}</span>
        <TaskMeta task={props.task} today={props.today} subtasks={props.subtasks} />
      </span>
      <span class="planner-row-actions" data-shown={hot() ? "" : undefined}>
        <Show when={hot()}>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("app.planner.tasks.addSubtask")}
            onClick={(event) => {
              event.stopPropagation();
              props.actions.onAddSubtask(props.task);
            }}
          >
            <Plus aria-hidden="true" />
          </Button>
          <TaskActionsMenu task={props.task} actions={props.actions} onOpenChange={setMenuOpen} />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("app.planner.tasks.open", { title: props.task.title })}
            onClick={(event) => {
              event.stopPropagation();
              props.actions.onSelect(props.task.id);
            }}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </Show>
      </span>
      <TaskBotAvatar task={props.task} agents={props.agents} />
    </div>
  );
}

export function TaskList(props: {
  rows: readonly PlannerTaskRow[];
  today: string;
  agents: readonly PlannerTaskAgent[];
  selectedId: string | null;
  drag: PlannerDragState | null;
  actions: TaskRowActions;
}) {
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  let container: HTMLDivElement | undefined;
  const toggle = (key: string) => {
    const before = captureRows(container);
    props.actions.onToggleGroup(key);
    requestAnimationFrame(() => playCollapse(container, before, key));
  };
  const dropOver = (key: string) => props.drag?.over?.kind === "group" && props.drag.over.key === key;
  return (
    <div class="planner-scroll" ref={setScroller}>
      <PlannerVirtualRows
        class="planner-rows"
        as="ul"
        ref={(element) => {
          container = element;
        }}
        rows={props.rows}
        size={(row) => (row.kind === "group" ? GROUP_ROW_SIZE : LIST_ROW_SIZE)}
        scrollElement={scroller}
        renderRow={(row, virtual) => (
          <li
            class="planner-virtual-row"
            data-index={virtual["data-index"]}
            style={virtual.style}
            ref={virtual.ref}
            data-row-key={row().key}
            data-row-group={row().kind === "group" ? "" : rowGroupKey(row())}
          >
            <Switch>
              <Match when={groupRowOf(row())}>
                {(current) => {
                  const group = () => current().group;
                  return (
                    <div class="planner-group-row" data-drop-group={group().droppable ? group().key : undefined}>
                      <GroupHeader
                        group={group()}
                        collapsed={current().collapsed}
                        today={props.today}
                        agents={props.agents}
                        dropOver={dropOver(group().key)}
                        onToggle={() => toggle(group().key)}
                      />
                    </div>
                  );
                }}
              </Match>
              <Match when={taskRowOf(row())}>
                {(task) => {
                  return (
                    <TaskListRow
                      task={task().task}
                      groupKey={task().groupKey}
                      today={props.today}
                      agents={props.agents}
                      subtasks={task().subtasks}
                      selected={props.selectedId === task().task.id}
                      dragging={props.drag?.taskId === task().task.id}
                      actions={props.actions}
                    />
                  );
                }}
              </Match>
            </Switch>
          </li>
        )}
      />
    </div>
  );
}

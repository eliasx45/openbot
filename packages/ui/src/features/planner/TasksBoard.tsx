import type { PlannerTask } from "@openbot/contracts/planner";
import {
  type PlannerTaskGroup,
  type PlannerTaskIndex,
  plannerSubtaskCount,
  plannerTaskDone,
} from "@openbot/contracts/planner-task-groups";
import { createMemo, createSignal, For, Show } from "solid-js";
import { ProgressPie } from "../../planner-motion/CheckboxComplete";
import { useText } from "../../text";
import { PlannerVirtualRows } from "./PlannerVirtualRows";
import type { PlannerDragState } from "./planner-task-drag";
import { BOARD_CARD_SIZE, type PlannerTaskAgent, plannerGroupTitle } from "./planner-tasks-model";
import { dragFromRow, RowOpenButton, type TaskRowActions } from "./TaskList";
import { TaskBotAvatar, TaskCheck, TaskMeta } from "./TaskParts";

interface CardRow {
  key: string;
  task: PlannerTask;
  index: number;
}

function BoardCard(props: {
  row: CardRow;
  group: PlannerTaskGroup;
  index: PlannerTaskIndex;
  today: string;
  agents: readonly PlannerTaskAgent[];
  selected: boolean;
  drag: PlannerDragState | null;
  actions: TaskRowActions;
}) {
  let card: HTMLDivElement | undefined;
  const over = () => props.drag?.over;
  const dropBefore = () => {
    const target = over();
    return target?.kind === "group" && target.key === props.group.key && target.index === props.row.index;
  };
  return (
    <div
      ref={card}
      class="planner-card"
      data-drop-card={props.row.task.id}
      data-card-index={props.row.index}
      data-task-id={props.row.task.id}
      aria-current={props.selected ? "true" : undefined}
      data-done={plannerTaskDone(props.row.task) ? "" : undefined}
      data-dragging={props.drag?.taskId === props.row.task.id ? "" : undefined}
      data-drop-before={dropBefore() ? "" : undefined}
      onPointerDown={(event) => {
        if (!dragFromRow(event)) return;
        if (card) props.actions.onDragStart(event, props.row.task, props.group.key, card);
      }}
    >
      <RowOpenButton title={props.row.task.title} onOpen={() => props.actions.onSelect(props.row.task.id)} />
      <div class="planner-card-head">
        <TaskCheck task={props.row.task} onToggle={(done) => props.actions.onToggleDone(props.row.task, done)} />
        <span class="planner-task-title">{props.row.task.title}</span>
        <TaskBotAvatar task={props.row.task} agents={props.agents} />
      </div>
      <TaskMeta
        task={props.row.task}
        today={props.today}
        subtasks={plannerSubtaskCount(props.index, props.row.task.id)}
        showDue={props.group.kind !== "day"}
      />
    </div>
  );
}

function BoardColumn(props: {
  group: PlannerTaskGroup;
  index: PlannerTaskIndex;
  today: string;
  agents: readonly PlannerTaskAgent[];
  ordered: boolean;
  selectedId: string | null;
  drag: PlannerDragState | null;
  actions: TaskRowActions;
}) {
  const { t, format } = useText();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const rows = createMemo(() => props.group.tasks.map((task, index): CardRow => ({ key: task.id, task, index })));
  const title = () => plannerGroupTitle(props.group, props.today, props.agents, t, format.date);
  const over = () => {
    const target = props.drag?.over;
    return target?.kind === "group" && target.key === props.group.key;
  };
  const dropAtEnd = () => {
    const target = props.drag?.over;
    return target?.kind === "group" && target.key === props.group.key && target.index === props.group.tasks.length;
  };
  return (
    <section
      class="planner-column"
      aria-label={title()}
      data-drop-group={props.group.droppable ? props.group.key : undefined}
      data-drop-ordered={props.ordered && props.group.droppable ? "" : undefined}
      data-drop-over={over() ? "" : undefined}
      data-drop-end={dropAtEnd() ? "" : undefined}
      data-overdue={props.group.kind === "overdue" ? "" : undefined}
    >
      <header class="planner-column-head">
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
      </header>
      <div class="planner-column-scroll" ref={setScroller}>
        <Show
          when={props.group.tasks.length > 0}
          fallback={<p class="planner-column-empty">{t("app.planner.tasks.dropHere")}</p>}
        >
          <PlannerVirtualRows
            class="planner-column-cards"
            as="ul"
            rows={rows()}
            size={() => BOARD_CARD_SIZE}
            scrollElement={scroller}
            renderRow={(row, virtual) => (
              <li
                class="planner-virtual-card"
                data-index={virtual["data-index"]}
                style={virtual.style}
                ref={virtual.ref}
              >
                <BoardCard
                  row={row()}
                  group={props.group}
                  index={props.index}
                  today={props.today}
                  agents={props.agents}
                  selected={props.selectedId === row().task.id}
                  drag={props.drag}
                  actions={props.actions}
                />
              </li>
            )}
          />
        </Show>
      </div>
    </section>
  );
}

export function TasksBoard(props: {
  groups: readonly PlannerTaskGroup[];
  index: PlannerTaskIndex;
  today: string;
  agents: readonly PlannerTaskAgent[];
  ordered: boolean;
  selectedId: string | null;
  drag: PlannerDragState | null;
  actions: TaskRowActions;
}) {
  const { t } = useText();
  return (
    <section class="planner-board" aria-label={t("app.planner.tasks.layout.board")}>
      <For each={props.groups} keyed={(group) => group.key}>
        {(group) => (
          <BoardColumn
            group={group()}
            index={props.index}
            today={props.today}
            agents={props.agents}
            ordered={props.ordered}
            selectedId={props.selectedId}
            drag={props.drag}
            actions={props.actions}
          />
        )}
      </For>
    </section>
  );
}

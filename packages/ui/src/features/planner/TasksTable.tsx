import type { PlannerPriority, PlannerTask, PlannerTaskStatus } from "@openbot/contracts/planner";
import { plannerTaskBot, plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import {
  Button,
  buttonVariants,
  ChevronDown,
  ChevronRight,
  DropdownMenu,
  GripVertical,
  Input,
  Plus,
} from "@openbot/ui";
import { createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { PlannerVirtualRows } from "./PlannerVirtualRows";
import type { PlannerDragState } from "./planner-task-drag";
import {
  addRowOf,
  GROUP_ROW_SIZE,
  groupRowOf,
  type PlannerTaskAgent,
  type PlannerTaskRow,
  PRIORITY_LABEL,
  plannerAgentName,
  plannerDueLabel,
  rowGroupKey,
  STATUS_LABEL,
  TABLE_ROW_SIZE,
  taskRowOf,
} from "./planner-tasks-model";
import { captureRows, playCollapse } from "./planner-tasks-motion";
import { GroupHeader, RowOpenButton, type TaskRowActions } from "./TaskList";
import { TaskBotAvatar, TaskCheck } from "./TaskParts";

export interface TaskTableActions extends TaskRowActions {
  onToggleExpanded: (id: string) => void;
  onRename: (task: PlannerTask, title: string) => void;
  onSetDue: (task: PlannerTask, text: string) => boolean;
  onSetPriority: (task: PlannerTask, priority: PlannerPriority) => void;
  onSetStatus: (task: PlannerTask, status: PlannerTaskStatus) => void;
  onSetBot: (task: PlannerTask, agentId: string | null) => void;
  onSetTags: (task: PlannerTask, text: string) => void;
  onCreateInGroup: (groupKey: string, title: string, dateText: string) => Promise<boolean>;
  groupDateText: (groupKey: string) => string;
}

const STATUSES: readonly PlannerTaskStatus[] = ["inbox", "todo", "in_progress", "waiting", "done"];
const PRIORITIES: readonly PlannerPriority[] = [3, 2, 1, 0];

function InlineCell(props: {
  label: string;
  display: string;
  edit: string;
  class?: string;
  placeholder?: string;
  onCommit: (value: string) => boolean | undefined;
}) {
  const [editing, setEditing] = createSignal(false);
  const [invalid, setInvalid] = createSignal(false);
  let input: HTMLInputElement | undefined;
  const commit = () => {
    if (!input) return;
    const value = input.value;
    if (value === props.edit) return setEditing(false);
    if (props.onCommit(value) === false) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setEditing(false);
  };
  return (
    <Show
      when={editing()}
      fallback={
        <Button
          variant="ghost"
          size="xs"
          class={["planner-cell-button", props.class]}
          aria-label={props.label}
          onClick={(event) => {
            event.stopPropagation();
            setEditing(true);
          }}
        >
          <span class="planner-cell-text" data-empty={props.display === "" ? "" : undefined}>
            {props.display === "" ? (props.placeholder ?? "") : props.display}
          </span>
        </Button>
      }
    >
      <Input
        ref={(element: HTMLInputElement) => {
          input = element;
          queueMicrotask(() => {
            element.focus();
            element.select();
          });
        }}
        class="planner-cell-input"
        size="sm"
        aria-label={props.label}
        invalid={invalid()}
        defaultValue={props.edit}
        onClick={(event: MouseEvent) => event.stopPropagation()}
        onPointerDown={(event: PointerEvent) => event.stopPropagation()}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setInvalid(false);
            setEditing(false);
          }
        }}
        onBlur={() => {
          if (editing()) commit();
        }}
      />
    </Show>
  );
}

function ChoiceCell<T extends string | number>(props: {
  label: string;
  display: string;
  hot: boolean;
  choices: readonly { value: T; label: string }[];
  current: T;
  onPick: (value: T) => void;
}) {
  return (
    <Show
      when={props.hot}
      fallback={
        <span class="planner-cell-static">
          <span class="planner-cell-text">{props.display}</span>
        </span>
      }
    >
      <DropdownMenu.Root placement="bottom-start" gutter={2}>
        <DropdownMenu.Trigger
          class={[buttonVariants({ variant: "ghost", size: "xs" }), "planner-cell-button"]}
          aria-label={props.label}
          onClick={(event: MouseEvent) => event.stopPropagation()}
          onPointerDown={(event: PointerEvent) => event.stopPropagation()}
        >
          <span class="planner-cell-text">{props.display}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="planner-menu" aria-label={props.label}>
            <DropdownMenu.RadioGroup
              value={String(props.current)}
              onChange={(value: string) => {
                const choice = props.choices.find((entry) => String(entry.value) === value);
                if (choice) props.onPick(choice.value);
              }}
            >
              <For each={props.choices}>
                {(choice) => (
                  <DropdownMenu.RadioItem value={String(choice.value)}>{choice.label}</DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </Show>
  );
}

function TableTaskRow(props: {
  row: Extract<PlannerTaskRow, { kind: "task" }>;
  today: string;
  agents: readonly PlannerTaskAgent[];
  selected: boolean;
  drag: PlannerDragState | null;
  actions: TaskTableActions;
}) {
  const { t, format } = useText();
  const [hot, setHot] = createSignal(false);
  let row: HTMLDivElement | undefined;
  const task = () => props.row.task;
  const dueText = () => {
    const due = task().due;
    if (!due) return "";
    if (due.period === "someday") return "someday";
    return due.date ? `${due.date}${due.time ? ` ${due.time}` : ""}` : "";
  };
  const dropInto = () => props.drag?.over?.kind === "task" && props.drag.over.id === task().id;
  const bot = () => plannerTaskBot(task());
  return (
    <div
      ref={row}
      class="planner-table-row"
      aria-current={props.selected ? "true" : undefined}
      data-done={plannerTaskDone(task()) ? "" : undefined}
      data-drop-task={task().id}
      data-row-group={props.row.groupKey}
      data-task-id={task().id}
      data-dragging={props.drag?.taskId === task().id ? "" : undefined}
      data-drop-into={dropInto() ? "" : undefined}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      onFocusIn={() => setHot(true)}
    >
      <RowOpenButton title={task().title} onOpen={() => props.actions.onSelect(task().id)} />
      <span class="planner-table-cell planner-table-handle">
        <span
          class="planner-grip"
          title={t("app.planner.tasks.dragHandle")}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (row) props.actions.onDragStart(event, task(), props.row.groupKey, row);
          }}
        >
          <GripVertical aria-hidden="true" />
        </span>
      </span>
      <span class="planner-table-cell planner-table-title" style={{ "--planner-depth": props.row.depth }}>
        <Show when={props.row.childCount > 0} fallback={<span class="planner-chevron-space" />}>
          <Button
            variant="ghost"
            size="icon-xs"
            class="planner-subtask-toggle"
            aria-expanded={props.row.expanded ? "true" : "false"}
            aria-label={t("app.planner.tasks.subtasks", { count: props.row.childCount })}
            onClick={(event) => {
              event.stopPropagation();
              props.actions.onToggleExpanded(task().id);
            }}
          >
            <Show when={props.row.expanded} fallback={<ChevronRight aria-hidden="true" />}>
              <ChevronDown aria-hidden="true" />
            </Show>
          </Button>
        </Show>
        <TaskCheck task={task()} onToggle={(done) => props.actions.onToggleDone(task(), done)} />
        <InlineCell
          class="planner-title-cell"
          label={t("app.planner.tasks.column.title")}
          display={task().title}
          edit={task().title}
          onCommit={(value) => {
            const title = value.trim();
            if (title === "") return false;
            props.actions.onRename(task(), title);
            return true;
          }}
        />
        <Show when={props.row.subtasks}>
          {(count) => <span class="planner-meta-chip">{`${count().done}/${count().total}`}</span>}
        </Show>
      </span>
      <span class="planner-table-cell">
        <InlineCell
          label={t("app.planner.tasks.column.date")}
          display={plannerDueLabel(task(), props.today, t, format.date) ?? ""}
          edit={dueText()}
          placeholder={t("app.planner.tasks.noDate")}
          onCommit={(value) => props.actions.onSetDue(task(), value)}
        />
      </span>
      <span class="planner-table-cell">
        <ChoiceCell
          label={t("app.planner.tasks.column.priority")}
          display={task().priority === 0 ? "" : t(PRIORITY_LABEL[task().priority])}
          hot={hot()}
          current={task().priority}
          choices={PRIORITIES.map((value) => ({ value, label: t(PRIORITY_LABEL[value]) }))}
          onPick={(value) => props.actions.onSetPriority(task(), value)}
        />
      </span>
      <span class="planner-table-cell">
        <ChoiceCell
          label={t("app.planner.tasks.column.status")}
          display={t(STATUS_LABEL[task().status])}
          hot={hot()}
          current={task().status}
          choices={STATUSES.map((value) => ({ value, label: t(STATUS_LABEL[value]) }))}
          onPick={(value) => props.actions.onSetStatus(task(), value)}
        />
      </span>
      <span class="planner-table-cell planner-table-bot">
        <TaskBotAvatar task={task()} agents={props.agents} />
        <ChoiceCell
          label={t("app.planner.tasks.column.bot")}
          display={plannerAgentName(props.agents, bot()) ?? t("app.planner.tasks.owner.you")}
          hot={hot()}
          current={bot() ?? ""}
          choices={[
            { value: "", label: t("app.planner.tasks.owner.you") },
            ...props.agents.map((agent) => ({ value: agent.id, label: agent.name })),
          ]}
          onPick={(value) => props.actions.onSetBot(task(), value === "" ? null : value)}
        />
      </span>
      <span class="planner-table-cell">
        <InlineCell
          label={t("app.planner.tasks.column.tags")}
          display={task()
            .tags.map((tag) => `#${tag}`)
            .join(" ")}
          edit={task().tags.join(", ")}
          onCommit={(value) => {
            props.actions.onSetTags(task(), value);
            return true;
          }}
        />
      </span>
    </div>
  );
}

function EntryRow(props: { groupKey: string; actions: TaskTableActions; onClose: () => void }) {
  const { t } = useText();
  let title: HTMLInputElement | undefined;
  let date: HTMLInputElement | undefined;
  let busy = false;
  const reset = () => {
    if (title) title.value = "";
    if (date) date.value = props.actions.groupDateText(props.groupKey);
    title?.focus();
  };
  const submit = async () => {
    if (busy || !title) return;
    const text = title.value.trim();
    if (text === "") return;
    busy = true;
    const created = await props.actions.onCreateInGroup(props.groupKey, text, date?.value ?? "");
    busy = false;
    if (created) reset();
    else date?.focus();
  };
  const keys = (field: "title" | "date") => (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    } else if (event.key === "Tab") {
      event.preventDefault();
      (field === "title" ? date : title)?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  };
  onSettled(() => title?.focus());
  return (
    <div class="planner-table-row planner-entry-row" data-row-group={props.groupKey}>
      <span class="planner-table-cell planner-table-handle" />
      <span class="planner-table-cell planner-table-title">
        <span class="planner-chevron-space" />
        <Input
          ref={(element: HTMLInputElement) => {
            title = element;
          }}
          class="planner-cell-input"
          size="sm"
          aria-label={t("app.planner.tasks.newTaskTitle")}
          placeholder={t("app.planner.tasks.newTaskTitle")}
          onKeyDown={keys("title")}
          onBlur={(event: FocusEvent) => {
            const next = event.relatedTarget;
            if (
              next !== date &&
              title?.value.trim() === "" &&
              !(next instanceof Node && title.closest(".planner-entry-row")?.contains(next))
            )
              props.onClose();
          }}
        />
      </span>
      <span class="planner-table-cell">
        <Input
          ref={(element: HTMLInputElement) => {
            date = element;
          }}
          class="planner-cell-input"
          size="sm"
          aria-label={t("app.planner.tasks.column.date")}
          placeholder={t("app.planner.tasks.datePlaceholder")}
          defaultValue={props.actions.groupDateText(props.groupKey)}
          onKeyDown={keys("date")}
        />
      </span>
      <span class="planner-table-cell planner-entry-hint">{t("app.planner.tasks.entryHint")}</span>
    </div>
  );
}

export function TasksTable(props: {
  rows: readonly PlannerTaskRow[];
  today: string;
  agents: readonly PlannerTaskAgent[];
  selectedId: string | null;
  drag: PlannerDragState | null;
  actions: TaskTableActions;
}) {
  const { t } = useText();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const [entry, setEntry] = createSignal<string | null>(null);
  let container: HTMLDivElement | undefined;
  const toggle = (key: string) => {
    const before = captureRows(container);
    props.actions.onToggleGroup(key);
    requestAnimationFrame(() => playCollapse(container, before, key));
  };
  const dropOver = (key: string) => props.drag?.over?.kind === "group" && props.drag.over.key === key;
  return (
    <div class="planner-scroll planner-table" ref={setScroller}>
      <div class="planner-table-row planner-table-header">
        <span class="planner-table-cell planner-table-handle" />
        <span class="planner-table-cell">{t("app.planner.tasks.column.title")}</span>
        <span class="planner-table-cell">{t("app.planner.tasks.column.date")}</span>
        <span class="planner-table-cell">{t("app.planner.tasks.column.priority")}</span>
        <span class="planner-table-cell">{t("app.planner.tasks.column.status")}</span>
        <span class="planner-table-cell">{t("app.planner.tasks.column.bot")}</span>
        <span class="planner-table-cell">{t("app.planner.tasks.column.tags")}</span>
      </div>
      <PlannerVirtualRows
        class="planner-rows"
        ref={(element) => {
          container = element;
        }}
        rows={props.rows}
        size={(row) => (row.kind === "group" ? GROUP_ROW_SIZE : TABLE_ROW_SIZE)}
        scrollElement={scroller}
        renderRow={(row, virtual) => (
          <div
            class="planner-virtual-row"
            data-index={virtual["data-index"]}
            style={virtual.style}
            ref={virtual.ref}
            data-row-key={row().key}
            data-row-group={row().kind === "group" ? "" : rowGroupKey(row())}
          >
            <Switch>
              <Match when={groupRowOf(row())}>
                {(current) => (
                  <div
                    class="planner-group-row"
                    data-drop-group={current().group.droppable ? current().group.key : undefined}
                  >
                    <GroupHeader
                      group={current().group}
                      collapsed={current().collapsed}
                      today={props.today}
                      agents={props.agents}
                      dropOver={dropOver(current().group.key)}
                      onToggle={() => toggle(current().group.key)}
                    />
                  </div>
                )}
              </Match>
              <Match when={taskRowOf(row())}>
                {(current) => (
                  <TableTaskRow
                    row={current()}
                    today={props.today}
                    agents={props.agents}
                    selected={props.selectedId === current().task.id}
                    drag={props.drag}
                    actions={props.actions}
                  />
                )}
              </Match>
              <Match when={addRowOf(row())}>
                {(current) => (
                  <Show
                    when={entry() === current().groupKey}
                    fallback={
                      <div class="planner-table-row planner-add-row">
                        <span class="planner-table-cell planner-table-handle" />
                        <span class="planner-table-cell planner-table-title">
                          <Button
                            variant="ghost"
                            size="xs"
                            class="planner-add-button"
                            onClick={() => setEntry(current().groupKey)}
                          >
                            <Plus aria-hidden="true" />
                            {t("app.planner.tasks.addTask")}
                          </Button>
                        </span>
                      </div>
                    }
                  >
                    <EntryRow groupKey={current().groupKey} actions={props.actions} onClose={() => setEntry(null)} />
                  </Show>
                )}
              </Match>
            </Switch>
          </div>
        )}
      />
    </div>
  );
}

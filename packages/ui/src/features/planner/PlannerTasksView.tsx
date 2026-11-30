import type { PlannerOp, PlannerRepeatRule, PlannerTask, PlannerTaskInput } from "@openbot/contracts/planner";
import { habitRepeatPatch } from "@openbot/contracts/planner-habits";
import {
  plannerDropOp,
  plannerGroupCreateDefaults,
  plannerGroupKeyFromWords,
  plannerParseDateWord,
  plannerSubtaskOp,
  plannerTaskGroups,
  plannerTaskIndex,
} from "@openbot/contracts/planner-task-groups";
import { Button, Input, LoaderCircle, Plus } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, Match, Show, Switch } from "solid-js";
import { FilterBarReveal } from "../../planner-motion/FilterBarReveal";
import { SidePane } from "../../planner-motion/SidePane";
import { useText } from "../../text";
import type { NotesHost } from "../notes/notes-host";
import { PageHeader, type PageHeaderFrame } from "../window/PageHeader";
import { createPlannerTaskDrag, type PlannerDropTarget } from "./planner-task-drag";
import {
  type PlannerTaskAgent,
  type PlannerTaskRun,
  type PlannerTasksViewState,
  plannerDueOp,
  plannerGroupDateText,
  plannerManualOrder,
  plannerStatusOp,
  plannerTagsFrom,
  plannerTaskRows,
} from "./planner-tasks-model";
import { RepeatEditor } from "./RepeatEditor";
import { TaskDetailPane } from "./TaskDetailPane";
import { TaskList, type TaskRowActions } from "./TaskList";
import { TasksBoard } from "./TasksBoard";
import { TasksFilterBar, TasksFunnel } from "./TasksFunnel";
import { TasksTable, type TaskTableActions } from "./TasksTable";

interface PlannerTasksViewProps {
  tasks: readonly PlannerTask[];
  loaded: boolean;
  today: string;
  agents: readonly PlannerTaskAgent[];
  view: PlannerTasksViewState;
  onView: (view: PlannerTasksViewState) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  runs: readonly PlannerTaskRun[];
  onApply: (op: PlannerOp) => void;
  onCreate: (item: PlannerTaskInput) => Promise<string | null>;
  onOpenRun: (run: PlannerTaskRun) => void;
  onTaskCompleted?: (() => void) | undefined;
  notesHost?: NotesHost | undefined;
  frame?: PageHeaderFrame | undefined;
  onBack?: (() => void) | undefined;
  /** Fork (WP-UNDO): extra header buttons, such as History. */
  headerActions?: JSX.Element | undefined;
  /** Fork (WP-VIEWS): the saved-view tabs under the title. */
  tabs?: JSX.Element | undefined;
  /** Fork (WP-VIEWS): a saved view's filter (the view runner's); the page's own filter is then "all". */
  match?: ((task: PlannerTask) => boolean) | undefined;
  /** Fork (WP-VIEWS): a saved view's settings menu and pills instead of the page's funnel. */
  funnel?: JSX.Element | undefined;
  filterBar?: JSX.Element | undefined;
}

export function PlannerTasksView(props: PlannerTasksViewProps) {
  const { t } = useText();
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [subtaskFocus, setSubtaskFocus] = createSignal(0);
  const [repeatFor, setRepeatFor] = createSignal<{ id: string; rect: DOMRect } | null>(null);
  const index = createMemo(() => plannerTaskIndex(props.tasks));
  const bots = createMemo(() => props.agents.map((agent) => agent.id));
  const shownTasks = createMemo(() => {
    const match = props.match;
    return match ? props.tasks.filter(match) : props.tasks;
  });
  const groups = createMemo(() =>
    plannerTaskGroups(
      shownTasks(),
      props.view.filter,
      {
        groupBy: props.view.groupBy,
        sort: props.view.sort,
        sortDesc: props.view.sortDesc,
        today: props.today,
        bots: bots(),
        fixedColumns: props.view.layout === "board",
      },
      index(),
    ),
  );
  const collapsed = createMemo(() => new Set(props.view.collapsed));
  const rows = createMemo(() =>
    props.view.layout === "board"
      ? []
      : plannerTaskRows(groups(), index(), {
          collapsed: collapsed(),
          expanded: expanded(),
          table: props.view.layout === "table",
          headers: props.view.groupBy !== "none",
        }),
  );
  const tags = createMemo(() => {
    const all = new Set<string>();
    for (const task of props.tasks) for (const tag of task.tags) all.add(tag);
    return [...all].sort((left, right) => left.localeCompare(right));
  });
  const selected = createMemo(() => (props.selectedId ? (index().byId.get(props.selectedId) ?? null) : null));
  const total = createMemo(() => groups().reduce((sum, group) => sum + group.tasks.length, 0));

  const dropOp = (task: PlannerTask, fromGroup: string, target: PlannerDropTarget): PlannerOp | null => {
    if (target.kind === "task") return plannerSubtaskOp([task], target.id);
    const group = groups().find((entry) => entry.key === target.key);
    const ordered = props.view.sort === "manual" && target.index !== null && group;
    const order = ordered
      ? plannerManualOrder(
          group.tasks.filter((entry) => entry.id !== task.id),
          target.index ?? 0,
        )
      : undefined;
    const move = plannerDropOp([task], target.key, {
      today: props.today,
      sourceKey: fromGroup,
      ...(order === undefined ? {} : { order }),
    });
    const detach = task.parentId ? plannerSubtaskOp([task], null) : null;
    if (move && detach) return { kind: "batch", ops: [detach, move] };
    return move ?? detach;
  };
  const drag = createPlannerTaskDrag((taskId, fromGroup, target) => {
    const task = index().byId.get(taskId);
    if (!task) return;
    const op = dropOp(task, fromGroup, target);
    if (op) props.onApply(op);
  });

  const rowActions: TaskRowActions = {
    onSelect: (id) => props.onSelect(id),
    onToggleDone: (task, done) => {
      if (done) props.onTaskCompleted?.();
      props.onApply({ kind: "complete", id: task.id, done });
    },
    onToggleGroup: (key) =>
      props.onView({
        ...props.view,
        collapsed: props.view.collapsed.includes(key)
          ? props.view.collapsed.filter((entry) => entry !== key)
          : [...props.view.collapsed, key],
      }),
    onDragStart: (event, task, groupKey, element) =>
      drag.begin({
        taskId: task.id,
        fromGroup: groupKey,
        element,
        event,
        allowTaskTargets: props.view.layout === "table",
      }),
    onQuickMove: (task, word) => {
      const key = plannerGroupKeyFromWords(word, props.today);
      const op = key ? plannerDropOp([task], key, { today: props.today }) : null;
      if (op) props.onApply(op);
    },
    onTrash: (task) => {
      if (props.selectedId === task.id) props.onSelect(null);
      props.onApply({ kind: "trash", entity: "task", ids: [task.id] });
    },
    onAddSubtask: (task) => {
      props.onSelect(task.id);
      setSubtaskFocus((value) => value + 1);
    },
    // Fork (WP-HABITS): turn a task into a habit (the repeat editor) and back.
    // The editor opens once the ⋯ menu has closed and given the focus back, or that focus move would close it.
    onRepeat: (task, anchor) => {
      const rect = anchor.getBoundingClientRect();
      requestAnimationFrame(() => requestAnimationFrame(() => setRepeatFor({ id: task.id, rect })));
    },
    onStopHabit: (task) =>
      props.onApply({ kind: "update", entity: "task", id: task.id, patch: habitRepeatPatch(task, null, props.today) }),
  };
  const saveRepeat = (id: string, rule: PlannerRepeatRule | null) => {
    setRepeatFor(null);
    const task = index().byId.get(id);
    if (task) props.onApply({ kind: "update", entity: "task", id, patch: habitRepeatPatch(task, rule, props.today) });
  };

  const createIn = async (groupKey: string, title: string, dateText: string) => {
    const defaults = plannerGroupCreateDefaults(groupKey, props.today);
    const text = dateText.trim();
    if (text !== plannerGroupDateText(groupKey, props.today)) {
      const due = plannerParseDateWord(text, props.today);
      if (due === undefined) return false;
      if (due === null) {
        Reflect.deleteProperty(defaults, "due");
        if (defaults.status === "todo") defaults.status = "inbox";
      } else {
        defaults.due = due;
        if (defaults.status === undefined || defaults.status === "inbox") defaults.status = "todo";
      }
    }
    return (await props.onCreate({ ...defaults, title })) !== null;
  };

  const tableActions: TaskTableActions = {
    ...rowActions,
    onToggleExpanded: (id) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    onRename: (task, title) => props.onApply({ kind: "update", entity: "task", id: task.id, patch: { title } }),
    onSetDue: (task, text) => {
      const due = plannerParseDateWord(text, props.today);
      if (due === undefined) return false;
      props.onApply(plannerDueOp(task, due));
      return true;
    },
    onSetPriority: (task, priority) =>
      props.onApply({ kind: "update", entity: "task", id: task.id, patch: { priority } }),
    onSetStatus: (task, status) => props.onApply(plannerStatusOp(task, status, props.today)),
    onSetBot: (task, agentId) =>
      props.onApply({
        kind: "update",
        entity: "task",
        id: task.id,
        patch: { assignees: agentId ? [agentId, ...task.assignees.filter((id) => id !== agentId)] : [] },
      }),
    onSetTags: (task, text) =>
      props.onApply({ kind: "update", entity: "task", id: task.id, patch: { tags: plannerTagsFrom(text) } }),
    onCreateInGroup: createIn,
    groupDateText: (groupKey) => plannerGroupDateText(groupKey, props.today),
  };

  let capture: HTMLInputElement | undefined;
  const captureTask = async () => {
    const title = capture?.value.trim() ?? "";
    if (title === "" || !capture) return;
    const id = await props.onCreate({ title });
    if (id !== null && capture) capture.value = "";
  };

  return (
    <div class="planner-tasks-page">
      <PageHeader
        title={t("app.planner.tasks.title")}
        frame={props.frame}
        onBack={props.onBack}
        class="planner-tasks-header"
      >
        <span class="planner-total">{t("app.planner.tasks.count", { count: total() })}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("app.planner.tasks.newTask")}
          onClick={() => capture?.focus()}
        >
          <Plus aria-hidden="true" />
        </Button>
        {props.funnel ?? <TasksFunnel view={props.view} agents={props.agents} tags={tags()} onView={props.onView} />}
        {props.headerActions}
      </PageHeader>
      {props.tabs}
      <div class="planner-tasks" data-layout={props.view.layout}>
        <FilterBarReveal
          class="planner-tasks-main"
          open={props.view.pills}
          bar={
            props.filterBar ?? (
              <TasksFilterBar view={props.view} agents={props.agents} tags={tags()} onView={props.onView} />
            )
          }
        >
          <div class="planner-capture">
            <Plus aria-hidden="true" />
            <Input
              ref={(element: HTMLInputElement) => {
                capture = element;
              }}
              class="planner-capture-input"
              size="sm"
              aria-label={t("app.planner.tasks.newTask")}
              placeholder={t("app.planner.tasks.capturePlaceholder")}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void captureTask();
                }
              }}
            />
          </div>
          <Show
            when={props.loaded}
            fallback={
              <div class="planner-loading" role="status">
                <LoaderCircle class="composer-spinner" aria-hidden="true" />
                {t("app.planner.tasks.loading")}
              </div>
            }
          >
            <Show
              when={props.tasks.length > 0}
              fallback={
                <div class="planner-empty" role="status">
                  <h3 class="planner-empty-title">{t("app.planner.tasks.emptyTitle")}</h3>
                  <p class="planner-empty-body">{t("app.planner.tasks.emptyBody")}</p>
                </div>
              }
            >
              <Switch>
                <Match when={props.view.layout === "board"}>
                  <TasksBoard
                    groups={groups()}
                    index={index()}
                    today={props.today}
                    agents={props.agents}
                    ordered={props.view.sort === "manual"}
                    selectedId={props.selectedId}
                    drag={drag.drag()}
                    actions={rowActions}
                  />
                </Match>
                <Match when={props.view.layout === "table"}>
                  <TasksTable
                    rows={rows()}
                    today={props.today}
                    agents={props.agents}
                    selectedId={props.selectedId}
                    drag={drag.drag()}
                    actions={tableActions}
                  />
                </Match>
                <Match when={props.view.layout === "list"}>
                  <TaskList
                    rows={rows()}
                    today={props.today}
                    agents={props.agents}
                    selectedId={props.selectedId}
                    drag={drag.drag()}
                    actions={rowActions}
                  />
                </Match>
              </Switch>
            </Show>
          </Show>
        </FilterBarReveal>
        <SidePane
          class="planner-pane-host"
          open={selected() !== null}
          itemKey={props.selectedId ?? ""}
          label={t("app.planner.tasks.detail")}
        >
          {(key) => (
            <Show when={index().byId.get(key)}>
              {(task) => (
                <TaskDetailPane
                  task={task()}
                  index={index()}
                  today={props.today}
                  agents={props.agents}
                  runs={props.runs}
                  subtaskFocus={subtaskFocus()}
                  notesHost={props.notesHost}
                  actions={{
                    onClose: () => props.onSelect(null),
                    onApply: props.onApply,
                    onSelect: (id) => props.onSelect(id),
                    onToggleDone: rowActions.onToggleDone,
                    onCreateSubtask: async (parent, title) =>
                      (await props.onCreate({ title, parentId: parent.id })) !== null,
                    onOpenRun: props.onOpenRun,
                    onQuickMove: rowActions.onQuickMove,
                    onTrash: rowActions.onTrash,
                    onRepeat: rowActions.onRepeat,
                    onStopHabit: rowActions.onStopHabit,
                  }}
                />
              )}
            </Show>
          )}
        </SidePane>
      </div>
      <Show when={repeatFor()} keyed>
        {(current) => (
          <RepeatEditor
            open
            anchor={undefined}
            anchorRect={current.rect}
            rule={index().byId.get(current.id)?.repeat}
            onSave={(rule) => saveRepeat(current.id, rule)}
            onStop={() => saveRepeat(current.id, null)}
            onClose={() => setRepeatFor(null)}
          />
        )}
      </Show>
    </div>
  );
}

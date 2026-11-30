import type { PlannerOp, PlannerTask } from "@openbot/contracts/planner";
import { type PlannerTaskIndex, plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import { Button, IconButton, Input, Play, Textarea, X } from "@openbot/ui";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { TaskNote } from "../notes/LazyNotes";
import type { NotesHost } from "../notes/notes-host";
import { BadgeRow } from "./BadgeRow";
import { type PlannerTaskAgent, type PlannerTaskRun, plannerAgentName, RUN_STATE_LABEL } from "./planner-tasks-model";
import { TaskActionsMenu, type TaskHabitActions } from "./TaskActionsMenu";
import { TaskCheck } from "./TaskParts";

const NOTE_SAVE_MS = 800;

interface TaskDetailActions extends TaskHabitActions {
  onClose: () => void;
  onApply: (op: PlannerOp) => void;
  onSelect: (id: string) => void;
  onToggleDone: (task: PlannerTask, done: boolean) => void;
  onCreateSubtask: (parent: PlannerTask, title: string) => Promise<boolean>;
  onOpenRun: (run: PlannerTaskRun) => void;
  onQuickMove: (task: PlannerTask, word: string) => void;
  onTrash: (task: PlannerTask) => void;
}

function NoteArea(props: { task: PlannerTask; onSave: (text: string) => void }) {
  const { t } = useText();
  let area: HTMLTextAreaElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!area) return;
    if (area.value !== (props.task.notes ?? "")) props.onSave(area.value);
  };
  createEffect(
    () => props.task.notes ?? "",
    (notes) => {
      if (area && document.activeElement !== area && timer === undefined && area.value !== notes) area.value = notes;
    },
  );
  onCleanup(save);
  return (
    <Textarea
      ref={(element: HTMLTextAreaElement) => {
        area = element;
      }}
      class="planner-note"
      aria-label={t("app.planner.tasks.note")}
      placeholder={t("app.planner.tasks.notePlaceholder")}
      defaultValue={untrack(() => props.task.notes ?? "")}
      onInput={() => {
        clearTimeout(timer);
        timer = setTimeout(save, NOTE_SAVE_MS);
      }}
      onBlur={save}
    />
  );
}

function RunRow(props: { run: PlannerTaskRun; agents: readonly PlannerTaskAgent[]; onOpen: () => void }) {
  const { t } = useText();
  const agent = () => props.agents.find((entry) => entry.id === props.run.agentId);
  return (
    <Button variant="ghost" class="planner-run" onClick={() => props.onOpen()}>
      <span class="planner-owner-avatar">
        <AgentAvatar agent={agent()?.avatar} seed={agent()?.avatar ? undefined : props.run.agentId} motion="idle" />
      </span>
      <span class="planner-run-body">
        <span class="planner-run-title">{props.run.title}</span>
        <span class="planner-run-agent">{plannerAgentName(props.agents, props.run.agentId)}</span>
      </span>
      <span class="planner-run-state" data-state={props.run.state}>
        {t(RUN_STATE_LABEL[props.run.state])}
      </span>
    </Button>
  );
}

export function TaskDetailPane(props: {
  task: PlannerTask;
  index: PlannerTaskIndex;
  today: string;
  agents: readonly PlannerTaskAgent[];
  runs: readonly PlannerTaskRun[];
  subtaskFocus: number;
  notesHost?: NotesHost | undefined;
  actions: TaskDetailActions;
}) {
  const { t } = useText();
  let subtaskInput: HTMLInputElement | undefined;
  const [titleInvalid, setTitleInvalid] = createSignal(false);
  const children = () => props.index.children.get(props.task.id) ?? [];
  const parentTitle = () => (props.task.parentId ? (props.index.byId.get(props.task.parentId)?.title ?? null) : null);
  const rename = (value: string) => {
    const title = value.trim();
    if (title === "") return setTitleInvalid(true);
    setTitleInvalid(false);
    if (title !== props.task.title)
      props.actions.onApply({ kind: "update", entity: "task", id: props.task.id, patch: { title } });
  };
  createEffect(
    () => props.subtaskFocus,
    (request) => {
      if (request > 0) queueMicrotask(() => subtaskInput?.focus());
    },
  );
  return (
    <div class="planner-pane">
      <div class="planner-pane-bar">
        <TaskActionsMenu task={props.task} actions={props.actions} />
        <IconButton
          variant="ghost"
          size="icon-sm"
          label={t("app.planner.tasks.closeDetail")}
          onClick={props.actions.onClose}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div class="planner-pane-content">
        <div class="planner-pane-head" data-done={plannerTaskDone(props.task) ? "" : undefined}>
          <TaskCheck task={props.task} onToggle={(done) => props.actions.onToggleDone(props.task, done)} />
          <Show when={`${props.task.id}\n${props.task.title}`} keyed>
            <Input
              class="planner-pane-title"
              aria-label={t("app.planner.tasks.column.title")}
              invalid={titleInvalid()}
              defaultValue={untrack(() => props.task.title)}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter" && event.currentTarget instanceof HTMLInputElement) {
                  event.preventDefault();
                  rename(event.currentTarget.value);
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event: FocusEvent) => {
                if (event.currentTarget instanceof HTMLInputElement) rename(event.currentTarget.value);
              }}
            />
          </Show>
        </div>
        <BadgeRow
          task={props.task}
          today={props.today}
          agents={props.agents}
          parentTitle={parentTitle()}
          onApply={props.actions.onApply}
          onSelect={props.actions.onSelect}
        />
        <Show
          when={props.notesHost}
          fallback={
            <Show when={props.task.id} keyed>
              <NoteArea
                task={props.task}
                onSave={(notes) =>
                  props.actions.onApply({
                    kind: "update",
                    entity: "task",
                    id: props.task.id,
                    patch: { notes: notes === "" ? null : notes },
                  })
                }
              />
            </Show>
          }
        >
          {(host) => (
            <Show when={props.task.id} keyed>
              <div class="planner-task-note">
                <TaskNote host={host()} task={props.task} onOpenTask={props.actions.onSelect} />
              </div>
            </Show>
          )}
        </Show>
        <section class="planner-pane-section" aria-label={t("app.planner.tasks.subtasksTitle")}>
          <h3 class="planner-pane-heading">{t("app.planner.tasks.subtasksTitle")}</h3>
          <For each={children()}>
            {(child) => (
              <div class="planner-subtask" data-done={plannerTaskDone(child) ? "" : undefined}>
                <TaskCheck task={child} onToggle={(done) => props.actions.onToggleDone(child, done)} />
                <Button
                  variant="ghost"
                  size="xs"
                  class="planner-subtask-title"
                  onClick={() => props.actions.onSelect(child.id)}
                >
                  {child.title}
                </Button>
              </div>
            )}
          </For>
          <Input
            ref={(element: HTMLInputElement) => {
              subtaskInput = element;
            }}
            class="planner-subtask-input"
            size="sm"
            aria-label={t("app.planner.tasks.addSubtask")}
            placeholder={t("app.planner.tasks.addSubtask")}
            onKeyDown={async (event: KeyboardEvent) => {
              const input = event.currentTarget;
              if (event.key !== "Enter" || !(input instanceof HTMLInputElement)) return;
              event.preventDefault();
              const title = input.value.trim();
              if (title === "") return;
              if (await props.actions.onCreateSubtask(props.task, title)) input.value = "";
            }}
          />
        </section>
        <section class="planner-pane-section" aria-label={t("app.planner.tasks.runs")}>
          <h3 class="planner-pane-heading">
            <Play aria-hidden="true" />
            {t("app.planner.tasks.runs")}
          </h3>
          <Show
            when={props.runs.length > 0}
            fallback={<p class="planner-pane-empty">{t("app.planner.tasks.noRuns")}</p>}
          >
            <For each={props.runs}>
              {(run) => <RunRow run={run} agents={props.agents} onOpen={() => props.actions.onOpenRun(run)} />}
            </For>
          </Show>
        </section>
      </div>
    </div>
  );
}

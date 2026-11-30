import type { AgentTask } from "@openbot/contracts/ipc";
import {
  PLANNER_LIMITS,
  type PlannerChangedEvent,
  type PlannerLink,
  type PlannerOp,
  type PlannerTask,
  type PlannerTaskInput,
  type TaskDraft,
} from "@openbot/contracts/planner";
import { plannerLocalDate } from "@openbot/contracts/planner-task-groups";
import { plainTaskTitle } from "@openbot/team-client/agent-tasks";
import { PlannerTasksView } from "@openbot/ui/features/planner/PlannerTasksView";
import {
  type PlannerTaskAgent,
  type PlannerTaskRun,
  type PlannerTaskRunState,
  type PlannerTasksViewState,
  plannerApplyLocal,
} from "@openbot/ui/features/planner/planner-tasks-model";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { actionToast } from "../../action-toast";
import { playTaskCompletionSound } from "../../completion-sound";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { desktopNotesHost } from "./notes-port";
import { desktopPlannerTasksHost, type PlannerTasksHost } from "./planner-tasks-port";
import { readPlannerTasksView, savePlannerTasksView } from "./planner-tasks-view-storage";

const REFRESH_LIMIT = 400;
const TODAY_CHECK_MS = 60_000;

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']") !== null)
  );
}

function runState(task: AgentTask | undefined): PlannerTaskRunState {
  if (!task) return "idle";
  if (task.state === "running" || task.state === "queued") return task.hold ? "waiting" : "running";
  if (task.outcome === "failed") return "failed";
  if (task.state === "closed" || task.outcome === "completed") return "done";
  return "idle";
}

type RunSource =
  | { source: "link"; link: Extract<PlannerLink, { kind: "run" | "chat" }> }
  | { source: "draft"; draft: TaskDraft };

function draftRunState(state: TaskDraft["state"]) {
  if (state === "queued" || state === "running") return "running";
  if (state === "ready") return "waiting";
  if (state === "failed") return "failed";
  return "done";
}

export function PlannerTasksPage(props: { host?: PlannerTasksHost; onBack?: () => void }) {
  const host = props.host ?? desktopPlannerTasksHost();
  const { agentList } = useAgents();
  const { selectAgent } = useNavigation();
  const frame = createPageHeaderFrame();
  const notesHost = desktopNotesHost({ agents: agentList, selectAgent: (id) => selectAgent(id) });
  const [tasks, setTasks] = createSignal<ReadonlyMap<string, PlannerTask>>(new Map());
  const [loaded, setLoaded] = createSignal(false);
  const [view, setView] = createSignal<PlannerTasksViewState>(readPlannerTasksView());
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [today, setToday] = createSignal(plannerLocalDate());
  const [agentTasks, setAgentTasks] = createSignal<ReadonlyMap<string, AgentTask[]>>(new Map());
  const undoStack: string[] = [];
  const redoStack: string[] = [];
  let pending = new Set<string>();
  let reloadAll = false;
  let flushQueued = false;
  let alive = true;

  const list = createMemo(() => [...tasks().values()]);
  const agents = createMemo((): PlannerTaskAgent[] =>
    agentList().map((agent) => ({
      id: agent.id,
      name: agent.name,
      avatar: agent,
    })),
  );

  const replaceAll = (next: readonly PlannerTask[]) => setTasks(new Map(next.map((task) => [task.id, task])));
  const reload = async () => {
    try {
      const next = await host.listAll();
      if (!alive) return;
      replaceAll(next);
      setLoaded(true);
    } catch (error) {
      const { t, errorMessage } = currentText();
      actionToast.error(errorMessage(error, t("app.planner.tasks.loadFailed")));
      setLoaded(true);
    }
  };
  const refresh = async (ids: readonly string[]) => {
    const fresh = await host.byIds(ids);
    if (!alive) return;
    setTasks((current) => {
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      for (const task of fresh) next.set(task.id, task);
      return next;
    });
  };
  const flushChanges = () => {
    flushQueued = false;
    const ids = [...pending];
    pending = new Set();
    const everything = reloadAll || ids.length > REFRESH_LIMIT;
    reloadAll = false;
    void (everything ? reload() : ids.length > 0 ? refresh(ids) : Promise.resolve()).catch(() => reload());
  };
  const queueChange = (event: PlannerChangedEvent) => {
    if (event.changeId === null) return;
    const taskRefs = event.refs.filter((ref) => ref.entity === "task");
    if (event.refs.length === 0 || event.refs.length >= PLANNER_LIMITS.eventIds) reloadAll = true;
    for (const ref of taskRefs) pending.add(ref.id);
    if (flushQueued) return;
    flushQueued = true;
    requestAnimationFrame(flushChanges);
  };

  const showError = (error: unknown) => {
    const { t, errorMessage } = currentText();
    actionToast.error(errorMessage(error, t("app.planner.tasks.changeFailed")));
  };

  const applyOp = (op: PlannerOp) => {
    const groupId = `tasks:${crypto.randomUUID()}`;
    const next = new Map(tasks());
    if (plannerApplyLocal(next, op)) setTasks(next);
    host
      .apply(op, groupId)
      .then((result) => {
        if (result.status !== "applied") return;
        undoStack.push(groupId);
        redoStack.length = 0;
      })
      .catch((error: unknown) => {
        showError(error);
        void reload();
      });
  };

  const create = async (item: PlannerTaskInput): Promise<string | null> => {
    const groupId = `tasks:${crypto.randomUUID()}`;
    try {
      const result = await host.apply({ kind: "create", entity: "task", item: { source: "ui", ...item } }, groupId);
      if (result.status !== "applied") return null;
      undoStack.push(groupId);
      redoStack.length = 0;
      const ref = result.refs.find((entry) => entry.entity === "task");
      if (ref) await refresh([ref.id]);
      return ref?.id ?? null;
    } catch (error) {
      showError(error);
      return null;
    }
  };

  const undo = async (redo: boolean) => {
    const from = redo ? redoStack : undoStack;
    const groupId = from.pop();
    try {
      const result = await host.undo(groupId === undefined ? {} : { groupId: redo ? `undo:${groupId}` : groupId });
      if (result.status !== "applied") return;
      const target = redo ? undoStack : redoStack;
      target.push(redo ? result.change.groupId : (groupId ?? result.change.groupId.replace(/^undo:/u, "")));
    } catch (error) {
      if (groupId !== undefined) from.push(groupId);
      showError(error);
    }
  };

  onSettled(() => {
    void reload();
    const unsubscribe = host.onChanged(queueChange);
    const timer = setInterval(() => setToday(plannerLocalDate()), TODAY_CHECK_MS);
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "z") return;
      if (event.defaultPrevented || isEditable(event.target)) return;
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      event.preventDefault();
      void undo(event.shiftKey);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      unsubscribe();
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  });

  createEffect(
    () => view(),
    (current) => savePlannerTasksView(current),
    { defer: true },
  );

  const selected = createMemo(() => {
    const id = selectedId();
    return id === null ? null : (tasks().get(id) ?? null);
  });
  const runSources = createMemo((): RunSource[] => {
    const task = selected();
    if (!task) return [];
    const links = task.links.flatMap((link): RunSource[] =>
      link.kind === "run" || link.kind === "chat" ? [{ source: "link", link }] : [],
    );
    const drafts = task.drafts.flatMap((draft): RunSource[] => (draft.threadId ? [{ source: "draft", draft }] : []));
    return [...links, ...drafts];
  });
  createEffect(
    () => [...new Set(runSources().map((entry) => (entry.source === "link" ? entry.link : entry.draft).agentId))],
    (agentIds) => {
      for (const agentId of agentIds)
        void host
          .agentTasks(agentId)
          .then((list) => setAgentTasks((current) => new Map(current).set(agentId, list)))
          .catch(() => undefined);
    },
  );
  const runs = createMemo((): PlannerTaskRun[] => {
    const { t } = currentText();
    const name = (agentId: string) => agentList().find((agent) => agent.id === agentId)?.name ?? agentId;
    const find = (agentId: string, threadId: string | undefined, agentTaskId?: string) =>
      (agentTasks().get(agentId) ?? []).find(
        (entry) => (threadId !== undefined && entry.threadId === threadId) || entry.id === agentTaskId,
      );
    return runSources().map((entry, index): PlannerTaskRun => {
      if (entry.source === "draft") {
        const { draft } = entry;
        const agentTask = find(draft.agentId, draft.threadId);
        return {
          key: `draft:${draft.id}`,
          kind: "draft",
          agentId: draft.agentId,
          threadId: draft.threadId ?? null,
          title: agentTask
            ? plainTaskTitle(agentTask.title)
            : (draft.summary ??
              t(draft.kind === "analysis" ? "app.planner.tasks.run.analysis" : "app.planner.tasks.run.draft", {
                name: name(draft.agentId),
              })),
          state: draftRunState(draft.state),
        };
      }
      const { link } = entry;
      const agentTask = find(link.agentId, link.threadId, link.kind === "run" ? link.agentTaskId : undefined);
      return {
        key: `${link.kind}:${index}:${link.threadId ?? ""}`,
        kind: link.kind,
        agentId: link.agentId,
        threadId: link.threadId ?? null,
        title: agentTask
          ? plainTaskTitle(agentTask.title)
          : t("app.planner.tasks.run.chat", { name: name(link.agentId) }),
        state: runState(agentTask),
      };
    });
  });
  const openRun = (run: PlannerTaskRun) => {
    const agentTask = (agentTasks().get(run.agentId) ?? []).find((entry) => entry.threadId === run.threadId);
    selectAgent(run.agentId, agentTask?.id);
  };

  return (
    <PlannerTasksView
      tasks={list()}
      loaded={loaded()}
      today={today()}
      agents={agents()}
      view={view()}
      onView={setView}
      selectedId={selected() ? selectedId() : null}
      onSelect={setSelectedId}
      runs={runs()}
      onApply={applyOp}
      onCreate={create}
      onOpenRun={openRun}
      onTaskCompleted={() => playTaskCompletionSound()}
      notesHost={notesHost}
      frame={frame()}
      onBack={props.onBack}
    />
  );
}

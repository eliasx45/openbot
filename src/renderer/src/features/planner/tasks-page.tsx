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
import { DEFAULT_PLANNER_TASK_FILTER, plannerLocalDate } from "@openbot/contracts/planner-task-groups";
import {
  type PlannerViewSpec,
  type PlannerViewTemplate,
  plannerViewMatchers,
  plannerViewQueryFromTaskFilter,
  plannerViewSort,
  plannerViewSpec,
  plannerViewSpecEqual,
  plannerViewTaskGroupBy,
} from "@openbot/contracts/planner-views";
import { plainTaskTitle } from "@openbot/team-client/agent-tasks";
import { Button, ChevronDown } from "@openbot/ui";
import { PlannerTasksView } from "@openbot/ui/features/planner/PlannerTasksView";
import {
  type PlannerTaskAgent,
  type PlannerTaskRun,
  type PlannerTaskRunState,
  type PlannerTasksViewState,
  plannerApplyLocal,
} from "@openbot/ui/features/planner/planner-tasks-model";
import { ViewFilterBar, ViewFunnel } from "@openbot/ui/features/planner/ViewFunnel";
import { ViewTabs } from "@openbot/ui/features/planner/ViewTabs";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { playTaskCompletionSound } from "../../completion-sound";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { UndoHistoryButton } from "../undo/UndoHistoryButton";
import { plannerOpenRequest } from "../undo/undo-open";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { desktopNotesHost } from "./notes-port";
import { desktopPlannerTasksHost, type PlannerTasksHost } from "./planner-tasks-port";
import { readPlannerTasksView, savePlannerTasksView } from "./planner-tasks-view-storage";
import {
  createPlannerView,
  deletePlannerView,
  duplicatePlannerView,
  plannerNewViewSpec,
  plannerPageViews,
  plannerSavedViews,
  plannerTabRequest,
  plannerTaskRequest,
  savePlannerView,
  takePlannerTabRequest,
  takePlannerTaskRequest,
  updatePlannerView,
} from "./planner-views-port";

const TAB_KEY = "openbot:fork-planner-tasks-tab";
const TASK_LAYOUTS = ["list", "board", "table"] as const;
const TASK_GROUP_BYS = ["none", "date", "status", "priority", "tag", "owner", "draft"] as const;

function readTab(): string | null {
  try {
    return window.localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}

function writeTab(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(TAB_KEY);
    else window.localStorage.setItem(TAB_KEY, id);
  } catch {}
}

const REFRESH_LIMIT = 400;
const TODAY_CHECK_MS = 60_000;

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
    // Fork (WP-UNDO): each write is one change group; the app-wide ⌘Z (features/undo) undoes it.
    host.apply(op, groupId).catch((error: unknown) => {
      showError(error);
      void reload();
    });
  };

  const create = async (item: PlannerTaskInput): Promise<string | null> => {
    const groupId = `tasks:${crypto.randomUUID()}`;
    try {
      const result = await host.apply({ kind: "create", entity: "task", item: { source: "ui", ...item } }, groupId);
      if (result.status !== "applied") return null;
      const ref = result.refs.find((entry) => entry.entity === "task");
      if (ref) await refresh([ref.id]);
      return ref?.id ?? null;
    } catch (error) {
      showError(error);
      return null;
    }
  };

  onSettled(() => {
    void reload();
    const unsubscribe = host.onChanged(queueChange);
    const timer = setInterval(() => setToday(plannerLocalDate()), TODAY_CHECK_MS);
    return () => {
      alive = false;
      unsubscribe();
      clearInterval(timer);
    };
  });

  createEffect(
    () => view(),
    (current) => savePlannerTasksView(current),
    { defer: true },
  );
  // Fork (WP-UNDO): "Open" on an undo toast or History row selects the task.
  createEffect(
    () => plannerOpenRequest(),
    (request) => {
      if (request?.ref.entity === "task") setSelectedId(request.ref.id);
    },
  );

  // Fork (docs/fork/FEATURES.md, WP-VIEWS): saved-view tabs. The first tab is the page's own view (stored on
  // this computer); a saved tab runs the view runner's filter on the same tasks, so `plan_run_view` agrees.
  const savedViews = plannerSavedViews();
  const tabs = createMemo(() => {
    savedViews.views();
    return plannerPageViews("planner-tasks");
  });
  const [tabId, setTabIdSignal] = createSignal<string | null>(readTab());
  const [drafts, setDrafts] = createSignal<ReadonlyMap<string, PlannerViewSpec>>(new Map());
  const [tabCollapsed, setTabCollapsed] = createSignal<string[]>(["done", "status:done"]);
  const [tabPills, setTabPills] = createSignal(false);
  const setTabId = (id: string | null) => {
    setTabIdSignal(id);
    writeTab(id);
  };
  createEffect(plannerTabRequest, () => {
    const id = takePlannerTabRequest("planner-tasks");
    if (id) setTabId(id);
  });
  const activeView = createMemo(() => {
    const id = tabId();
    return id === null ? null : (tabs().find((view) => view.id === id) ?? null);
  });
  const tabSpec = createMemo((): PlannerViewSpec | null => {
    const view = activeView();
    return view ? (drafts().get(view.id) ?? view) : null;
  });
  const tabDirty = () => {
    const view = activeView();
    const draft = view ? drafts().get(view.id) : undefined;
    return view !== null && draft !== undefined && !plannerViewSpecEqual(draft, view);
  };
  const setDraft = (spec: PlannerViewSpec) => {
    const view = untrack(activeView);
    if (!view) return;
    setDrafts((current) => new Map(current).set(view.id, plannerViewSpec(spec)));
  };
  const dropDraft = (id: string) =>
    setDrafts((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  const tabMatch = createMemo(() => {
    const spec = tabSpec();
    return spec ? plannerViewMatchers(spec.query, { today: today() }).task : undefined;
  });
  const shownView = createMemo((): PlannerTasksViewState => {
    const spec = tabSpec();
    if (!spec) return view();
    const layout = TASK_LAYOUTS.find((entry) => entry === spec.layout) ?? "list";
    return {
      layout,
      groupBy: plannerViewTaskGroupBy(spec),
      sort: plannerViewSort(spec),
      sortDesc: spec.sortDesc === true,
      filter: DEFAULT_PLANNER_TASK_FILTER,
      collapsed: tabCollapsed(),
      pills: tabPills(),
    };
  });
  const onShownView = (next: PlannerTasksViewState) => {
    const spec = untrack(tabSpec);
    if (!spec) {
      setView(next);
      return;
    }
    setTabCollapsed(next.collapsed);
    setTabPills(next.pills);
    if (
      next.layout !== spec.layout ||
      next.groupBy !== plannerViewTaskGroupBy(spec) ||
      next.sort !== plannerViewSort(spec)
    )
      setDraft({ ...spec, layout: next.layout, group: next.groupBy, sort: next.sort });
  };
  const taskTags = createMemo(() => {
    const all = new Set<string>();
    for (const task of list()) for (const tag of task.tags) all.add(tag);
    return [...all].sort((left, right) => left.localeCompare(right));
  });
  const addTab = async (from: "blank" | "current" | PlannerViewTemplate) => {
    const { t } = currentText();
    let spec: PlannerViewSpec;
    if (from === "current") {
      const current = untrack(tabSpec);
      const state = untrack(view);
      spec = current
        ? { ...current, name: t("app.planner.views.copyName", { name: current.name }) }
        : {
            name: t(`app.planner.tasks.layout.${state.layout}`),
            scope: "page",
            page: "planner-tasks",
            layout: state.layout,
            group: state.groupBy,
            sort: state.sort,
            query: plannerViewQueryFromTaskFilter(state.filter),
          };
    } else spec = plannerNewViewSpec(from, { page: "planner-tasks" });
    const id = await createPlannerView(spec);
    if (id) setTabId(id);
  };
  const funnelProps = () => {
    const spec = tabSpec();
    return spec
      ? {
          spec,
          onChange: setDraft,
          agents: agents(),
          tags: taskTags(),
          layouts: TASK_LAYOUTS,
          groupBys: TASK_GROUP_BYS,
        }
      : null;
  };

  // Fork (WP-VIEWS): a view elsewhere asked to open a task here.
  createEffect(plannerTaskRequest, (request) => {
    if (!request) return;
    const id = takePlannerTaskRequest();
    if (id) setSelectedId(id);
  });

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
      view={shownView()}
      onView={onShownView}
      match={tabMatch()}
      funnel={
        <Show when={funnelProps()}>
          {(props) => (
            <>
              <ViewFunnel {...props()} />
              <Button
                variant="ghost"
                size="icon-sm"
                class="planner-pills-toggle"
                aria-label={currentText().t("app.planner.tasks.filterBar")}
                aria-expanded={tabPills() ? "true" : "false"}
                onClick={() => setTabPills(!tabPills())}
              >
                <ChevronDown aria-hidden="true" />
              </Button>
            </>
          )}
        </Show>
      }
      filterBar={<Show when={funnelProps()}>{(props) => <ViewFilterBar {...props()} />}</Show>}
      tabs={
        <ViewTabs
          defaultLabel={currentText().t("app.planner.views.defaultTab")}
          tabs={tabs()}
          active={activeView()?.id ?? null}
          dirty={tabDirty()}
          onSelect={setTabId}
          onAdd={(from) => void addTab(from)}
          onRename={(id, name) => {
            const target = tabs().find((entry) => entry.id === id);
            if (target) void updatePlannerView(target, { name });
          }}
          onDuplicate={(id) => {
            const target = tabs().find((entry) => entry.id === id);
            if (target) void duplicatePlannerView(target).then((copy) => copy && setTabId(copy));
          }}
          onDelete={(id) => {
            const target = tabs().find((entry) => entry.id === id);
            if (!target) return;
            if (tabId() === id) setTabId(null);
            dropDraft(id);
            void deletePlannerView(target);
          }}
          onSave={() => {
            const target = activeView();
            const draft = target ? drafts().get(target.id) : undefined;
            if (!target || !draft) return;
            dropDraft(target.id);
            void savePlannerView(target, draft);
          }}
          onSaveAsNew={() => {
            const target = activeView();
            const draft = target ? drafts().get(target.id) : undefined;
            if (!target || !draft) return;
            const { t } = currentText();
            void createPlannerView({ ...draft, name: t("app.planner.views.copyName", { name: draft.name }) }).then(
              (id) => {
                if (!id) return;
                dropDraft(target.id);
                setTabId(id);
              },
            );
          }}
          onRevert={() => {
            const target = activeView();
            if (target) dropDraft(target.id);
          }}
        />
      }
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
      headerActions={<UndoHistoryButton agents={agentList()} />}
    />
  );
}
